/**
 * 桌宠 2.0 · 嗓子泵（「排队 → 开念 → 收尾」这段状态机，从宿主里搬出来）
 *
 * 干什么：
 *   一个进程里只有一口嘴。所有想说话的人都把「活儿」交给它：它决定谁先念、谁过期作废、
 *   谁被同类顶掉、下一句轮到谁，并在轮到时调 `deps.start`。合成、播放、气泡、保底闸这些
 *   副作用不在这里——宿主通过 deps 注入，泵本身只有状态。
 *
 * 什么时候用：
 *   对话 / 陪伴 / 一眼看 / 碎碎念 / 桥的 say-loud，任何要出声的地方都走它（宿主里就是 centerSay）。
 *
 * 什么时候别用：
 *   只想冒泡不出声（走 writeSayBubble）；只是提示层（hint，另一条通道）。
 *
 * 常见坑：
 *   - `finish` 必须由 `start` 那边保证只调一次（宿主用 settled 标记兜住），调两次会重开下一轮；
 *   - 过期作废的句子不是白丢：`deps.carry` 要把它并进下一句（哥哥 11-15 定的）；
 *   - 泵自己不管保底闸定时器，guard 到期时宿主直接调 `finish` 即可，泵不关心「为什么结束」。
 */
import {
  admitSpeak,
  expirePending,
  pickNext,
  SPEAK_RANK,
  type SpeakJob,
  type SpeakPriority,
} from '../core/speak-center.ts';

/** 一条活儿的结果（与宿主 SpeakOutcome 同一个形状） */
export interface SpeakOutcome {
  ok: boolean;
  message?: string;
  interrupted?: boolean;
}

/** 泵只认这几个字段；其余（图片、音频、气泡文案）由宿主带着走 */
export interface PumpSpec {
  key: string;
  priority: SpeakPriority;
  kind: 'say' | 'clip';
  text: string;
  /** 新活儿进来时，把排着的、key 以此开头的旧活儿踢掉（对话顶掉旧对话） */
  replacePrefix?: string;
}

/** 为什么丢掉一条：过期 / 被同类顶掉 / 队列满 */
export type PumpDropReason = 'expired' | 'replaced' | 'queue-full';

export interface PumpDeps<T extends PumpSpec> {
  /** 现在几点（毫秒） */
  now(): number;
  /** 排队多久算过期（设置页「排队过期」可调） */
  expireMs(): number;
  /** 最多排几条 */
  queueMax(): number;
  /** 推一代并返回新代号：在途的旧活儿一看代号变了就闭嘴 */
  bumpEpoch(): number;
  /** 开念（合成 / 播放 / 保底闸都在实现方），结束时必须调 pump.finish */
  start(spec: T, epoch: number): void;
  /** 丢掉一条还没轮到的：记账用（「想说没说」、日志），Promise 由泵兑现 */
  onDrop?(spec: T, outcome: SpeakOutcome, reason: PumpDropReason): void;
  /** 正在念的那条被同级/更高级顶掉：先收声音和气泡（代数已由泵推过） */
  preempt?(spec: T, next: T): void;
  /** 过期作废的正文并进下一句 */
  carry(text: string): void;
  /** 一行日志（宿主接到 voice/speak 日志文件） */
  note?(line: string): void;
}

export interface SayPump<T extends PumpSpec> {
  /** 收下一条：替换同类 → 仲裁 → 入队 → 试着开念；Promise 在这条彻底结束时兑现 */
  enqueue(spec: T): Promise<SpeakOutcome>;
  /** 一条念完了（正常结束 / 被打断 / 卡死）：兑现 Promise，再开下一条 */
  finish(spec: T, outcome: SpeakOutcome): void;
  /** 清空：正在念的和排着的全部作废（返回丢了几条，写日志用） */
  clear(outcome: SpeakOutcome): number;
  /** 现在正在念的那条 */
  active(): T | null;
  /** 排着几条 */
  pendingCount(): number;
}

