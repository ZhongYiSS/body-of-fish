/**
 * HTTP 落地层的回归测试（原来散在 index.ts 的 petRouteHandler / sendJson / readBody 里）。
 *
 * 钉住三件事：JSON 按 status 落地、路由抛错折成 500 而不是炸掉进程、SSE 分支先发 state 再按明细事件解信封。
 * 用最小 req/res 桩（EventEmitter + 收集 write），不引第三方依赖。
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createPetRouteHandler, readBody, sendJson, sendText } from './http.ts';
import type { RouteResult } from './types.ts';

const PREFIX = '/dsh-pet-7340';

/** 响应桩：记状态码/头，把 write 的内容按字符串收集。 */
function fakeRes() {
  const res = new EventEmitter() as EventEmitter & {
    status: number;
    headers: Record<string, unknown>;
    written: string;
    writableEnded: boolean;
    destroyed: boolean;
    writeHead(status: number, headers?: Record<string, unknown>): unknown;
    write(chunk: string): boolean;
    end(chunk?: string): void;
  };
  res.status = 0;
  res.headers = {};
  res.written = '';
  res.writableEnded = false;
  res.destroyed = false;
  res.writeHead = (status, headers) => {
    res.status = status;
    res.headers = headers ?? {};
    return res;
  };
  res.write = (chunk) => {
    res.written += chunk;
    return true;
  };
  res.end = (chunk) => {
    if (chunk !== undefined) res.written += chunk;
    res.writableEnded = true;
  };
  return res;
}

function fakeReq(url: string, method = 'GET', body = '') {
  const req = new EventEmitter() as EventEmitter & { url: string; method: string };
  req.url = url;
  req.method = method;
  // readBody 等 'data'/'end'；不用 setImmediate 的话 await 之前没人发事件（同 routes.test.ts 的坑）
  setImmediate(() => {
    if (body !== '') req.emit('data', Buffer.from(body, 'utf8'));
    req.emit('end');
  });
  return req;
}

test('sendJson 按 status 落地并带 content-length', () => {
  const res = fakeRes();
  sendJson(res as unknown as ServerResponse, 418, { ok: false });
  assert.equal(res.status, 418);
  assert.equal(res.headers['content-length'], 12); // {"ok":false}
  assert.equal(res.written, '{"ok":false}');
});

test('sendText 用纯文本头（素材 404 的文案不能被当成 JSON）', () => {
  const res = fakeRes();
  sendText(res as unknown as ServerResponse, 404, 'not found');
  assert.equal(res.status, 404);
  assert.match(String(res.headers['content-type']), /text\/plain/u);
  assert.equal(res.written, 'not found');
});

test('readBody 收集整段 UTF-8 请求体', async () => {
  const text = await readBody(fakeReq('/x', 'POST', '{"中文":1}') as unknown as IncomingMessage);
  assert.equal(text, '{"中文":1}');
});

test('路由抛错折成 500 JSON，不往外抛', async () => {
  const handler = createPetRouteHandler({
    prefix: PREFIX,
    route: () => Promise.reject(new Error('炸了')),
    noteBubble: () => {},
  });
  const req = fakeReq(PREFIX + '/say');
  const res = fakeRes();
  await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  assert.equal(res.status, 500);
  assert.match(res.written, /炸了/u);
});

test('JSON 结果原样落地（status/headers 都跟着走）', async () => {
  const handler = createPetRouteHandler({
    prefix: PREFIX,
    route: async (): Promise<RouteResult> => ({
      kind: 'json',
      status: 200,
      obj: { ok: true },
      headers: { 'cache-control': 'no-store' },
    }),
    noteBubble: () => {},
  });
  const req = fakeReq(PREFIX + '/config');
  const res = fakeRes();
  await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.equal(res.written, '{"ok":true}');
});

test('SSE：先推一份 state，明细事件从 {counter,data} 信封里解', async () => {
  const notes: string[] = [];
  const handler = createPetRouteHandler({
    prefix: PREFIX,
    route: async (url): Promise<RouteResult> => {
      assert.equal(url, PREFIX + '/state');
      return {
        kind: 'json',
        status: 200,
        obj: {
          pets: {
            main: {
              say: { counter: 3, data: { text: '咕噜', duration: 1_200 } },
              hint: { counter: 1, data: { items: ['在看'], offset: { x: -79, y: -7 }, size: 15 } },
            },
          },
        },
      };
    },
    noteBubble: (line) => notes.push(line),
  });
  const req = fakeReq(PREFIX + '/events');
  const res = fakeRes();
  await handler(req as unknown as IncomingMessage, res as unknown as ServerResponse);
  // 起手那次 push 是异步的：让出一轮事件循环再断言
  await new Promise((resolve2) => setImmediate(resolve2));
  assert.equal(res.status, 200);
  assert.match(String(res.headers['content-type']), /text\/event-stream/u);
  assert.match(res.written, /event: state\ndata: \{"pets"/u);
  assert.match(res.written, /event: say\ndata: \{"pet":"main","text":"咕噜"/u);
  assert.match(res.written, /event: hint\ndata: \{"pet":"main","items":\["在看"\],"offset":\{"x":-79,"y":-7\},"size":15\}/u);
  assert.deepEqual(notes, []);
  res.emit('close');
  req.emit('close');
});
