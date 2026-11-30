/**
 * 开机那几只定时器（桥心跳 / 陪伴调参热更新 / 陪伴自恢复 / 落盘清理）。
 *
 * 为什么搬出来：这几只 timer 以前和「菜单长轮询」「歌词开机」挤在同一段 effect 里，
 * 想看「自恢复到底试了几次、什么时候放弃」要翻三层闭包；而它恰恰是最容易静默失效的一种——
 * 停了不报错，用户只看到「上次开着，这次没自己接着陪」。
 *
 * 状态只有两样：每只 timer 的句柄，和自恢复已经试了几次。两样都在工厂里，dispose 一次清干净。
 */

/** 自恢复那一拍的结果：起来了 / 不该再试 / 再等等 */
export type BootAutoVerdict = 'started' | 'stop' | 'retry';

export interface BootTimersDeps {
  /** 桥心跳：问一次桥状态 + 刷菜单（20 秒） */
  bridgeTick(): void;
  /** 调参热更新：陪伴开着时把当前参数推下去（5 秒） */
  tuneTick(): void;
  /** 陪伴自恢复：上次是开着关掉的，自己接着看 */
  autoTick(): BootAutoVerdict;
  /** 起手各跑一次的落盘清理（剧情缓存 / 陪伴笔记 / 屏幕流水） */
  cleanups(): Array<() => Promise<unknown>>;
  bridgeEveryMs?: number;
  tuneEveryMs?: number;
  autoEveryMs?: number;
  /** 自恢复最多试几拍（默认 12 ≈ 一分钟） */
  autoTries?: number;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
  log?(line: string): void;
}

export interface BootTimers {
  /** 起所有定时器 + 跑一次清理；返回 stop */
  start(): () => void;
}

const BRIDGE_EVERY_MS = 20_000;
const TUNE_EVERY_MS = 5_000;
const AUTO_EVERY_MS = 5_000;
const AUTO_TRIES = 12;

export function createBootTimers(deps: BootTimersDeps): BootTimers {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number): unknown => setInterval(fn, ms));
  const clearTimer = deps.clearTimer ?? ((handle: unknown): void => clearInterval(handle as NodeJS.Timeout));
  const start = (): (() => void) => {
    const handles: unknown[] = [];
    deps.bridgeTick();
    handles.push(setTimer(() => deps.bridgeTick(), deps.bridgeEveryMs ?? BRIDGE_EVERY_MS));
    handles.push(setTimer(() => deps.tuneTick(), deps.tuneEveryMs ?? TUNE_EVERY_MS));
    let tries = 0;
    const maxTries = deps.autoTries ?? AUTO_TRIES;
    const autoTimer = setTimer(() => {
      tries += 1;
      const verdict = deps.autoTick();
      if (verdict !== 'retry') {
        clearTimer(autoTimer);
        return;
      }
      // 眼睛一直不亮（驱动没装 / 用户没授权）就别无限试下去，白刷一分钟日志就停
      if (tries >= maxTries) clearTimer(autoTimer);
    }, deps.autoEveryMs ?? AUTO_EVERY_MS);
    handles.push(autoTimer);
    for (const run of deps.cleanups()) {
      void run().catch(() => {});
    }
    return () => {
      for (const handle of handles) clearTimer(handle);
      handles.length = 0;
    };
  };
  return { start };
}
