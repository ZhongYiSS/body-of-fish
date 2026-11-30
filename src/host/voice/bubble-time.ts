/**
 * 不出声时气泡该挂多久——按字数估个下限。
 *
 * 什么时候用：陪伴 / 一眼看走到「不出声」分支（wire.ts 的 bubbleSay）时显式给 duration。
 * 什么时候别用：真播了音频的路径别用它——那边由 runSpeakClip 按「音频时长 + 尾巴」算，
 * 比估的准（say/center.ts 的 runClip）。
 * 为什么需要：气泡不走播放时前端吃默认 10 秒（electron-helper/sprite.js 的
 * BUBBLE_DURATION_MS），116 字的长句 10 秒读不完就没了（哥哥 11-27 报的那一半）。
 * 常见坑：按 UTF-16 length 算会把表情 / 生僻字算成两个字，这里用码点数。
 */
export const BUBBLE_MS_PER_CHAR = 180;
export const BUBBLE_TAIL_MS = 3_000;
export const BUBBLE_MIN_MS = 10_000;

/** 中文朗读约 5～6 字/秒；尾巴 3 秒给他反应时间。低于 10 秒还是照默认 10 秒。 */
export function estimateBubbleMs(text: string): number {
  const chars = Array.from(text.trim()).length;
  return Math.max(BUBBLE_MIN_MS, chars * BUBBLE_MS_PER_CHAR + BUBBLE_TAIL_MS);
}
