import { companionLookPrompt, VISION_ONLY_ASK } from '../mind/prompts';

/**
 * 陪伴那一拍的「看」：取帧之后，从「要不要识图」到「这一拍说什么」。
 *
 * 和「一眼看」（see/look.ts）是两条路，理由不一样：
 * - 一眼看是哥哥自己点的，看完要**说出口**（走嗓子仲裁），并且先按住等他说话；
 * - 陪伴是定时自己看一眼，只**产出这一拍要说的一句话**，出声由 companion 自己调度。
 * 但两条路共用同一套判断：合并模式（截图直接给对话模型）、按住等语音、接入 DSH 就只看不说。
 *
 * 返回空串 = 这一拍不说话（任何一步没接上/失败都这样，绝不冒报错气泡）。
 */
export interface CompanionLookDeps<L> {
  /** 记一行诊断（宿主给 debugTrace）。 */
  debug(message: string): void;
  /** 「看图直接用对话模型」开着 && 模型真能看图。 */
  merged(): Promise<boolean>;
  eyesReady(): { ready: boolean; reason?: string };
  eyesLook(shot: string, windowTitle: string): Promise<{ text: string }>;
  /** 先按住这张图等他开口；按住返回 true。 */
  hold(
    shot: string,
    description: string,
    fallback: () => Promise<void>,
    options: { attachImage?: boolean; described?: boolean },
  ): Promise<boolean>;
  handoff(description: string, shot?: string): Promise<boolean>;
  speak(description: string, live: L, shot?: string): Promise<void>;
  /** 拼好人设 + 记忆 + 画面笔记 + 缘由 + 现场；找不到 main 的配置时给 null。 */
  system(live: L): Promise<string | null>;
  history(): Promise<unknown[]>;
  pool(): unknown[];
  images(shot: string): Promise<unknown[]>;
  think(input: CompanionAsk): Promise<{ ok: boolean; text?: string; message?: string }>;
  remember(text: string): void;
  /** 把这一眼的描述塞回会话（接入 DSH 时）。 */
  bridgeImage(description: string): void;
  /** 这一拍结束，撤掉「正在看」。 */
  dropStatus(): void;
}

export interface CompanionAsk {
  system: string;
  history: unknown[];
  ask: string;
  pool: unknown[];
  images: unknown[];
  shot?: string;
}

export async function companionLook<L extends { title: string; line: string }>(
  deps: CompanionLookDeps<L>,
  shot: string,
  live: L,
): Promise<string> {
  try {
    const merged = await deps.merged();
    let description = '';
    if (merged) {
      deps.debug('[look] 合并模式：跳过识图，图直接交给对话模型');
    } else {
      const eyes = deps.eyesReady();
      if (!eyes.ready) {
        deps.debug('[look] 识图没就绪：' + String(eyes.reason ?? ''));
        return '';
      }
      let seen = '';
      try {
        seen = (await deps.eyesLook(shot, live.title)).text;
      } catch (error) {
        deps.debug('[look] 识图失败：' + (error instanceof Error ? error.message : String(error)));
        return '';
      }
      description = seen.trim();
      if (!description) {
        deps.debug('[look] 识图回了空描述');
        return '';
      }
    }
    const mergeShot = merged ? shot : undefined;
    deps.debug('[look] 看到：' + description.slice(0, 120));
    // 定时一眼看也吃「等语音」这个开关：先按住这张图，他开口就并进那一轮，等到上限再补说。
    if (
      await deps.hold(
        shot,
        description,
        async () => {
          await deps.speak(description, live, mergeShot);
        },
        merged ? { attachImage: true, described: false } : {},
      )
    ) {
      deps.debug('[look] 这一眼先按住，等他说话');
      return '';
    }
    // 接入 DSH 开着：本鱼只看不说，交给会话。
    if (await deps.handoff(description, mergeShot)) {
      deps.debug('[look] 已交给 DSH 会话');
      return '';
    }
    const system = await deps.system(live);
    if (system === null) {
      deps.debug('[look] 找不到 main 这只会话配置');
      return '';
    }
    const ask = description === '' ? VISION_ONLY_ASK : companionLookPrompt(description);
    const generated = await deps.think({
      system,
      history: await deps.history(),
      ask,
      pool: deps.pool(),
      images: mergeShot === undefined ? [] : await deps.images(mergeShot),
      ...(mergeShot === undefined ? {} : { shot: mergeShot }),
    });
    if (!generated.ok) {
      deps.debug('[look] 说话失败：' + String(generated.message ?? ''));
      return '';
    }
    const text = (generated.text ?? '').trim();
    deps.debug('[look] 说：' + text);
    if (text === '') return '';
    // 说出口的话进对话历史（和对话/陪伴同一个池）
    deps.remember(text);
    // 陪伴看到的画面也要塞回会话（哥哥说「陪伴好像没有塞入会话」）
    deps.bridgeImage(description);
    return generated.text ?? '';
  } finally {
    // 不管看到没看到、说没说出口，这一拍结束就把「正在偷看」撤掉
    deps.dropStatus();
  }
}
