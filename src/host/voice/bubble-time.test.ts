import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { estimateBubbleMs, BUBBLE_MIN_MS } from './bubble-time';

describe('不出声时气泡时长按字数估', () => {
  test('短句照默认 10 秒，空格不算字', () => {
    assert.equal(BUBBLE_MIN_MS, 10_000);
    assert.equal(estimateBubbleMs('在呢'), 10_000);
    assert.equal(estimateBubbleMs('   '), 10_000);
  });

  test('长句按 180ms/字 + 3 秒，不设上限', () => {
    assert.equal(estimateBubbleMs('字'.repeat(100)), 100 * 180 + 3_000);
  });

  test('按码点算，不按 UTF-16 单元（一个表情算一个字）', () => {
    assert.equal(estimateBubbleMs('🐟'.repeat(60)), 60 * 180 + 3_000);
  });
});
