/**
 * 碎碎念：从本地池里抽一句写进 pet 的 say 叶子（周期调度与菜单手动触发共用）。
 *
 * 干什么：找宠物 → 读池 → 抽一句（配图照池里写）→ 嘴不忙就写、并推一代让旧句让位。
 *
 * 什么时候用：定时碎碎念那一拍、菜单「现在说一句」、/whisper 路由。
 * 什么时候别用：别拿它当聊天 / 陪伴的出口——那两条有自己的上下文与优先级。
 *
 * 常见坑：
 *   ① 碎碎念是 1 级：正说着话（陪伴 / 一眼看 / 对话）时整条让位，不能推 epoch 把人家的话掐掉；
 *   ② 池子空着就到此为止，绝不回落模型（哥哥定的：碎碎念就是本地计时冒泡，不花 token）；
 *   ③ 池里有条目但一条都不可用（既没字也没图）→ 明确回 empty-pool，让人一眼看出是池文件的问题。
 */
import type { MemeEntry } from '../memes';
import { pickFromWhisperPool, type WhisperPoolItem } from '../whisper-pool';

/** 写了气泡的那一份数据（字符串或纯空格的 text + 可选配图文件名） */
export type WhisperSaid = { text: string; image?: string };

export type WhisperResult =
  | { ok: true; text: string; image?: string }
  | { ok: false; reason: 'unknown-pet' | 'empty-pool' | 'mouth-busy'; message?: string };

/** 宠物实例里这里用得上的两样（配置按所属条目，表情包也按条目取） */
export type WhisperPet = { entry: string; conf: Record<string, unknown> };

export type WhisperDeps = {
  /** 按 id 找宠物实例；找不到 = 这只已经被删了 */
  findPet(petId: string): WhisperPet | undefined;
  /** 读过的池条目（缓存与 mtime 由宿主那边的 readWhisperPool 管） */
  pool(): readonly WhisperPoolItem[];
  /** 这只宠物所属条目的表情包池 */
  memes(pet: WhisperPet): readonly MemeEntry[];
  /** 嘴是不是正忙着（在听 / 在想 / 正在念） */
  speakBusy(): boolean;
  /** 记一行嘴的日志（reject / 选了哪句） */
  noteSpeak(line: string): void;
  /** 推一代：还在合成中的旧句让位 */
  bumpEpoch(): void;
  /** 写进 S 的 pets.<id>.say */
  writeSay(petId: string, said: WhisperSaid): void;
};

export function publishWhisper(deps: WhisperDeps, petId: string): WhisperResult {
  const pet = deps.findPet(petId);
  // 宠物在「校验那次读」与这里之间被删了：明确失败，不生成、不写 S
  //（写下去就是一只已不存在宠物的幽灵叶子，会常驻到进程重启）
  if (pet === undefined) return { ok: false, reason: 'unknown-pet', message: '没有这只桌宠：' + petId };
  const poolItems = deps.pool();
  if (poolItems.length > 0) {
    const said = pickFromWhisperPool(poolItems, deps.memes(pet));
    // 池里有条目但一条都不可用（既没字也没图）→ 明确回 empty-pool，不退化成「静默去叫模型」
    if (said === undefined) return { ok: false, reason: 'empty-pool', message: '碎碎念池里没有可用的句子' };
    // 碎碎念是 1 级：她正在说话时整条让位——以前这里无条件推一代，等于把正在念的那句掐掉
    if (deps.speakBusy()) {
      deps.noteSpeak('reject key=whisper priority=low reason=mouth-busy');
      return { ok: false, reason: 'mouth-busy', message: '正在说话，碎碎念这次跳过' };
    }
    deps.bumpEpoch(); // 碎碎念是「立刻说」：推一代，让还在合成中的旧句让位（抢气泡）
    deps.writeSay(petId, said);
    return { ok: true, ...said };
  }
  // 【本鱼改造 · 10-30 只走本地】池子空着就安静，不偷偷调云端：那样既是偷偷花钱，
  // 也让「我明明关了 AI 它还在说话」变成怪事。【11-18 收口】两种模式都到此为止。
  return { ok: false, reason: 'empty-pool', message: '碎碎念池里没有可用的句子' };
}
