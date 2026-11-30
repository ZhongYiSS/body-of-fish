/**
 * 路由分发器（模块化第 25 步）：/dsh-pet-7340 与 /v1 门面收到请求后，按固定顺序问一圈。
 *
 * 这里只做三件事：
 *   1. 把 URL 拆成「前缀之后的 rest」（只 decode 一次），/v1/* 先映射回内部路径；
 *   2. 按顺序把 rest 交给各个路由模块，第一个认领的说了算；
 *   3. 谁都不认领 → 素材服务兜底（它自己回 404 / 400）。
 *
 * **顺序有意义**：`/v1` 别名先试（它认不出的才落回内部），配置在服务之前（设置页要先能读），
 * playback 在 media 之前（二者都以 / 开头且都带段），media 必须最后（它是前缀通配的兜底）。
 * 改顺序等于改语义，别动。各条路由的校验链与 HTTP 状态码口径都在各自模块里，这里不判断。
 */
import type { RouteResult } from './types';

/** 一条路由拿到的现场。`url` 已解析（http://localhost 作 base），`rest` 已 decode 一次。 */
export interface RouteContext {
  /** 前缀之后、已 decodeURIComponent 一次的路径（可能带多段，如 `playback/abc/report`）。 */
  rest: string;
  method: string;
  url: URL;
  body: string | undefined;
  signal: AbortSignal | undefined;
}

/** 认领了回 RouteResult；不认识回 undefined，交给下一条。 */
export type RouteStep = (ctx: RouteContext) => Promise<RouteResult | undefined> | RouteResult | undefined;

export interface RouteHandlers {
  /** /v1/* 门面（信封 / 别名 / do / media）。认不出的回 undefined，落回内部路由。 */
  v1(ctx: RouteContext & { rawPath: string }): Promise<RouteResult | undefined>;
  window: RouteStep;
  config: RouteStep;
  services: RouteStep;
  look: RouteStep;
  voice: RouteStep;
  summarize: RouteStep;
  pet: RouteStep;
  menu: RouteStep;
  status: RouteStep;
  say: RouteStep;
  live: RouteStep;
  motion: RouteStep;
  playback: RouteStep;
  selfCheck: RouteStep;
  chat: RouteStep;
  /** 可选功能声明的路由；放在核心路由之后、素材兜底之前。 */
  features?: RouteStep;
  /** 素材服务（/thumb、/pic、/font）：兜底，一定回结果（认不出就 400）。 */
  media(ctx: RouteContext): RouteResult | Promise<RouteResult>;
}

export interface RouteDispatchHooks {
  /** /v1 别名落回内部路由时记一笔（`v1 alias rest=… method=…`）。 */
  noteSense(line: string): void;
}

export type RouteDispatch = (
  rawUrl: string,
  method: string,
  body?: string,
  signal?: AbortSignal,
) => Promise<RouteResult>;

export function createRouteDispatch(
  prefix: string,
  handlers: RouteHandlers,
  hooks: RouteDispatchHooks,
): RouteDispatch {
  return async (rawUrl, method, body, signal) => {
    const url = new URL(rawUrl, 'http://localhost');
    // 对外门面 `/v1/*`：第一版只做别名，内部路由一条不动。
    // `/v1` 不在免令牌名单里，所以外部调用天然要带 x-dsh-pet-token。
    const rawPath = url.pathname;
    const viaV1 = rawPath.startsWith('/v1/');
    // 只 decode 一次（双重编码不许被二次解码，见 thumb 路由的不变式）
    const mappedPath = viaV1 ? prefix + '/' + rawPath.slice('/v1/'.length) : rawPath;
    const rest = decodeURIComponent(mappedPath.slice(prefix.length + 1));
    const ctx: RouteContext = { rest, method, url, body, signal };
    if (viaV1) {
      const v1 = await handlers.v1({ ...ctx, rawPath });
      if (v1 !== undefined) return v1;
      hooks.noteSense(`v1 alias rest=${rest} method=${method}`);
    }
    const steps: RouteStep[] = [
      handlers.window,
      handlers.config,
      handlers.services,
      handlers.look,
      handlers.voice,
      handlers.summarize,
      handlers.pet,
      handlers.menu,
      handlers.status,
      handlers.say,
      handlers.live,
      handlers.motion,
      handlers.playback,
      handlers.selfCheck,
      handlers.chat,
      ...(handlers.features === undefined ? [] : [handlers.features]),
    ];
    for (const step of steps) {
      const result = await step(ctx);
      if (result !== undefined) return result;
    }
    // features 是我们自己划出来的命名空间：没人认领时回 404，
    // 不要掉进 media 的 thumb 兜底（那会回一个误导性的 400）。
    if (handlers.features !== undefined && (rest === 'features' || rest.startsWith('features/'))) {
      return { kind: 'text', status: 404, body: 'dsh-pet: unknown feature route' };
    }
    return handlers.media(ctx);
  };
}
