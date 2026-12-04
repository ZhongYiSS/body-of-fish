/**
 * 念一段话：**一句话一个气泡，按句依次冒**（哥哥 11-01）。
 *
 * 规矩（搬出来的时候一字没改）：
 * - 每句独立合成、独立播放、独立气泡；气泡时长 = 该句音频 + 尾巴。
 * - 句与句之间至少隔一个间隔：`gap()` 在每句**起念前**统一补（起算点是上一句念完）。
 * - 代数变了就整段让位：新的一句进来，旧回复剩下的句子直接不念。
 * - 配图挂最后一句：说完最后一句再出表情，不会抢在话前面。
 * - 嗓子没配好：整段当一个普通气泡写出去（不能因为没嗓子就不让人看见字）。
 * - 某一句合成失败：这一句写字，接着念下一句；一句坏掉不许吞掉整段。
 *
 * 【11-26 模块化第 50 步】从 index.ts 搬出来。这段以前是 100 行、夹在「提前合成池」和
 * 「仲裁中心」中间，五条出声路径全走它，却一条断言都没有——只能在装机后靠耳朵听。
 * 现在它只管顺序，把「怎么写气泡 / 怎么留痕 / 哪个代数」全交给宿主注入。
 */
import type { SynthCache, SynthClip } from './synth';

export type LoopSource = 'chat' | 'companion';

export interface LoopBubble {
  text: string;
  image?: string;
  duration?: number;
  imageDuration?: number;
  level?: number;
}

export interface LoopSpec {
  petId: string;
  source: 'chat' | 'companion' | 'dsh' | 'look' | 'mutter';
  /** 气泡级别：1 = 碎碎念，2 = 陪伴/一眼看，3 = 对话 */
  level?: number;
  text: string;
  image?: string;
  /** 要不要出声；false = 只冒泡 */
  voice: boolean;
  /** 真的要出声了：调用方把保底闸换成「音频时长 + 尾巴」重新计时 */
  onPlayStart?: (audioMs: number) => void;
}

export interface LoopOutcome {
  ok: boolean;
  message?: string;
  interrupted?: boolean;
}

export interface SpeakLoopDeps {
  /** 当前代数：变了就让位 */
  epoch(): number;
  voiceReady(): boolean;
  synth: SynthCache;
  writeBubble(petId: string, source: LoopSource, bubble: LoopBubble): void;
  /** 等够两句之间的空隙（起算点是上一句念完） */
  gap(): Promise<void>;
  /** 一句念完了：记时间，下一句要等够间隔 */
  markEnd(): void;
  play(audio: Uint8Array, mime: string, onStart: () => void, atEpoch: number): Promise<void>;
  split(text: string): string[];
  audioMs(audio: Uint8Array): number;
  /** 嗓子相关的留痕（logs/mouth.log，tag=voice） */
  issue(line: string): void;
  /** 气泡相关的留痕（logs/mouth.log，tag=bubble） */
  noteBubble(line: string): void;
  /** 声音真的要起来了：撤【在想】、撤【在听】（不是合成前） */
  beforeShow(): void;
  /** 气泡要写的那一刻：撤【在看】，挂【在说】 */
  showHint(line: string): void;
  /** 主气泡归谁（碎碎念不许盖掉） */
  claimOwner(petId: string, source: LoopSource): void;
  /** 真说出口的每句话进卷（上下文两边同步） */
  recordSaid(line: string): void;
  /** 整段收尾（成功失败都要）：撤【在说】 */
  finishHint(): void;
  /** 气泡多余的那截（音频时长 + tailMs） */
  tailMs: number;
  /** 配图（表情包）显示多久 */
  memeMs: number;
}

export interface SpeakLoop {
  runText(spec: LoopSpec, myEpoch: number): Promise<LoopOutcome>;
}

export const MIN_BUBBLE_MS = 3_000;

