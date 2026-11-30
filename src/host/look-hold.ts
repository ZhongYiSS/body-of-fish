/**
 * 「图先按住等话」的续命判断（纯函数，方便单测）。
 *
 * 干什么：一眼看完按住截图，到点时决定「现在投描述」还是「再等一等」。
 * 什么时候用：`src/host/index.ts` 的 `holdLookForSpeech` 每一拍调一次。
 * 什么时候别用：别拿它判断该不该收图——收不收由 bridgeHandoff 那条老路管。
 * 常见坑：`quietFor` 是「他已经静了多久」，不是「距开始多久」；
 *   没开过麦（`sawVoice: false`）就不要宽限，否则纯看图也要白等 grace 那一下。
 */
export interface LookHoldTick {
  /** 这一眼已经按住了多久 */
  readonly elapsed: number;
  /** 他现在是不是在录音 / 在转写（earPhase !== 'idle'） */
  readonly busy: boolean;
  /** 按住期间他开过麦没有 */
  readonly sawVoice: boolean;
  /** 他静下来多久了（一直忙着给 0） */
  readonly quietFor: number;
  /** 硬上限：超过就不等了，免得【在听】卡死时这一眼永远不投 */
  readonly maxMs: number;
  /** 开过麦又静下来，最多再等这么久让 ASR 出字 */
  readonly graceMs: number;
}

export type LookHoldAction = 'wait' | 'flush';

export function decideLookHold(tick: LookHoldTick): LookHoldAction {
  if (tick.busy) return tick.elapsed < tick.maxMs ? 'wait' : 'flush';
  if (!tick.sawVoice) return 'flush';
  if (tick.elapsed >= tick.maxMs) return 'flush';
  return tick.quietFor < tick.graceMs ? 'wait' : 'flush';
}
