/**
 * Alt+G 按下去那一张的状态机：idle → capturing → held → consumed / failed。
 *
 * 为什么单独一层：以前 heldShot + heldPending + TTL + 灯 + 失败分支散在 index.ts 里，
 * 连按时旧截图可能覆盖新截图，失败分支也可能把新灯收掉。这里只收拢这一件事，不碰截屏本身。
 *
 * 什么时候用：宿主 keydown 调 begin()，短按 /look-now 或长按语音调 take()。
 * 什么时候别用：不要把识图、说话、桥接塞进来——那些仍在 see/look.ts 和 index.ts。
 *
 * 常见坑：
 *   · capture 慢时 take() 会等它；不要在外面再等一次，否则同一次按下会被等两遍。
 *   · begin() 会重置上一张：连按时旧图不保留，这是有意的（哥哥要的是按下去那一下）。
 *   · 灯由 begin() 点亮、截图失败时由本模块收；take() 不负责收灯，收灯仍归 lookOnce/说话那条路。
 */
import type { ChatHeld } from './mind/chat';

export interface HeldShotDeps {
  /** 截一张；空串或 null 视为没截到，抛错也走失败分支。 */
  capture(): Promise<string>;
  now(): number;
  /** 只记状态机自己的步骤（held-shot / held-shot-fail / held-shot-expired / held-fallback）。 */
  note(line: string): void;
  /** 点亮【在看】；ttlMs 是灯的寿命。 */
  pushLamp(ttlMs: number): void;
  /** 截图失败时收灯；成功后不在这里收。 */
  dropLamp(): void;
}

export interface HeldShotOptions {
  /** 截图存多久；默认 120 秒，够 ASR + 模型排队。 */
  ttlMs?: number;
  /** 灯亮多久；默认 60 秒，说话开始会主动收。 */
  lampTtlMs?: number;
}

export interface HeldShotBegin {
  ok: boolean;
  shot?: string;
  message?: string;
}

export type HeldShotPhase = 'idle' | 'capturing' | 'held' | 'consumed' | 'failed';

export interface HeldShot {
  /** 按下那一张；成功时 held，可供 take() 取走。 */
  begin(): Promise<HeldShotBegin>;
  /** 取走那一张；截图还没回来就等它；超过 TTL 当没有。 */
  take(): Promise<ChatHeld | null>;
  /** 当前阶段；只给测试和诊断用，不参与业务分支。 */
  phase(): HeldShotPhase;
}

export const HELD_TTL_MS = 120_000;
export const HELD_LAMP_TTL_MS = 60_000;

export function createHeldShot(deps: HeldShotDeps, options: HeldShotOptions = {}): HeldShot {
  const ttlMs = options.ttlMs ?? HELD_TTL_MS;
  const lampTtlMs = options.lampTtlMs ?? HELD_LAMP_TTL_MS;
  let phase: HeldShotPhase = 'idle';
  let generation = 0;
  let held: { shot: string; at: number } | null = null;
  let pending: Promise<string | null> | null = null;

  const begin = async (): Promise<HeldShotBegin> => {
    generation += 1;
    const mine = generation;
    phase = 'capturing';
    held = null;
    // 按下就亮，别等截图落盘；截图失败再收灯，短按的 lookOnce 会重新点亮。
    deps.pushLamp(lampTtlMs);

    const task = (async (): Promise<string | null> => {
      let shot: string;
      try {
        shot = await deps.capture();
      } catch (error: unknown) {
        if (mine === generation) {
          phase = 'failed';
          deps.dropLamp();
          deps.note(`held-shot-fail ${error instanceof Error ? error.message : String(error)}`);
        }
        return null;
      }
      if (typeof shot !== 'string' || shot === '') {
        if (mine === generation) {
          phase = 'failed';
          deps.dropLamp();
        }
        return null;
      }
      if (mine === generation) {
        held = { shot, at: deps.now() };
        phase = 'held';
        deps.note(`held-shot ${shot}`);
      }
      return shot;
    })();

    pending = task;
    try {
      const shot = await task;
      // 连按时旧的那次不覆盖新的一次；连截图失败也不能收掉新灯。
      if (mine !== generation) return { ok: false, message: '被新的按下取代' };
      return shot === null ? { ok: false, message: '还没截到图' } : { ok: true, shot };
    } finally {
      if (pending === task) pending = null;
    }
  };

  const take = async (): Promise<ChatHeld | null> => {
    const mine = generation;
    const waiting = pending;
    if (waiting !== null) await waiting.catch(() => null);
    // 旧 take 不能偷新按下的图：等图期间如果又按了一次，这次 take 作废。
    if (mine !== generation) return null;
    const current = held;
    held = null;
    if (current === null) return null;
    if (deps.now() - current.at > ttlMs) {
      phase = 'failed';
      deps.note('held-shot-expired');
      return null;
    }
    phase = 'consumed';
    return {
      shot: current.shot,
      description: '',
      attachImage: true,
      fallback: async () => {
        deps.note('held-fallback');
      },
    };
  };

  return { begin, take, phase: () => phase };
}
