/**
 * HTTP 落地层（原来 index.ts 里的 sendFile/sendJson/sendText/readBody + petRouteHandler）。
 *
 * 干什么：把 RouteResult 写回响应；`/events`（SSE）每 1 秒推一次变化的 state、15 秒一个心跳；
 *   挂起等待期间客户端断开就中止等待。
 * 什么时候用：宿主注册 webServer 前缀路由时包一层；桌面管道的 bridgeHandler 不走这里。
 * 什么时候别用：业务判断（状态码、信封、字段）全在 handlers 里，这里只认 kind。
 * 常见坑：
 *   - sendFile 的 Content-Length 必须取自**正在读的那个 fd**（open 里 fstat），不能先 stat 再开流：
 *     素材被覆盖时长度对不上，响应会永远不结束也不报错（issue #62）。
 *   - 'close' 在正常应答后也会触发，所以结果落地前要 `res.off('close', onClose)`，
 *     否则正常请求也会被当成「调用方断开」而 abort。
 *   - SSE 的 state 叶子是 `{counter, data}` 信封，明细要读 data（直接读 say.text 永远 undefined）。
 */
import { createReadStream, fstatSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { RouteResult } from './types';

/**
 * 流式返回一个文件（带 Content-Type / 长度 / 缓存头）。
 *
 * Content-Length 必须取自**正在读的那个 fd**（open 事件里 fstat），不能先 stat 再另开流：用户往
 * $DSH_HOME/dsh-pet/main-animation/webm/ 复制或同名覆盖素材时，stat 与真正开始读之间文件会被截断/
 * 改写，一旦实际字节数少于声明的长度，这个响应就**永远不结束、也不报错**（浏览器表现为 stalled、
 * 视频 loadeddata 永不触发且无 error）——正是 issue #62 现场"数据断供"的一种成因。同一个 fd 的
 * fstat 拿到的大小与随后读出的字节天然一致。
 */
export function sendFile(res: ServerResponse, file: string, contentType: string): void {
  const stream = createReadStream(file);
  stream.once('open', (fd) => {
    if (res.destroyed || res.writableEnded) {
      stream.destroy(); // 客户端在开流前就放弃了
      return;
    }
    try {
      res.writeHead(200, {
        'content-type': contentType,
        'content-length': fstatSync(fd).size,
        'cache-control': 'public, max-age=3600',
      });
    } catch {
      // 极端情况下 fstat 拿不到：不发长度头，交给 Node 用 chunked 收尾（长度天然一致，只是没声明）
      res.writeHead(200, { 'content-type': contentType, 'cache-control': 'public, max-age=3600' });
    }
    stream.pipe(res);
  });
  // 读失败（文件被删/权限/被占用）：直接断连，让客户端立刻看到失败，而不是无限等待
  stream.on('error', () => res.destroy());
  // 客户端提前断开（快速切动画时高频发生）→ 停读，别把整个文件读完
  res.on('close', () => stream.destroy());
}

/** 发送 JSON 响应（headers 可选：如 no-cache 触发计数） */
export function sendJson(
  res: ServerResponse,
  status: number,
  obj: unknown,
  headers: Record<string, string> = {},
): void {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

/** 发送纯文本响应（素材 404/400 等显式错误文案） */
export function sendText(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(body);
}

/** 收集请求体（文本） */
export function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve2, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve2(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export interface HttpRouteDeps {
  /** 路由前缀（`/dsh-pet-7340`）。 */
  prefix: string;
  /** 业务分发（宿主里就是 routeDispatch）。 */
  route(rawUrl: string, method: string, body?: string, signal?: AbortSignal): Promise<RouteResult>;
  /** state 里 say 是谁说的（深层，不在 HTTP 层引入宿主状态）。 */
  noteBubble(line: string): void;
}

export type PetRouteHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export function createPetRouteHandler(deps: HttpRouteDeps): PetRouteHandler {
  return async (req, res) => {
    // 挂起等待（/playback?wait=）期间调用方可能提前断开：据此中止等待，
    // 否则那个等待者要一直留到超时才回收。'close' 在正常应答后也会触发，但那时监听已摘掉。
    const abort = new AbortController();
    const onClose = (): void => abort.abort();
    res.on('close', onClose);
    try {
      // SSE 事件流（每 1 秒推一次变化的 state，15 秒一个心跳注释行）。
      // 【11-19】桌面壳也改吃这条：`${deps.prefix}/events` 与 `/state` 暴露面完全一样
      // （都是公开读），所以不用令牌；`/v1/events` 仍是要令牌的对外门面。
      const ssePath = (req.url ?? '').split('?')[0];
      if (ssePath === '/v1/events' || ssePath === deps.prefix + '/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        let last = '';
        const lastSay = new Map<string, string>();
        const lastHint = new Map<string, string>();
        const emit = (name: string, payload: string): void => {
          if (!res.writableEnded) res.write('event: ' + name + '\ndata: ' + payload + '\n\n');
        };
        const push = async (): Promise<void> => {
          const state = await deps.route(deps.prefix + '/state', 'GET');
          if (state.kind !== 'json') return;
          const obj = state.obj as { pets?: Record<string, unknown> };
          // 明细事件：谁在说、说了什么；副气泡有哪些行。state 只推「有变化」的那一份摘要。
          const pets = obj.pets ?? {};
          // 【11-20 m31853】状态叶子是 `{counter, data}` 信封：明细要读 `data`，
          // 直接读 `pet.say.text` 永远是 undefined（say 事件永远是空文本、hint 永远是空数组）。
          const leafData = (leaf: unknown): Record<string, unknown> => {
            if (leaf === null || typeof leaf !== 'object') return {};
            const box = leaf as { data?: unknown };
            const inner = box.data;
            if (inner !== null && typeof inner === 'object') return inner as Record<string, unknown>;
            return leaf as Record<string, unknown>;
          };
          for (const [petId, rawPet] of Object.entries(pets)) {
            if (rawPet === null || typeof rawPet !== 'object') continue;
            const pet = rawPet as { say?: unknown; hint?: unknown };
            const said = leafData(pet.say);
            const sayKey = JSON.stringify([said.text ?? '', said.image ?? '', said.duration ?? 0]);
            if (lastSay.get(petId) !== sayKey) {
              lastSay.set(petId, sayKey);
              emit('say', JSON.stringify({ pet: petId, text: said.text ?? '', image: said.image, duration: said.duration }));
            }
            const hintData = leafData(pet.hint);
            const hintItems = Array.isArray(hintData.items) ? hintData.items : [];
            const hintKey = JSON.stringify([hintItems, hintData.offset, hintData.size]);
            if (lastHint.get(petId) !== hintKey) {
              lastHint.set(petId, hintKey);
              emit('hint', JSON.stringify({ pet: petId, items: hintItems, offset: hintData.offset, size: hintData.size }));
            }
          }
          const text = JSON.stringify(state.obj);
          if (text === last) return;
          last = text;
          emit('state', text);
        };
        const safePush = (why: string): void => {
          void push().catch((error: unknown) => {
            deps.noteBubble('sse-push-fail why=' + why + ' ' + (error instanceof Error ? error.message : String(error)));
          });
        };
        safePush('open');
        const tick = setInterval(() => {
          safePush('tick');
        }, 1_000);
        tick.unref?.();
        const beat = setInterval(() => {
          if (!res.writableEnded) res.write(': ping\n\n');
        }, 15_000);
        beat.unref?.();
        const stop = (): void => {
          clearInterval(tick);
          clearInterval(beat);
        };
        req.on('close', stop);
        res.on('close', stop);
        res.off('close', onClose);
        return;
      }
      const body = req.method === 'PUT' || req.method === 'POST' ? await readBody(req) : undefined;
      const result = await deps.route(req.url ?? '/', req.method ?? 'GET', body, abort.signal);
      res.off('close', onClose);
      if (result.kind === 'json') sendJson(res, result.status, result.obj, result.headers);
      else if (result.kind === 'text') sendText(res, result.status, result.body);
      else if (result.kind === 'none') {
        /* 调用方已断开：不再写（写了会抛） */
      } else sendFile(res, result.file, result.contentType); // 非 async：流在 open 后自己 pipe，错误内部收口
    } catch (e) {
      res.off('close', onClose);
      // 连接已断（挂起等待被中止后也可能撞上）→ 不再写，避免二次抛错
      if (!res.destroyed && !res.writableEnded) {
        sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
      }
    }
  };
}
