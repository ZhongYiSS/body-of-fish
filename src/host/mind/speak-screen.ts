/**
 * mind/speak-screen.ts —— 把「看到什么」变成一句说出口的话（【想】那一类）。
 *
 * 干什么：
 *   1) 组 system（人格 + 记忆 + 画面笔记 + 缘由 + 现场）——由宿主给现成的串，这里只拼；
 *   2) 定这次的话头：有描述就用 companionLookPrompt，没描述（合并模式看图）就换「看清这张图」；
 *   3) 交给模型说一句 → 说出口 → 记进对话历史 → 顺带把画面投进会话。
 *
 * 什么时候用：一眼看（lookOnce）和定时一眼看被按住、没等到话时补说这一句；陪伴那条路自己另有 reasonBlock。
 *
 * 什么时候别用：不接 DSH 也不接模型时；这函数会真调模型、真出声。
 *
 * 常见坑：
 *   - 「没描述」不等于出错：合并模式（看图直接用对话模型）就是没描述、图在下面，话头必须换，
 *     否则模型拿到一句「照这段描述说一句」却看不到描述。
 *   - 缘由一律按 look 写：定时那一拍被按住后补说，本质仍是这一眼没说出口，
 *     说成「他刚让我看一眼」比假装自己在陪伴更贴（陪伴自己那条路另有 reasonBlock('watch')）。
 *   - 说出口的话也要进对话历史，否则下一轮她不知道自己刚说了什么（不接 DSH 时靠这个上下文）。
 */
import { companionLookPrompt, VISION_ONLY_ASK } from './prompts';

export { VISION_ONLY_ASK } from './prompts';

export interface SpeakScreenDeps {
  /** 一眼看的 system（人格 + 记忆块 + 画面笔记 + 缘由 + 现场），宿主已经拼好 */
  system(): Promise<string>;
  /** 表情池；不许图时给空数组 */
  pool(): unknown[];
  /** 让模型说一句；shot 有值 = 图在下面（宿主决定怎么塞给模型）；system 已经拼好，模型调用两头共用 */
  think(
    ask: string,
    shot: string | undefined,
    system: string,
  ): Promise<{ ok: boolean; text?: string; message?: string; image?: unknown }>;
  /** 真说出口（带模型顺手挑的表情：图池开着时模型会在回复里点名一张） */
  say(text: string, image: unknown): Promise<unknown>;
  /** 说出口之后收一收状态提示 */
  afterSay(): void;
  /** 记进对话历史 */
  remember(text: string): void;
  /** 摘一句进今日高亮 */
  highlight(text: string): void;
  /** 把这一眼看到的画面投进 DSH 会话（不接 DSH 时内部自己跳过） */
  handoffImage(description: string): void;
}

/**
 * 看一眼之后说一句。
 * @param description 识图给的描述；合并模式传 ''
 * @param liveLine 现场那一行（窗口/页面/播放状态）
 * @param shot 截图路径（合并模式一定要有，否则模型没图可看）
 */
export async function speakScreen(
  deps: SpeakScreenDeps,
  description: string,
  liveLine: string,
  shot: string | undefined,
): Promise<{ ok: boolean; message?: string }> {
  const system = (await deps.system()) + liveLine;
  const ask = description.trim() === '' ? VISION_ONLY_ASK : companionLookPrompt(description);
  const generated = await deps.think(ask, shot, system);
  if (!generated.ok) return { ok: false, message: generated.message ?? '模型没接上' };
  const text = (generated.text ?? '').trim();
  if (text === '') return { ok: false, message: '模型没说话' };
  await deps.say(text, generated.image);
  deps.afterSay();
  deps.remember(text);
  deps.highlight(text);
  deps.handoffImage(description);
  return { ok: true };
}

/** 给测试和日志用：这个池子有没有图（宿主那边是表情池） */
export function hasPool(pool: unknown[]): boolean {
  return Array.isArray(pool) && pool.length > 0;
}