export function createSayPump<T extends PumpSpec>(deps: PumpDeps<T>): SayPump<T> {
  /** 排着的（只有排队概况，正文在 entries 里） */
  let pending: SpeakJob[] = [];
  /** 收下的活儿 + 它那条 Promise 的兑现函数（离队即删） */
  const entries = new Map<string, { spec: T; settle: (outcome: SpeakOutcome) => void }>();
  /** 正在念的那条（已经从 entries 里取出） */
  let running: { spec: T; settle: (outcome: SpeakOutcome) => void; epoch: number } | null = null;

  const asJob = (spec: T): SpeakJob => ({
    key: spec.key,
    priority: spec.priority,
    enqueuedAt: deps.now(),
    kind: spec.kind,
    text: spec.text,
    chars: Array.from(spec.text).length,
  });

  const settle = (entry: { spec: T; settle: (outcome: SpeakOutcome) => void }, outcome: SpeakOutcome): void => {
    try {
      entry.settle(outcome);
    } catch {
      /* 调用方回调出错不该把队列搞挂 */
    }
  };

  /** 丢掉一条没轮到的：离队 + 记账 + 兑现 */
  const drop = (key: string, outcome: SpeakOutcome, reason: PumpDropReason): void => {
    const entry = entries.get(key);
    if (entry === undefined) return;
    entries.delete(key);
    deps.note?.(`drop key=${key} reason=${outcome.message ?? reason}`);
    deps.onDrop?.(entry.spec, outcome, reason);
    settle(entry, outcome);
  };

  /** 新活儿等级 >= 正在念的那条：先把它收掉。返回是否真的顶掉了。 */
  const preemptActive = (next: T): boolean => {
    const current = running;
    if (current === null) return false;
    if (SPEAK_RANK[next.priority] < SPEAK_RANK[current.spec.priority]) return false;
    running = null;
    deps.bumpEpoch();
    deps.preempt?.(current.spec, next);
    settle(current, { ok: false, interrupted: true, message: 'preempted' });
    deps.note?.(`preempt key=${current.spec.key} by=${next.key} priority=${next.priority}`);
    return true;
  };

  const run = (): void => {
    if (running !== null) return;
    const nowMs = deps.now();
    const { keep, expired } = expirePending(pending, nowMs, deps.expireMs());
    if (expired.length > 0) {
      for (const gone of expired) {
        drop(gone.key, { ok: false, message: 'expired' }, 'expired');
        deps.note?.(`expire key=${gone.key} priority=${gone.priority} waited=${nowMs - gone.enqueuedAt}ms`);
        // 作废不等于白丢：内容攒起来并进下一句（哥哥 11-15 23:16）
        if (gone.kind === 'say') deps.carry(gone.text);
      }
      pending = keep;
    }
    const picked = pickNext(pending);
    if (picked.next === undefined) return;
    pending = picked.rest;
    const entry = entries.get(picked.next.key);
    if (entry === undefined) {
      // 队列与收件表不一致（理论上不该发生）：跳过这一条接着挑
      run();
      return;
    }
    entries.delete(picked.next.key);
    const epoch = deps.bumpEpoch();
    running = { spec: entry.spec, settle: entry.settle, epoch };
    // 「开念」那行由宿主自己记（它才知道保底闸预算）；这里只记队列侧的事件
    deps.start(entry.spec, epoch);
  };

  return {
    enqueue(spec: T): Promise<SpeakOutcome> {
      if (spec.replacePrefix !== undefined && spec.replacePrefix !== '') {
        for (let i = pending.length - 1; i >= 0; i -= 1) {
          if (pending[i].key.startsWith(spec.replacePrefix)) {
            drop(pending[i].key, { ok: false, message: 'replaced' }, 'replaced');
            pending.splice(i, 1);
          }
        }
      }
      const preempted = preemptActive(spec);
      // 顶掉正在念的以后，排着的同级/更低级也一起清掉；比它高的留着，等下一轮。
      // 没有正在念的时候，新来的同级/更低级同样把旧的顶掉（不是只按 FIFO 念两遍）。
      if (preempted || running === null) {
        for (let i = pending.length - 1; i >= 0; i -= 1) {
          if (SPEAK_RANK[pending[i].priority] === SPEAK_RANK[spec.priority]) {
            drop(pending[i].key, { ok: false, message: 'replaced' }, 'replaced');
            pending.splice(i, 1);
          }
        }
      }
      const decision = admitSpeak(
        running === null ? null : asJob(running.spec),
        pending,
        asJob(spec),
        deps.queueMax(),
      );
      if (!decision.accepted) {
        deps.note?.(`reject key=${spec.key} priority=${spec.priority} reason=${decision.reason ?? 'unknown'}`);
        return Promise.resolve({ ok: false, message: decision.reason ?? 'dropped' });
      }
      for (const gone of decision.dropped) drop(gone.key, { ok: false, message: 'queue-full' }, 'queue-full');
      pending = decision.queue;
      return new Promise<SpeakOutcome>((resolve) => {
        entries.set(spec.key, { spec, settle: resolve });
        run();
      });
    },

    finish(spec: T, outcome: SpeakOutcome): void {
      const current = running;
      if (current !== null && current.spec.key === spec.key) {
        running = null;
        settle(current, outcome);
      } else {
        deps.note?.(`finish-orphan key=${spec.key}`);
      }
      run();
    },

    clear(outcome: SpeakOutcome): number {
      const dropped = pending.length + (running === null ? 0 : 1);
      for (const job of pending) drop(job.key, outcome, 'queue-full');
      pending = [];
      const current = running;
      running = null;
      if (current !== null) settle(current, outcome);
      return dropped;
    },

    active(): T | null {
      return running === null ? null : running.spec;
    },

    pendingCount(): number {
      return pending.length;
    },
  };
}
