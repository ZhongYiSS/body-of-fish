/**
 * 【想】的契约：一个模型渠道（MindProvider）只管「把这一轮问出答案」。
 *
 * 屏幕/耳朵/对话都归【看】；拼 system、查历史、取消、去重归【想】的引擎；
 * 「问 DSH 会话」「问自己填 key 的网关」「问独立模式」都只是不同的 provider。
 * 识图也归这里（它本质是「调模型」，不是「收消息」）——哥哥 m02497 确认。
 *
 * 新增一个渠道 = 新增一个 provider 文件 + boot 里注册一行。【想】的引擎不认识 OpenAI/Anthropic/DSH。
 */
import type { Level, SenseEvent } from './sense';

export interface MindRequest {
  readonly petId: string;
  /** 这一轮多急（决定要不要抢话、要不要等） */
  readonly level: Level;
  /** 这一轮要它理解的东西（听一句 / 看到一屏 / 手动输入） */
  readonly input: readonly SenseEvent[];
  /** 拼好的 system（人格 + 记忆 + 屏幕流水 + 缘由块）；谁拼谁负责，provider 不拼 */
  readonly system: string;
  /** 最近对话（30 分钟窗口，和陪伴/看一眼共用同一份） */
  readonly history: readonly { readonly role: 'user' | 'assistant'; readonly content: string }[];
  /** 要一起交给模型的图（本地绝对路径） */
  readonly images?: readonly string[];
  /** 期望它是「主动说一句」还是「跟他对话」 */
  readonly intent: 'speak' | 'reply';
  /**
   * 调用方塞的任意元数据（提示词版本、场景标记、实验开关……）。
   * 【11-26 哥哥 m02548】引擎**不解释**这个字段，只原样透传给 provider；
   * 这样加新的场景信息不用改契约、更不用改引擎。
   */
  readonly meta?: Readonly<Record<string, unknown>>;
}

export interface MindReply {
  readonly ok: boolean;
  readonly text: string;
  /** 失败时给人看的理由 */
  readonly message?: string;
  /** 这次实际用的渠道（日志/自检用） */
  readonly provider: string;
}

/** 流式与生命周期钩子：渠道能流就流，不能流就只在最后给全文（引擎不强制） */
export interface MindHooks {
  /** 增量文本（陪伴的「提前开口」靠它） */
  onDelta?(text: string): void;
  /** 拿到第一个字（打点/灯用） */
  onFirstToken?(): void;
}

export interface MindProvider {
  /** 稳定标识：dsh-session / standalone / gateway / vision（识图） */
  readonly id: string;
  /** 这个渠道现在能不能用；不能就给人话（自检、菜单靠它） */
  available(): { readonly ready: boolean; readonly message?: string };
  ask(request: MindRequest, signal: AbortSignal, hooks?: MindHooks): Promise<MindReply>;
}
