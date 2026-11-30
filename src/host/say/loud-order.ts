/**
 * /say-loud 的先后票（2.14 插队的第一种改法，哥哥 m09978 选了①）。
 *
 * 干什么：把同时进来的 /say-loud 按「请求到达」的顺序送进仲裁中心。每条请求一进门先领一张票，
 *   合成完、交给 playClip 之前等前一张票放行；前一张「真的开念」或「放弃」时放行下一张。
 *   后发的短句哪怕合成更快，也只能排在先发那句后面。
 *
 * 什么时候用：routes/voice.ts 的 /say-loud 入口；一张票只配一条请求。
 * 什么时候别用：对话 / 陪伴的 say 路径——那条在 job 里合成，本来就按入队顺序走，别套两层。
 *
 * 常见坑：
 *   - release 必须在 finally 里调（合成失败、被抢占、抛异常都要放行），否则后面全卡死；
 *   - 放行时机是「开念」，不是「念完」：念完才放行会把排队拖成整段串行；
 *   - 等待有上限（默认 40 秒，防上游卡死把队列吊住）；超时只管放行，不改别的语义。
 */
export interface LoudTicket {
  /** 前一张放行时 resolve；第一张立刻 resolve */
  turn: Promise<void>;
  /** 交票（幂等）：这一条已经开念，或不再需要排队 */
  release(): void;
  /** 等超时了（前一张一直没开念） */
  timedOut(): boolean;
}

export interface LoudOrder {
  reserve(): LoudTicket;
}

export function createLoudOrder(waitMs = 40_000): LoudOrder {
  let tail: Promise<void> = Promise.resolve();
  const reserve = (): LoudTicket => {
    const prev = tail;
    let released = false;
    let resolveGate!: () => void;
    tail = new Promise<void>((resolve) => {
      resolveGate = resolve;
    });
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve();
      }, waitMs);
      timer.unref?.();
    });
    const turn = Promise.race([prev, timeout]).then(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
    return {
      turn,
      release: () => {
        if (released) return;
        released = true;
        if (timer !== undefined) clearTimeout(timer);
        resolveGate();
      },
      timedOut: () => timedOut,
    };
  };
  return { reserve };
}
