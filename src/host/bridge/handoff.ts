/**
 * 桥 · 把「她看到的」投给 DSH 会话（三段信封那一条路）。
 *
 * 干什么：一眼看 / 陪伴看到东西、或者一张图要交给会话时，走这里——拼信封、判断「接入 DSH」
 *   开没开、投出去，并回一个「已经交给会话了」的布尔，调用方据此决定自己还说不说。
 * 什么时候别用：DSH 没接入（`wanted` 为假）时它自己会回 false，调用方照旧本地处理；
 *   别拿它当「能不能看图」的判断——那是识图/合并模式的事。
 * 常见坑：合并模式（看图直接用对话模型）没有描述文字，信封会变成空串把这一眼吞掉，
 *   所以这里给 description 留了一句替身；另外桥刚关的那一下不要立刻改判（`wanted` 带着上一次的意愿）。
 */
import { handoffText } from '../core/bridge-handoff';

export type HandoffKind = 'look' | 'watch';

export interface BridgeHandoffDeps {
  /** 重新问一次桥：现在开着吗、还在吗 */
  refresh(): Promise<{ enabled: boolean; available: boolean }>;
  /** 桥的地址（读缓存，refresh 之后才准） */
  url(): string;
  /** 上一次问到的「接入 DSH」意愿——桥读不到时按它走 */
  wanted(): boolean;
  /** 真投出去（文字 + 图），返回是否成功 */
  say(url: string, text: string, images: string[]): Promise<boolean>;
  /** 出了问题记一笔（排查用） */
  debug(message: string): void;
}

/**
 * 交一次。返回 true = 已经交给会话（调用方到此为止，别再自己生成）；false = 没接入 / 投递失败。
 */
export async function bridgeHandoff(
  deps: BridgeHandoffDeps,
  kind: HandoffKind,
  detail: string,
  shot?: string,
): Promise<boolean> {
  // 合并模式没有描述：信封里得留一句，否则 handoffText 会返回空串把这一眼吞掉
  const text = handoffText(kind, detail.trim() === '' ? '（就看了一眼，图在下面）' : detail);
  if (text === '') return false;
  try {
    const bridge = await deps.refresh();
    // 桥读不到时按最后一次的意愿走（DSH 刚关的那一下别把话吞了）
    const wanted = bridge.enabled || (!bridge.available && deps.wanted());
    const url = deps.url();
    if (!wanted || url === '') return false;
    return await deps.say(url, text, shot === undefined ? [] : [shot]);
  } catch (error) {
    deps.debug('[bridge] 交给会话失败：' + (error instanceof Error ? error.message : String(error)));
    return false;
  }
}