export function createSpeakLoop(deps: SpeakLoopDeps): SpeakLoop {
  const inner = async (spec: LoopSpec, myEpoch: number): Promise<LoopOutcome> => {
    const petId = spec.petId;
    const source: LoopSource = spec.source === 'chat' || spec.source === 'mutter' ? 'chat' : 'companion';
    const { text, image } = spec;
    const withLevel = (bubble: LoopBubble): LoopBubble => (spec.level === undefined ? bubble : { ...bubble, level: spec.level });
    if (!spec.voice) {
      deps.writeBubble(petId, source, withLevel(image === undefined ? { text } : { text, image }));
      return { ok: true };
    }
    const sentences = deps.split(text);
    if (!deps.voiceReady()) {
      deps.issue(`synth-skip voice-not-ready pet=${petId} src=${source} chars=${text.length} say=${text.slice(0, 24)}`);
      deps.writeBubble(petId, source, withLevel(image ? { text, image } : { text }));
      return { ok: true };
    }
    // 串行合成、首句优先：并发会把嗓子堵死（实测首句等了 21.7 秒）。
    // 链上第一个就是第一句，后面排着队合成；念到哪、合成到哪，不抢。
    let synthChain: Promise<unknown> = Promise.resolve();
    const jobs = sentences.map((line, i) => {
      const warm: Promise<SynthClip | null> | undefined = i === 0 ? deps.synth.take(line) : undefined;
      const task = warm ?? synthChain.then(() => deps.synth.synth(line));
      synthChain = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    });
    for (let i = 0; i < sentences.length; i += 1) {
      if (myEpoch !== deps.epoch()) {
        deps.issue(`synth-skip superseded epoch=${myEpoch} now=${deps.epoch()} i=${i}/${sentences.length} pet=${petId}`);
        return { ok: false, interrupted: true };
      }
      const line = sentences[i];
      const isLast = i === sentences.length - 1;
      const said = await jobs[i];
      if (!said) {
        // 合成失败是「有气泡没声音」的头号嫌疑，必须留痕。
        // 这一句写字，后面的句子继续合成/播放；一句坏掉不能吞掉整段。
        deps.issue(`synth-failed pet=${petId} src=${source} i=${i}/${sentences.length} say=${line.slice(0, 24)}`);
        if (myEpoch !== deps.epoch()) return { ok: false, interrupted: true };
        deps.writeBubble(
          petId,
          source,
          withLevel(
            isLast && image
              ? { text: line, image, imageDuration: deps.memeMs, duration: MIN_BUBBLE_MS }
              : { text: line, duration: MIN_BUBBLE_MS },
          ),
        );
        deps.claimOwner(petId, source);
        continue;
      }
      const audioMs = deps.audioMs(said.audio);
      const duration = Math.max(MIN_BUBBLE_MS, audioMs + deps.tailMs);
      // 真的要出声了：保底闸从「合成 30 秒」换成「音频时长 + 尾巴」，重新计时
      spec.onPlayStart?.(audioMs);
      await deps.gap();
      if (myEpoch !== deps.epoch()) {
        deps.issue(`synth-skip superseded-after-gap epoch=${myEpoch} now=${deps.epoch()} i=${i}/${sentences.length} pet=${petId}`);
        return { ok: false, interrupted: true };
      }
      // 气泡等语音**开始**才冒，时长 = 音频 + 尾巴。
      let shown = false;
      const show = (): void => {
        if (shown) return;
        shown = true;
        deps.beforeShow();
        if (myEpoch !== deps.epoch()) {
          deps.noteBubble(`skip superseded epoch=${myEpoch} now=${deps.epoch()} i=${i}/${sentences.length} pet=${petId} src=${source} chars=${line.length}`);
          return;
        }
        deps.claimOwner(petId, source);
        deps.showHint(line);
        deps.recordSaid(line);
        deps.writeBubble(
          petId,
          source,
          withLevel(
            isLast && image
              ? { image, imageDuration: deps.memeMs, text: line, duration }
              : { text: line, duration },
          ),
        );
        deps.noteBubble(`write pet=${petId} src=${source} i=${i}/${sentences.length} chars=${line.length} dur=${duration}ms image=${image ?? '-'}`);
      };
      await deps.play(said.audio, said.mime, show, myEpoch);
      if (!shown) {
        deps.noteBubble(`fallback no-start-callback pet=${petId} src=${source} chars=${line.length} dur=${duration}ms`);
        show();
      }
      deps.markEnd();
    }
    return myEpoch === deps.epoch() ? { ok: true } : { ok: false, interrupted: true };
  };

  return {
    runText: async (spec, myEpoch) => {
      try {
        return await inner(spec, myEpoch);
      } finally {
        deps.finishHint();
      }
    },
  };
}
