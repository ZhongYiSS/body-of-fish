/**
 * 看一眼之后「说一句」的接线：把宿主的本事（找配置、拼 system、调模型、出声、投会话）
 * 收成一个工厂，主体仍交给 mind/speak-screen。
 *
 * 为什么单独一层：这段原来在宿主里是 95 行闭包，掺着「独立版塞 base64 图 / 宿主版走附件服务」
 * 「接不接 DSH 都要同一个上下文」这些判断——搬出来后宿主只剩一句 `speakAboutScreen = speakAbout(...)`。
 *
 * 常见坑：
 *   - `reason` 参数**不参与**拼缘由（缘由一律按 look 写，理由见 mind/speak-screen.ts 文件头）；
 *   - 合并模式（没描述）也要能说：图在 shotPath 里，话头由 speakScreen 换成 VISION_ONLY_ASK；
 *   - 上下文必须和陪伴、对话同一个池（最近 30 分钟的回声），否则她不知道刚才在说什么；
 *   - `thinkOnScreen` 的【想】提示留在宿主（它有定时器状态），这里只要求「问模型」这一个动作。
 */
import { speakScreen } from '../mind/speak-screen';

/** 宿主找出来的那只宠物（只用到 conf / entry 两块） */
export interface SpeakAboutPet {
  conf: Record<string, unknown>;
  entry: string;
}

/** 一次「想一想」：图块已备好，模型两头由宿主选（自带网关 or 宿主默认模型） */
export interface SpeakAboutAsk {
  system: string;
  question: string;
  pool: unknown[];
  images: unknown[];
  /** 截图路径（有值 = 让模型直接看图） */
  shotPath: string | undefined;
  /** 这一问归哪个「想」会话：手动一眼看用 look，陪伴用 screen */
  session?: 'screen' | 'look';
}

export interface SpeakAboutDeps {
  /** 主宠物（找不到就回 ok:false，绝不自己编一条） */
  findMain(): SpeakAboutPet | undefined;
  /** 表情池（不许图时给空数组） */
  poolFor(pet: SpeakAboutPet): unknown[];
  /** 一眼看的 system（人格 + 记忆 + 画面笔记 + 缘由） */
  systemFor(pet: SpeakAboutPet, reason: 'look' | 'watch'): Promise<string>;
  /** 把截图变成模型能吃的图块（独立版塞 base64，宿主版走附件服务） */
  imageParts(shotPath: string): Promise<unknown[]>;
  /** 最近 30 分钟的回声（对话 / 看一眼 / 陪伴共用） */
  history(): Promise<unknown[]>;
  /** 真正问模型 */
  ask(
    pet: SpeakAboutPet,
    req: SpeakAboutAsk & { history: unknown[] },
  ): Promise<{ ok: boolean; text?: string; message?: string; image?: unknown }>;
  /** 说出口（带模型顺手挑的表情） */
  say(text: string, image: string | undefined): Promise<unknown>;
  afterSay(): void;
  remember(text: string): void;
  highlight(text: string): void;
  /** 把画面投进 DSH 会话（不接 DSH 时宿主内部自己跳过） */
  handoffImage(description: string): void;
  /** 观测点（测试用）：这一问带了多少历史、几张图 */
  onAsk?(req: SpeakAboutAsk & { history: unknown[] }): void;
}

export function createSpeakAbout(
  deps: SpeakAboutDeps,
): (
  description: string,
  live: { line: string },
  reason: 'look' | 'watch',
  shot?: string,
) => Promise<{ ok: boolean; message?: string }> {
  return async (description, live, reason, shot) => {
    const found = deps.findMain();
    if (found === undefined) return { ok: false, message: '找不到桌宠配置' };
    const pool = deps.poolFor(found);
    return speakScreen(
      {
        system: () => deps.systemFor(found, reason),
        pool: () => pool,
        think: async (question, shotPath, system) => {
          // 刚看到的那张图本身就是这次的话头；图块怎么塞给模型由宿主决定
          const images = shotPath === undefined ? [] : await deps.imageParts(shotPath);
          const history = await deps.history();
          const req = {
            system,
            question,
            pool,
            images,
            shotPath,
            history,
            // 手动一眼看不能被陪伴 tick 顶掉：两路用不同的「想」会话
            session: reason === 'look' ? ('look' as const) : ('screen' as const),
          };
          deps.onAsk?.(req);
          return deps.ask(found, req);
        },
        // 看一眼和陪伴一样是最高优先级（哥哥 11-09 晚定的规矩）
        say: async (text, image) => deps.say(text, typeof image === 'string' ? image : undefined),
        afterSay: () => deps.afterSay(),
        // 说出口的话也进对话历史（和陪伴、语音同一个池）
        remember: (text) => deps.remember(text),
        highlight: (text) => deps.highlight(text),
        handoffImage: (seen) => deps.handoffImage(seen),
      },
      description,
      live.line,
      shot,
    );
  };
}
