/**
 * 「按住这一眼，等他说句话」（原来 index.ts 里的 heldLook 槽 + holdLookForSpeech）。
 *
 * 干什么：看一眼之后先不投递/不开口，把图按住最多 8 秒；他到点时正在录音就续命，等他这句话落地，
 *   再把这张图连同他接下来说的话一起交给模型。等不到就按 fallback 补做（投 DSH 或本地自己说）。
 * 什么时候用：`see/look.ts` 的 hold 口子、陪伴那条定时一眼看，都走这里；chat 侧用 take() 取走。
 * 什么时候别用：别在这里做识图/说话（那些在调用方）；这里只管「按多久、什么时候放手」。
 * 常见坑：
 *   - 计时器必须 unref：这东西可能在一次性进程里跑，不能拖住退出。
 *   - take() 会清掉计时器并置空槽 —— 拿走之后那一拍的 arm 回调必须靠引用比较自己退出（`slot !== held`）。
 *   - 补做失败只留痕、不往上抛：这只是补做，不能把看一眼这条链路带崩。
 */
import { decideLookHold } from '../look-hold';

/** 按住的时长（毫秒）：先等 8 秒，看麦的状态决定续命还是放手。 */
export const LOOK_HOLD_MS = 8_000;
/** 硬上限：免得【在听】卡死时这一眼永远不投。 */
export const LOOK_HOLD_MAX_MS = 60_000;
/** 他开过麦、又静了下来：最多再等这么久让 ASR 出字。 */
export const LOOK_HOLD_GRACE_MS = 1_500;
/** 续命期间多久看一眼麦的状态。 */
export const LOOK_HOLD_TICK_MS = 400;

/** 拿走后交给调用方的那一份（不要计时器这些内部字段）。 */
export interface HeldLook {
  shot: string;
  description: string;
  /** 没等到话时按老路补做的那一步（投 DSH / 本地自己说）——两种模式共用同一套按住逻辑 */
  fallback: () => Promise<void>;
  /** 他接下来说话时，这张图要不要一起交给模型（合并模式看图恒 true） */
  attachImage: boolean;
}

interface HeldSlot extends HeldLook {
  timer: ReturnType<typeof setTimeout> | null;
  startedAt: number;
  /** 这一眼按住期间他开过麦（决定投之前要不要多等 ASR 那一下） */
  sawVoice: boolean;
  /** 麦克风静下来的时刻；一直忙着就是 0 */
  quietAt: number;
}

export interface LookHoldDeps {
  /** 总开关（配置顶层 look.holdForSpeech，默认开）。 */
  enabled(): boolean;
  /** 耳朵相位：非 idle 视为「他正在说 / 正在转写」。 */
  earPhase(): string;
  /** 调试流水（原来叫 debugTrace）。 */
  note(line: string): void;
  /** 失败时冒一句气泡。 */
  bubble(text: string): void;
  /** 失败时写一行日志。 */
  log(line: string): void;
  delayMs?: number;
  maxMs?: number;
  graceMs?: number;
  tickMs?: number;
}

export interface LookHold {
  hold(
    shot: string,
    description: string,
    fallback: () => Promise<void>,
    options?: { attachImage?: boolean; described?: boolean },
  ): Promise<boolean>;
  take(): HeldLook | null;
}

export function createLookHold(deps: LookHoldDeps): LookHold {
  const delayMs = deps.delayMs ?? LOOK_HOLD_MS;
  const maxMs = deps.maxMs ?? LOOK_HOLD_MAX_MS;
  const graceMs = deps.graceMs ?? LOOK_HOLD_GRACE_MS;
  const tickMs = deps.tickMs ?? LOOK_HOLD_TICK_MS;
  let slot: HeldSlot | null = null;

  const take = (): HeldLook | null => {
    if (slot === null) return null;
    if (slot.timer !== null) clearTimeout(slot.timer);
    const out = { shot: slot.shot, description: slot.description, fallback: slot.fallback, attachImage: slot.attachImage };
    slot = null;
    return out;
  };

  const hold: LookHold['hold'] = async (shot, description, fallback, options = {}) => {
    if (!deps.enabled()) return false;
    // 没有描述也行（合并模式：话头就是图本身），但没有图不行
    if (shot === '' || (options.described !== false && description.trim() === '')) return false;
    take();
    const held: HeldSlot = {
      shot,
      description,
      fallback,
      // 合并模式这一眼的话头就是图本身，必须带上（识图老路按「真发图」开关走，不在这里）
      attachImage: options.attachImage === true,
      timer: null,
      startedAt: Date.now(),
      sawVoice: false,
      quietAt: 0,
    };
    slot = held;
    /** 没等到话：按老路把这一眼补做掉（投 DSH 或本地自己说，由调用方给的 fallback 决定） */
    const flush = (): void => {
      const stale = take();
      if (stale === null) return;
      // 补做失败要留痕（气泡一行 + 日志一行），但不往上抛——补做不能把整条链路带崩
      void stale.fallback().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        deps.bubble('look-flush-fail ' + message);
        deps.log('fallback 失败：' + message);
      });
    };
    /** 挂下一拍；到点看麦：忙着就续命，静下来就再宽限一小会儿 */
    const arm = (delay: number): void => {
      held.timer = setTimeout(() => {
        held.timer = null;
        if (slot !== held) return;
        const now = Date.now();
        const elapsed = now - held.startedAt;
        const busy = deps.earPhase() !== 'idle';
        if (busy) {
          held.sawVoice = true;
          held.quietAt = 0;
        } else if (held.sawVoice && held.quietAt === 0) {
          held.quietAt = now;
        }
        const action = decideLookHold({
          elapsed,
          busy,
          sawVoice: held.sawVoice,
          quietFor: held.quietAt === 0 ? 0 : now - held.quietAt,
          maxMs,
          graceMs,
        });
        if (action === 'wait') {
          arm(tickMs);
          return;
        }
        flush();
      }, delay);
      held.timer.unref?.();
    };
    arm(delayMs);
    deps.note('[bridge] 这一眼先按住，等他说句话');
    return true;
  };

  return { hold, take };
}
