/**
 * 看护的「开口闸门」：两次开口至少隔多久、太久没开口就免闸、接入 DSH 时身体闭嘴。
 *
 * 为什么单独成文件（11-26 模块化第 45 步）：状态就两个（上次开口的时刻、上次说出口的那句话），
 * 却散在宿主里谁都能改；而规则本身是用户能立刻听见的——「怎么不说话了」「怎么连着说两遍」。
 * 收进工厂后这几条能用假时钟一条条钉住，不用起看护。
 */

/** 这一次尝试说话的结果（`said` 说过、`gap` 离上句太近、`bridge` 交给会话、`empty` 空话） */
export type WatchSpeakOutcome = 'said' | 'gap' | 'bridge' | 'empty';

export interface WatchGateDeps {
  /** 两次开口至少隔多久（毫秒） */
  gapMs(): number;
  /** 超过这么久没开口就免掉间隔闸（毫秒） */
  fallbackMs(): number;
  /** 交给 DSH 会话；返回 true = 这次由会话说，身体不再出声 */
  handoff(note: string): Promise<boolean>;
  /** 真开口（送喇叭） */
  say(text: string): void;
  /** 留痕 */
  trace(line: string): void;
  /** 现在几点（测试用） */
  now?(): number;
}

export interface WatchGate {
  /** 这一拍试着说一句 */
  open(text: string, note: string): Promise<WatchSpeakOutcome>;
  /** 上次开口的时刻（毫秒；0 = 还没说过） */
  lastAt(): number;
  /** 上次说出口的那句话（空串 = 还没说过） */
  lastSaid(): string;
  /** 距离上次开口多久（毫秒；没说过是 0） */
  sinceLast(): number;
  /** 新一轮看护开始：清零（跨轮的记忆靠 memory 里的 watch 条目，不靠内存） */
  reset(): void;
}

/** 超过这个字数就截断：气泡一行念得完（与旧行为一致：60 字 + 省略号） */
export const WATCH_SAY_MAX = 60;

export function createWatchGate(deps: WatchGateDeps): WatchGate {
  let lastAt = 0;
  let lastText = '';
  const nowMs = (): number => (deps.now === undefined ? Date.now() : deps.now());

  return {
    async open(text, note) {
      const clipped = text.length > WATCH_SAY_MAX ? text.slice(0, WATCH_SAY_MAX) + '…' : text;
      if (clipped === '') return 'empty';
      const at = nowMs();
      const elapsed = lastAt === 0 ? deps.fallbackMs() : at - lastAt;
      // 最大兜底：超过这么久没开口就免掉间隔闸（按新时机基本不会触发）
      const force = elapsed >= deps.fallbackMs();
      if (lastAt !== 0 && at - lastAt < deps.gapMs() && !force) return 'gap';
      // 接入 DSH 开着：把看到的交给会话，身体不再自己说（哥哥 11-09 选 A）
      if (await deps.handoff(note)) {
        lastAt = nowMs();
        deps.trace('[watch] 交给 DSH 会话');
        return 'bridge';
      }
      lastAt = nowMs();
      lastText = clipped;
      deps.say(clipped);
      return 'said';
    },
    lastAt: () => lastAt,
    lastSaid: () => lastText,
    sinceLast: () => (lastAt === 0 ? 0 : nowMs() - lastAt),
    reset: () => {
      lastAt = 0;
      lastText = '';
    },
  };
}
