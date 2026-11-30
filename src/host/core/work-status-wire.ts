/**
 * 工作状态联动：把 DSH 会话事件翻译成「本鱼现在在干嘛」。
 *
 * 原来这 89 行住着四个状态（turnFlags / 终态定时器 / 会话 id 解析 / 事件分派），和宿主里
 * 「谁在写 state」「谁在清定时器」缠在一起，改一处要看三处。搬出来以后：
 *   - **本模块只做判定**：事件 + 本轮标志 → 该切哪一档、要不要清会话；
 *   - 状态本体（workStatus 存储、终态清理定时器、发布 S）仍是宿主的，用 deps 交进来。
 *
 * 三条容易踩的语义（都是当年真出过的事）：
 *   1. goal 自动续跑轮的 turn/end completed 只代表「本轮完成」，不是任务完成——要 result 不庆祝；
 *      update_goal complete/blocked 才是收尾轮，那一轮的 completed 才是真成功/真阻塞。
 *   2. turn/end 且终态为 null（aborted / 未知 kind）= 回合已结束：**清会话**，否则打断后永久卡档。
 *   3. 回到非终态必须取消待执行的清理，不然到点时会话已非终态，既不清也不重排，条目永久留着。
 */
import {
  GOAL_UPDATE_TOOL,
  currentTaskFromTodo,
  goalUpdateAction,
  reduceWorkStatus,
  type HostWorkStatusState,
  type WorkStatusTurnContext,
} from '../work-status';

export interface WorkStatusWatcherDeps {
  has(sessionId: string): boolean;
  setTask(sessionId: string, task: string | null): void;
  /** true = 状态真的变了（同会话同状态不重复刷） */
  setState(sessionId: string, next: HostWorkStatusState, seq: number): boolean;
  clear(sessionId: string): void;
  /** 写 S：前端据此切动画 + 气泡 */
  publish(): void;
  scheduleCleanup(sessionId: string): void;
  cancelCleanup(sessionId: string): void;
}

export interface WorkStatusWatcher {
  handle(session: unknown, event: unknown): void;
  /** 会话的条目被清掉时把本轮标志也丢掉（终态清理定时器会走到） */
  forget(sessionId: string): void;
}

function sessionIdOf(session: unknown): string {
  return String(
    (session as { id?: unknown; header?: { id?: unknown } } | null)?.header?.id ??
      (session as { id?: unknown } | null)?.id ??
      'unknown',
  );
}

export function createWorkStatusWatcher(deps: WorkStatusWatcherDeps): WorkStatusWatcher {
  /** turn 级标志：goal 续跑轮 / 收尾轮（不参与展示，turn/start 清零） */
  const turnFlags = new Map<string, WorkStatusTurnContext>();

  const handle = (session: unknown, event: unknown): void => {
    const type = (event as { type?: string } | null)?.type;
    if (!type) return;
    const sessionId = sessionIdOf(session);

    if (type === 'todo/write') {
      // 任务详情文案：只写**该会话**的条目（state/task 同源，不再有全局字段，也就不可能串会话）。
      // 会话没有活动条目（已空闲/已清理）→ 不动：它不会被展示，写进去只会成为一条「幽灵文案」。
      // 清单里再无 in_progress/pending 时 currentTaskFromTodo 返回 null，等于把旧文案清掉、
      // 气泡回落到档位文案（issue #59 缺陷 3：档位文案不该被一条历史记录永久屏蔽）。
      if (deps.has(sessionId)) {
        deps.setTask(
          sessionId,
          currentTaskFromTodo(
            event as { data?: { todos?: Array<{ status?: string; content?: string }> } },
          ),
        );
        deps.publish(); // 任务文案变化也要写 S（气泡内容靠它更新）
      }
      return;
    }
    if (type === 'user/message') {
      // 目标续跑轮判定：自动轮的消息带 source.kind==='goal'（round>0），该轮属自动续跑，
      // 其 turn/end completed 只是「本轮完成」，不是整个任务完成
      const source = (event as { data?: { source?: { kind?: string } } })?.data?.source;
      if (source?.kind === 'goal') {
        const flags = turnFlags.get(sessionId) ?? { goalRound: false, closing: null };
        flags.goalRound = true;
        turnFlags.set(sessionId, flags);
      }
      return; // user/message 不驱动档位动画
    }
    if (type === 'turn/start') {
      turnFlags.set(sessionId, { goalRound: false, closing: null }); // 新一轮：清 turn 级标志
      // 新一轮也开始新的任务上下文：清掉上一轮留下的任务详情文案（issue #59），否则它会一直挂着。
      // 代价：goal 续跑这类多轮任务，每轮开头会回落一瞬档位文案，直到本轮（通常在开头几步内）
      // 再写一次 todo 清单。
      deps.setTask(sessionId, null);
      deps.publish(); // 清掉上一轮任务文案也要写 S
    }
    if (
      type === 'tool/call' &&
      String((event as { data?: { name?: unknown } })?.data?.name ?? '') === GOAL_UPDATE_TOOL
    ) {
      // update_goal complete/blocked = 本轮是该目标的收尾轮，其 completed 才是真完成
      const action = goalUpdateAction(
        String((event as { data?: { arguments?: unknown } })?.data?.arguments ?? ''),
      );
      if (action) {
        const flags = turnFlags.get(sessionId) ?? { goalRound: false, closing: null };
        flags.closing = action;
        turnFlags.set(sessionId, flags);
      }
    }
    const next = reduceWorkStatus(
      event as { type?: string; data?: Record<string, unknown> & { reason?: { kind?: string } } },
      turnFlags.get(sessionId),
    );
    if (!next) {
      // turn/end 的 null（aborted / 未知 kind）＝该会话回合已结束：清掉会话状态，让展示回到空闲或
      // 落到其他活跃会话，防止回合被打断后永久卡在上一档；其他事件的 null 是「不关心」，忽略。
      if (type === 'turn/end') {
        turnFlags.delete(sessionId);
        deps.cancelCleanup(sessionId); // 条目都要清了，别留一个到点后无事可做的定时器
        deps.clear(sessionId); // 条目连同任务详情文案一起消失（clear 内部会重算展示）
        deps.publish(); // 回合被打断 → 回到空闲：前端据此收起常驻气泡
      }
      return;
    }
    const seq = Number((event as { seq?: unknown }).seq ?? 0);
    // 同会话同状态不重复更新（防刷屏）；不同状态才改写并重算展示
    if (!deps.setState(sessionId, next, seq)) return;
    deps.publish(); // 档位变了 → 写 S（前端据此切动画 + 气泡）
    // 终态只展示短暂窗口后自动清理：陈旧完成态不再浮上来（Bug 3 的一环，顺带缓解 Bug 2 残留）。
    // 回到非终态则取消那次待执行的清理——否则它到点时会话已非终态，既不清也不重排，
    // 条目（连同旧任务文案）就永久留下了。
    if (next === 'success' || next === 'error') deps.scheduleCleanup(sessionId);
    else deps.cancelCleanup(sessionId);
  };

  const forget = (sessionId: string): void => {
    turnFlags.delete(sessionId);
  };

  return { handle, forget };
}
