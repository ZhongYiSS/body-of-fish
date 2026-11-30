import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickTwoSentences, splitSummary, clipForVoice } from './summarize.ts';

test('兜底选句：第二句挑信息量最大的，不挑客套的末句', () => {
  const raw =
    '先说个好消息。这一版把摘要的超时从十二秒放到二十二秒，出字快了百分之四十。剩下的部分我一个字没动。你说要不要再快点？';
  const [head, second] = pickTwoSentences(raw, 60);
  assert.equal(head, '先说个好消息。');
  assert.match(second ?? '', /百分之四十|二十二秒/, '要挑带数字的那句，不是最后的反问');
  assert.ok((second ?? '').length <= 61, '每句都要在 maxChars 以内');
});

test('兜底选句：末句本身就是最有信息量的，就选末句', () => {
  const raw = '先这样吧。中间这句是在闲聊。结论：修好了，快了 3 秒。';
  const picked = pickTwoSentences(raw, 60);
  assert.equal(picked.length, 2);
  assert.match(picked[1] ?? '', /结论/);
});

test('兜底选句：只有一句就只给一句，不硬凑', () => {
  assert.deepEqual(pickTwoSentences('哥哥，喝水。', 60), ['哥哥，喝水。']);
});

test('兜底选句：空文本与纯空白回空数组', () => {
  assert.deepEqual(pickTwoSentences('', 60), []);
  assert.deepEqual(pickTwoSentences('   \n  ', 60), []);
});

test('兜底选句：代码块不算话，先剥掉', () => {
  const raw = '改在这里。```ts\nconst a = 1;\n```就这样。';
  const picked = pickTwoSentences(raw, 60);
  assert.equal(picked.length >= 1, true);
  assert.equal(picked.join('').includes('const a'), false);
});

test('兜底选句：超长句按标点截断并补省略号', () => {
  const long = '这一句特别特别长'.repeat(12) + '，后面还有内容。';
  const picked = pickTwoSentences(long, 60);
  assert.equal(picked.length, 1);
  assert.ok(picked[0].length <= 61);
});

test('splitSummary：最多两句、各自补句号、剥掉 markdown', () => {
  const out = splitSummary('**第一句**。第二句！第三句不该出现。', 60);
  assert.equal(out.length, 2);
  assert.equal(out[0], '第一句。');
  assert.equal(out[1], '第二句。'); // 现状：句末标点统一补成句号
});

test('clipForVoice：短句原样，长句断在标点', () => {
  assert.equal(clipForVoice('短句。', 20), '短句。');
  const clipped = clipForVoice('一二三四五，六七八九十，十一十二十三。', 12);
  assert.ok(clipped.length <= 13);
});
