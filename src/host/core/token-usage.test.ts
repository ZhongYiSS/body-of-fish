import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTokenUsage, tokenUsageText } from './token-usage.ts';

test('parseTokenUsage：OpenAI 三件套原样收下', () => {
  assert.deepEqual(parseTokenUsage({ prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 }), {
    input: 12,
    output: 3,
    total: 15,
  });
});

test('parseTokenUsage：整份响应里的 usage 块也能直接读', () => {
  assert.deepEqual(
    parseTokenUsage({ choices: [{ message: { content: '在的' } }], usage: { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 } }),
    { input: 7, output: 2, total: 9 },
  );
});

test('parseTokenUsage：兼容 input/output 字段，total 缺失时相加', () => {
  assert.deepEqual(parseTokenUsage({ input_tokens: 5, output_tokens: 2 }), { input: 5, output: 2, total: 7 });
});

test('parseTokenUsage：三数不齐就返回 undefined，不编数', () => {
  assert.equal(parseTokenUsage({}), undefined);
  assert.equal(parseTokenUsage({ prompt_tokens: 1 }), undefined);
  assert.equal(parseTokenUsage({ prompt_tokens: -1, completion_tokens: 2 }), undefined);
  assert.equal(parseTokenUsage(null), undefined);
});

test('tokenUsageText：给人看的一行', () => {
  assert.equal(tokenUsageText({ input: 12, output: 3, total: 15 }), '12 in / 3 out / 15 total');
});
