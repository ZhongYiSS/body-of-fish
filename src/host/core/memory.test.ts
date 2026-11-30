/**
 * 短期记忆的常量与切天（core/memory.ts）：**只有类型 + 两个上限 + dayKey**。
 * dayKey 决定「今天」的边界，算错会让昨天的回声跑到今天、或者跨零点突然清空。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DIARY_MAX_CHARS, TURNS_MAX, dayKey } from './memory';

describe('短期记忆：上限与切天', () => {
  it('两个上限与旧 diary.js 对齐（300 字 / 200 条）', () => {
    assert.equal(DIARY_MAX_CHARS, 300);
    assert.equal(TURNS_MAX, 200);
  });

  it('按本地时区压成 YYYY-MM-DD，月/日补零', () => {
    const t = new Date(2026, 0, 5, 9, 30).getTime();
    assert.equal(dayKey(t), '2026-01-05');
  });

  it('同一毫秒归属同一天；零点前后分属两天（跨零点切天）', () => {
    const before = new Date(2026, 5, 1, 23, 59, 59, 999).getTime();
    const after = new Date(2026, 5, 2, 0, 0, 0, 0).getTime();
    assert.equal(dayKey(before), '2026-06-01');
    assert.equal(dayKey(after), '2026-06-02');
    assert.notEqual(dayKey(before), dayKey(after));
  });

  it('两位数年份不出现，月末也不越界', () => {
    assert.equal(dayKey(new Date(2026, 11, 31, 23, 30).getTime()), '2026-12-31');
  });
});
