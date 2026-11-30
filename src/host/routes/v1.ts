import type { RouteResult } from './types';

/**
 * 【汐儿 · 11-17 第 5 批】同一个 handler 挂两个前缀：内部 `/dsh-pet-7340`，对外 `/v1`。
 * 两条走的是同一份逻辑，差别只在门口那道鉴权（`/v1` 不在免令牌名单里，必须带 token）。
 *
 * 对外门面统一信封 `{ ok, data }` / `{ ok, error }`。不是新的一套业务——全部落到同一份
 * handlePetRoute 上，只是形状和入口对外固定下来。认不出的 /v1/* 仍然按别名落到内部路由，
 * 旧调用一律不断。
 */
const envelope = (result: RouteResult): RouteResult => {
  if (result.kind !== 'json') return result;
  const status = result.status ?? 200;
  const ok = status < 400;
  return {
    kind: 'json',
    status,
    headers: result.headers,
    obj: ok ? { ok: true, data: result.obj } : { ok: false, error: result.obj },
  };
};

// 内部路由里有几条把 pet 放在**查询串**（/broadcast?pet=main），/v1 的调用方习惯写在 body 里。
// 这里统一搬一次，免得 /v1/show 被回「pet 必填」——11-19 全量测试逮到。
const PET_QUERY = new Set(['broadcast', 'say', 'look', 'anim', 'throw', 'lock', 'position', 'lyric']);
const SURFACE_QUERY = new Set(['broadcast', 'lyric']);
const DO_ROUTES: Readonly<Record<string, string>> = {
  anim: 'anim',
  throw: 'throw',
  lock: 'lock',
  position: 'position',
  lyric: 'lyric',
};

const notAllowed: RouteResult = { kind: 'json', status: 405, obj: { ok: false, error: 'method not allowed' } };

const surfaceOfBody = (body?: string): string | undefined => {
  if (body === undefined || body === '') return undefined;
  try {
    const parsed = JSON.parse(body) as { surface?: unknown };
    return typeof parsed.surface === 'string' && parsed.surface.trim() !== '' ? parsed.surface.trim() : undefined;
  } catch {
    return undefined;
  }
};

const petOfBody = (body?: string): string => {
  if (body === undefined || body === '') return '';
  try {
    const parsed = JSON.parse(body) as { pet?: unknown };
    return typeof parsed.pet === 'string' ? parsed.pet.trim() : '';
  } catch {
    return '';
  }
};

export interface V1RouteDeps {
  /** 接线表自述（有哪些输入 / 想 / 输出），给排查与外部工具看 */
  describe(): unknown;
  /** 落到内部路由（已拼好前缀与查询串），返回**未加信封**的结果 */
  forward(path: string, method: string, body?: string): Promise<RouteResult>;
}

/**
 * `/v1/*`：对外门面。返回 undefined 表示「这条 /v1/* 我不认识」，交给调用方继续按别名找。
 * `/v1/events` 是流，只由 HTTP 侧接，这里也返回 undefined。
 */
export async function handleV1Rest(
  rest: string,
  method: string,
  body: string | undefined,
  deps: V1RouteDeps,
  prefix: string,
): Promise<RouteResult | undefined> {
  const v1Forward = async (target: string, m: string, b?: string): Promise<RouteResult> => {
    const pet = PET_QUERY.has(target) ? petOfBody(b) : '';
    // /broadcast、/lyric 还要 surface（web / desktop / both / any）；对外门面默认 any（两头都写）
    const query: string[] = [];
    if (pet !== '') query.push(`pet=${encodeURIComponent(pet)}`);
    if (SURFACE_QUERY.has(target)) query.push(`surface=${encodeURIComponent(surfaceOfBody(b) ?? 'any')}`);
    const suffix = query.length === 0 ? '' : `?${query.join('&')}`;
    return envelope(await deps.forward(`${prefix}/${target}${suffix}`, m, b));
  };

  if (rest === 'describe') {
    return method === 'GET' ? { kind: 'json', status: 200, obj: { ok: true, data: deps.describe() } } : notAllowed;
  }
  if (rest === 'state') return method === 'GET' ? v1Forward('state', 'GET') : notAllowed;
  if (rest === 'config') return method === 'GET' || method === 'POST' ? v1Forward('config', method, body) : notAllowed;
  if (rest === 'say') return method === 'POST' ? v1Forward('say', 'POST', body) : notAllowed;
  if (rest === 'look') return method === 'POST' ? v1Forward('look', 'POST', body) : notAllowed;
  // show：只冒泡，不出声（对应内部 /broadcast 的语义）
  if (rest === 'show') return method === 'POST' ? v1Forward('broadcast', 'POST', body) : notAllowed;
  if (rest === 'do') {
    if (method !== 'POST') return notAllowed;
    let kind = '';
    try {
      const parsed = JSON.parse(body ?? '{}') as { kind?: unknown };
      kind = typeof parsed.kind === 'string' ? parsed.kind : '';
    } catch {
      kind = '';
    }
    const target = DO_ROUTES[kind];
    if (target === undefined) {
      return { kind: 'json', status: 400, obj: { ok: false, error: 'do.kind 只收 anim / throw / lock / position / lyric' } };
    }
    return v1Forward(target, 'POST', body);
  }
  if (rest.startsWith('media/')) {
    return method === 'GET' ? v1Forward(`thumb/${rest.slice('media/'.length)}`, 'GET') : notAllowed;
  }
  return undefined;
}
