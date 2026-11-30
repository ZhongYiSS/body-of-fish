import { MENU_WAIT_MAX_MS } from '../menu';
import type { RouteResult } from './types';

export interface MenuRouteDeps {
  /** 清掉该 owner 的全部菜单项（幂等）→ {removed} */
  clear(owner: string): { ok: boolean; removed?: number; reason?: string; message?: string };
  /** 注册（该 owner 的菜单项整体覆盖）—— 校验在 ../menu 里 */
  register(payload: unknown): { ok: boolean; reason?: string; message?: string };
  /** 读取即消费；挂起等待 waitMs → null 表示 owner 不存在 */
  poll(owner: string, waitMs: number): Promise<unknown>;
  /** 渲染端点击上报 → {delivered,...} */
  click(payload: unknown): unknown;
  /** 注册表变了就写进 S 的 sections.menu（唤醒长轮询，下一次右键即生效） */
  writeMenu(items: unknown): void;
}

const methodNotAllowed: RouteResult = { kind: 'json', status: 405, obj: { error: 'method not allowed' } };

/**
 * 第三方右键菜单三条：/menu/item（POST 注册 / DELETE 清除）、/menu/events（GET 长轮询）、
 * /menu/click（渲染端点上报，内部通道）。
 * 业务失败一律 200 + { ok:false, reason, message }（与 /anim、/lock 同口径）；400 只留给「JSON 坏了」。
 * 注册表在进程内存（../menu），快照写进 S 的 sections.menu：两端右键菜单据此拼「更多」，
 * 所以注册后**不用重启桌面 Helper**，下一拍 /state 就到了（长轮询下几乎是立即）。
 */
export async function handleMenuRoutes(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: MenuRouteDeps,
): Promise<RouteResult | undefined> {
  if (rest === 'menu/item') {
    if (method === 'DELETE') {
      const result = deps.clear(url.searchParams.get('owner') ?? '');
      if (!result.ok) {
        return { kind: 'json', status: 200, obj: { ok: false, reason: result.reason, message: result.message } };
      }
      deps.writeMenu(null);
      return { kind: 'json', status: 200, obj: { ok: true, removed: result.removed } };
    }
    if (method !== 'POST') return methodNotAllowed;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? '');
    } catch {
      return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
    }
    const result = deps.register(parsed);
    if (!result.ok) {
      return { kind: 'json', status: 200, obj: { ok: false, reason: result.reason, message: result.message } };
    }
    deps.writeMenu(null);
    return { kind: 'json', status: 200, obj: { ok: true } };
  }

  if (rest === 'menu/events') {
    if (method !== 'GET') return methodNotAllowed;
    const owner = url.searchParams.get('owner') ?? '';
    const rawWait = Number(url.searchParams.get('wait') ?? '0');
    const waitMs = Number.isFinite(rawWait) && rawWait > 0 ? Math.min(rawWait, MENU_WAIT_MAX_MS) : 0;
    // 挂起等待期间调用方断开：不额外处理（最多白挂 MENU_WAIT_MAX_MS，无状态残留）
    const events = await deps.poll(owner, waitMs);
    // owner 不存在（没注册过 / 被清除了 / 宿主重启过）：业务失败，仍是 200
    if (events === null) {
      return {
        kind: 'json',
        status: 200,
        obj: { ok: false, reason: 'unknown-owner', message: '这个 owner 没有注册，重新注册即可' },
      };
    }
    return { kind: 'json', status: 200, obj: { ok: true, events } };
  }

  if (rest === 'menu/click') {
    if (method !== 'POST') return methodNotAllowed;
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? '');
    } catch {
      return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
    }
    // delivered=false（项已不在）= 正常竞态：渲染端拿的是上一拍快照，仍回 200
    return { kind: 'json', status: 200, obj: deps.click(parsed) };
  }

  return undefined;
}
