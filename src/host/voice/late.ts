/**
 * 「等音频真的开始，再把这句话写出来」——陪伴那条线的占位状态机。
 *
 * 为什么单放一个文件：陪伴的气泡以前在合成之前就冒，声音和字差半秒（哥哥 11-16 报的
 * 「声音和气泡配合不默契」）。改法是先记账、等播放真的开始由 runSpeakClip 写；
 * 兜底是 1.5 秒还没等到 play 就把真话写出来——宁可晚一点，也不能没字。
 *
 * 这里只管那份「还没写出去的句子」和它的兜底计时器；写气泡、留痕都由宿主注入，
 * 所以测试能全用假的、不用起宿主。
 */
export interface LateBubblePending {
  text: string;
  /** 配这张表情包（可选） */
  image?: string;
}

export interface LateBubbleDeps {
  /** 真写出去（宿主里是 writeSayBubble(petId, 'companion', …)） */
  write(pending: LateBubblePending): void;
  /** 留痕（宿主里是 noteBubble） */
  note(line: string): void;
  /** 兜底等多久；默认 1.5 秒 */
  graceMs?: number;
  /** 留痕里的宠物名，默认 main */
  pet?: string;
}

export interface LateBubble {
  /** 记下这一句（替换上一句）：等着播放开始来取，1.5 秒没等到就自己写出去 */
  hold(text: string, image?: string): void;
  /** 播放要开始了：取走并作废兜底（这句话由 runSpeakClip 写）；兜底已经写过的也还回来，好重写气泡时长 */
  take(): LateBubblePending | null;
  /** 这一步失败了：把没写出去的这句补上（兜底已写过就不重复写），并留痕 */
  fail(pending: LateBubblePending | null, reason: string): void;
  /** 直接丢掉（停陪伴 / 收摊时用）：不写、不留痕 */
  clear(): void;
}

/** 兜底等多久：合成慢的接口 1 秒上下，给 1.5 秒还能等到 play；再久字就迟到了。 */
export const LATE_BUBBLE_GRACE_MS = 1_500;

export function createLateBubble(deps: LateBubbleDeps): LateBubble {
  const graceMs = deps.graceMs ?? LATE_BUBBLE_GRACE_MS;
  const pet = deps.pet ?? 'main';
  let pending: LateBubblePending | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  // 兜底已经把这句写出去过。播放晚到时 take() 照样把它交给 runSpeakClip（开播那一刻按
  // 真实音频时长重写气泡）；但 fail() 不再补写一遍——字已经在屏幕上了。
  let flushed = false;

  const disarm = (): void => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const take = (): LateBubblePending | null => {
    disarm();
    const lost = pending;
    pending = null;
    return lost;
  };

  const note = (reason: string, text: string): void => {
    deps.note(reason + ' pet=' + pet + ' chars=' + text.length);
  };

  const fail = (lost: LateBubblePending | null, reason: string): void => {
    if (lost === null) return;
    // 兜底已经写过了就别再写一遍（同一句写两次会闪）；留痕照留，方便查
    if (!flushed) deps.write(lost);
    flushed = false;
    note(reason, lost.text);
  };

  const hold = (text: string, image?: string): void => {
    pending = image === undefined ? { text } : { text, image };
    flushed = false;
    disarm();
    timer = setTimeout(() => {
      timer = null;
      const lost = pending;
      if (lost === null) return;
      // 【汐儿 · 11-27】兜底写出去以后**不清 pending**：合成慢的长句等播放真的开始，还要靠
      // 它把 bubbleText 交给 runSpeakClip，在开播那一刻按真实音频时长重写气泡。以前这里置
      // null，播放晚到就拿到空、气泡一直停在默认 10 秒——24 秒的话，字 10 秒就没了。
      flushed = true;
      deps.write(lost);
      note('flush-no-play', lost.text);
    }, graceMs);
    timer.unref?.();
  };

  return {
    hold,
    take,
    fail,
    clear: () => {
      disarm();
      pending = null;
      flushed = false;
    },
  };
}
