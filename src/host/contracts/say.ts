/**
 * 【说】的契约：一个出口（Mouth）只管「怎么呈现」，不管「说什么」。
 *
 * 优先级、打断、同一句别说两次，都在【说】的仲裁中心里；气泡、嗓子（TTS）、桥、QQ 都只是 mouth。
 * 新增一个出口 = 新增一个 mouth 文件 + boot 里注册一行。
 */
import type { Level, Utterance } from '../pipeline/types';

export type { Level, Utterance };

export interface MouthSayOptions {
  readonly petId: string;
  readonly level: Level;
  /** 这一句的完整描述（id / 来源 / 时间都在里面，出口只管用） */
  readonly utterance: Utterance;
  /** 跟这句话一起冒的表情包名（气泡用得上） */
  readonly image?: string;
  /** 气泡挂多久（毫秒）；不给由出口自己按字数估 */
  readonly durationMs?: number;
  /**
   * 出口自己的附加信息（表情包规则、TTS 参数、QQ 群号……）。
   * 【11-26 哥哥 m02548】引擎不解释，原样透传。
   */
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface MouthResult {
  readonly ok: boolean;
  readonly message?: string;
}

export interface Mouth {
  /** 稳定标识：bubble / voice / bridge / qq */
  readonly id: string;
  /** visual=只在屏幕上看，audio=会出声，remote=发到别处（仲裁按这个决定要不要掐） */
  readonly kind: 'visual' | 'audio' | 'remote';
  /** 可选：这个出口现在要不要用（开关/通道状态由它自己判断） */
  enabled?(): boolean;
  say(text: string, opts: MouthSayOptions): Promise<MouthResult>;
  /** 有的出口能直接播一段现成音频（嗓子），没有就实现空 */
  playClip?(audio: Uint8Array, mime: string, opts: MouthSayOptions): Promise<MouthResult>;
}
