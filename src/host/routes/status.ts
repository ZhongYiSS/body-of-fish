import { HOST_WORK_STATUS_STATES, TASK_TEXT_MAX } from '../work-status';
import { parseStateWaitQuery } from '../state';
import type { RouteResult } from './types';

export interface StatusRouteDeps {
  /** 读一拍状态快照（纯内存、零副作用） */
  stateRead(): { counter: number };
  /** 挂起等待「任意叶子被写过」；返回取消函数，记录已没了返回 undefined */
  stateWait(args: { since: number; timeoutMs: number; onWake: () => void }): (() => void) | undefined;
  /** 外部槽回空闲（幂等），返回是否真的清掉了 */
  clearWork(): boolean;
  /** 把外部槽的新值广播出去（唤醒 /state 长轮询） */
  publishWork(): void;
  /** 外部槽的序号，每次写入自增（越大越新） */
  nextWorkSeq(): number;
  setWorkState(state: string, seq: number): void;
  setWorkTask(task: string | null): void;
  workState(): string | undefined;
  workTask(): string | null;
  /** 手动刷新一次余额并写进 S（/balance 不回数据，数据只有一个出口 = /state） */
  refreshBalance(manual: boolean): Promise<void>;
}

const methodNotAllowed: RouteResult = { kind: 'json', status: 405, obj: { error: 'method not allowed' } };

/**
 * 轮询与外部状态三条：/state（长轮询，前端唯一数据源）、/work-status（外部程序把状态告诉桌宠）、
 * /balance（只「让它刷新」，不返回余额数据）。
 */
export async function handleStatusRoutes(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: StatusRouteDeps,
  signal?: AbortSignal,
): Promise<RouteResult | undefined> {
  // 轮询统一状态（S）：只读、纯内存、**零副作用**——绝不在这里触发外部调用或模型生成，
  // 也**不在这里碰磁盘**（配置变更信号走 sections.config 叶子）。
  // **长轮询**：`?since=&timeout=`（成对必填）时，版本相同就挂起，直到任意叶子被写过或超时。
  if (rest === 'state') {
    if (method !== 'GET') return methodNotAllowed;
    const headers = { 'cache-control': 'no-cache, no-store' };
    const parsed = parseStateWaitQuery(url.searchParams.get('since'), url.searchParams.get('timeout'));
    if (parsed.kind === 'error') return { kind: 'json', status: 400, obj: { error: parsed.error } };
    const current = deps.stateRead();
    // 两者都没传 → 立刻返回；已经有新东西 → 也立刻返回（别白等一整个 timeout）。
    // timeout=0 走挂起分支，下一拍就醒，等价"立刻返回"，这里不特判。
    if (parsed.kind === 'none' || current.counter !== parsed.since) {
      return { kind: 'json', status: 200, obj: current, headers };
    }
    const since = parsed.since;
    return await new Promise<RouteResult>((resolveWait) => {
      let settled = false;
      /** 收尾：只认第一次（唤醒 / 超时 / 取消 / 调用方断开 都可能先后到达） */
      const settle = (result: RouteResult): void => {
        if (settled) return;
        settled = true;
        resolveWait(result);
      };
      // 唤醒时**才** read()：store 保证"叶子已写定"之后才叫醒，所以这里拿到的一定是新状态
      const cancel = deps.stateWait({
        since,
        timeoutMs: parsed.timeoutMs,
        onWake: () => settle({ kind: 'json', status: 200, obj: deps.stateRead(), headers }),
      });
      // 极端的竞态下 store 可能已经把这拍等完了 → 立刻把当前状态给回去
      if (cancel === undefined) {
        settle({ kind: 'json', status: 200, obj: deps.stateRead(), headers });
        return;
      }
      // 调用方断开：取消等待者（清掉它的超时定时器），以"无需应答"收尾。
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

  // 外部写入工作状态：POST = 设置固定外部槽 `api` 的档位（可选任务文案；省略 = 保留原值，null = 清空）
  // DELETE = 清空外部槽回空闲（幂等）。只解决"外部程序把状态告诉桌宠"，不做多写者仲裁/租约。
  // 外部槽与 DSH 会话一起参与优先级（waiting > error > working > thinking > result > success）。
  if (rest === 'work-status') {
    if (method === 'DELETE') {
      if (deps.clearWork()) deps.publishWork();
      return { kind: 'text', status: 204, body: '' };
    }
    if (method !== 'POST') return methodNotAllowed;
    if (Buffer.byteLength(body ?? '', 'utf8') > 8 * 1024) {
      return { kind: 'json', status: 413, obj: { error: 'body too large' } };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? '');
    } catch {
      return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
    }
    const payload = parsed as { state?: unknown; task?: unknown };
    const wanted = payload.state;
    if (typeof wanted !== 'string' || !(HOST_WORK_STATUS_STATES as readonly string[]).includes(wanted)) {
      return { kind: 'json', status: 400, obj: { error: 'invalid state' } };
    }
    let task: string | null | undefined;
    if (Object.prototype.hasOwnProperty.call(payload, 'task')) {
      if (payload.task === null) {
        task = null;
      } else if (typeof payload.task === 'string') {
        const trimmed = payload.task.trim();
        if (trimmed === '') {
          task = null;
        } else if (Array.from(trimmed).length > TASK_TEXT_MAX) {
          return {
            kind: 'json',
            status: 400,
            obj: { error: `task too long (max ${TASK_TEXT_MAX} code points)` },
          };
        } else {
          task = trimmed;
        }
      } else {
        return { kind: 'json', status: 400, obj: { error: 'invalid task' } };
      }
    }
    deps.setWorkState(wanted, deps.nextWorkSeq());
    if (task !== undefined) deps.setWorkTask(task);
    deps.publishWork();
    return {
      kind: 'json',
      status: 200,
      obj: { state: deps.workState() ?? wanted, task: deps.workTask() },
    };
  }

  // 余额：POST = 立即刷新一次并写入 S，返回 {ok}；**不返回余额数据**（数据只有 /state 一个出口）。
  if (rest === 'balance') {
    if (method !== 'POST') return methodNotAllowed;
    await deps.refreshBalance(true); // manual：用户主动要的，余额不可用时前端必弹文字说明
    return { kind: 'json', status: 200, obj: { ok: true } };
  }

  return undefined;
}
