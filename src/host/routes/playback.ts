/**
 * 播放回执：/playback/<id>（GET 查询，可挂起等待）、/playback/<id>/report（POST，渲染端上报）
 * （模块化第 23 步）。
 *
 * 记录由**渲染端上报驱动**：host 只知道"受理了"，没有 /report 就没有真实回执，查询永远停在 accepted。
 * 与 S 无关：播放记录是 per-caller 资源，放进 1s 全局广播会让每个窗口为每个功能付流量。
 * 前缀判定放在 deps.parsePath 里（保留宿主那句**字面量比较**，
 * scripts/check-openapi.mjs 靠从实现里提取路由，纯正则它看不见）。
 */
import type { PlaybackRecord, ReportOutcome, WaitArgs, WaitParse } from '../playback';
import type { RouteResult } from './types';

export interface PlaybackRouteDeps {
  parsePath(rest: string): { playbackId: string; isReport: boolean } | undefined;
  parseWait(wait: string | null, timeout: string | null): WaitParse;
  report(id: string, status: unknown, reason: unknown): ReportOutcome;
  get(id: string): PlaybackRecord | undefined;
  wait(args: WaitArgs): (() => void) | undefined;
}

/** 认不出 playback 前缀回 undefined（交给后面的路由） */
export async function handlePlaybackRoutes(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  signal: AbortSignal | undefined,
  deps: PlaybackRouteDeps,
): Promise<RouteResult | undefined> {
  const path = deps.parsePath(rest);
  if (path === undefined) return undefined;
  const playbackId = path.playbackId;
  // ---- 上报（渲染端 → host）：开始播 / 播完 / 失败 / 被打断时各来一次 ----
  if (path.isReport) {
    if (method !== 'POST') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
    let reported: unknown;
    try {
      reported = JSON.parse(body ?? 'null');
    } catch {
      return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
    }
    const o = reported && typeof reported === 'object' ? (reported as Record<string, unknown>) : {};
    const outcome = deps.report(playbackId, o.status, o.reason);
    if (outcome === 'unknown') return { kind: 'json', status: 404, obj: { error: 'unknown playback' } };
    if (outcome === 'invalid') return { kind: 'json', status: 400, obj: { error: 'invalid status' } };
    // ok / ignored 都回 200：上报是幂等的，"已经这样了"对上报方就是成功
    return { kind: 'json', status: 200, obj: { ok: true } };
  }
  // ---- 查询（第三方调用方）----
  if (method !== 'GET') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
  const record = deps.get(playbackId);
  if (!record) return { kind: 'json', status: 404, obj: { error: 'unknown playback' } };
  const parsed = deps.parseWait(url.searchParams.get('wait'), url.searchParams.get('timeout'));
  if (parsed.kind === 'error') return { kind: 'json', status: 400, obj: { error: parsed.error } };
  // 两者都没传 = 立刻返回（兜底 / 调试 / 只想知道当下状态的调用方）
  if (parsed.kind === 'none') return { kind: 'json', status: 200, obj: { ...record, matched: false } };
  const { wait: waitList, timeoutMs } = parsed;
  // 已经是等的状态之一 → 立刻返回，别白等一整个 timeout
  if (waitList.includes(record.status)) return { kind: 'json', status: 200, obj: { ...record, matched: true } };
  // 挂起等待：状态进入 wait 集合立刻唤醒；到点回当时的记录。timeout=0 等价"立刻返回"，不特判。
  return await new Promise<RouteResult>((resolveWait) => {
    let settled = false;
    /** 收尾：只认第一次（唤醒 / 超时 / 取消 / 调用方断开 都可能先后到达） */
    const settle = (result: RouteResult): void => {
      if (settled) return;
      settled = true;
      resolveWait(result);
    };
    const cancel = deps.wait({
      playbackId,
      wait: waitList,
      timeoutMs,
      onWake: (r, matched) => settle({ kind: 'json', status: 200, obj: { ...r, matched } }),
    });
    // get 之后记录被清理（极端竞态）→ 立刻 404，不挂
    if (cancel === undefined) {
      settle({ kind: 'json', status: 404, obj: { error: 'unknown playback' } });
      return;
    }
    const onAbort = (): void => {
      cancel();
      settle({ kind: 'none' });
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
