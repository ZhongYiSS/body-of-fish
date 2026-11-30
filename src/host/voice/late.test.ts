import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { createLateBubble, LATE_BUBBLE_GRACE_MS, type LateBubblePending } from './late';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function make(graceMs = 20) {
  const wrote: LateBubblePending[] = [];
  const notes: string[] = [];
  const late = createLateBubble({
    write: (pending) => {
      wrote.push(pending);
    },
    note: (line) => {
      notes.push(line);
    },
    graceMs,
  });
  return { late, wrote, notes };
}

describe('陪伴那句等出声再写', () => {
  test('播放真开始了：取走这句，兜底作废，不会写第二遍', async () => {
    const { late, wrote, notes } = make();
    late.hold('你好呀', 'm1.jpg');
    assert.deepEqual(late.take(), { text: '你好呀', image: 'm1.jpg' });
    assert.equal(late.take(), null);
    await sleep(50);
    assert.deepEqual(wrote, []);
    assert.deepEqual(notes, []);
  });

  test('一直没人取：到点自己写出去留 flush-no-play，字还留着给晚到的播放', async () => {
    const { late, wrote, notes } = make(30);
    late.hold('外面下雨了', 'm2.jpg');
    await sleep(80);
    assert.deepEqual(wrote, [{ text: '外面下雨了', image: 'm2.jpg' }]);
    assert.deepEqual(notes, ['flush-no-play pet=main chars=5']);
    assert.deepEqual(late.take(), { text: '外面下雨了', image: 'm2.jpg' }, '兜底写过了也要还回去，好按真实音频时长重写气泡');
    assert.equal(late.take(), null);
  });

  test('兜底写过以后播放又失败：不写第二遍，只留痕', async () => {
    const { late, wrote, notes } = make(20);
    late.hold('这句很长');
    await sleep(50);
    late.fail(late.take(), 'play-failed');
    assert.deepEqual(wrote, [{ text: '这句很长' }]);
    assert.deepEqual(notes, ['flush-no-play pet=main chars=4', 'play-failed pet=main chars=4']);
  });

  test('兜底写过以后正常播放：take 还回来，下一次 hold 复位', async () => {
    const { late, wrote } = make(20);
    late.hold('一');
    await sleep(50);
    assert.deepEqual(late.take(), { text: '一' });
    late.hold('二');
    assert.deepEqual(late.take(), { text: '二' });
    assert.equal(wrote.length, 1);
  });

  test('合成失败：把没写出去的补上并留痕，空的不写', () => {
    const { late, wrote, notes } = make();
    late.fail(null, 'speak-failed');
    assert.deepEqual(wrote, []);
    assert.deepEqual(notes, []);
    late.fail({ text: 'abcd' }, 'speak-failed');
    assert.deepEqual(wrote, [{ text: 'abcd' }]);
    assert.deepEqual(notes, ['speak-failed pet=main chars=4']);
  });

  test('连着记两句：只写最后一句（前一句被顶掉）', async () => {
    const { late, wrote } = make(30);
    late.hold('一');
    late.hold('二二');
    await sleep(80);
    assert.deepEqual(wrote, [{ text: '二二' }]);
  });

  test('clear 丢掉以后不写、不留痕', async () => {
    const { late, wrote, notes } = make(20);
    late.hold('别说了');
    late.clear();
    assert.equal(late.take(), null);
    await sleep(50);
    assert.deepEqual(wrote, []);
    assert.deepEqual(notes, []);
  });

  test('留痕里的宠物名可换，默认兜底是 1.5 秒', async () => {
    assert.equal(LATE_BUBBLE_GRACE_MS, 1_500);
    const notes: string[] = [];
    const late = createLateBubble({
      write: () => {},
      note: (line) => {
        notes.push(line);
      },
      graceMs: 10,
      pet: 'other',
    });
    late.hold('嗯');
    await sleep(40);
    assert.deepEqual(notes, ['flush-no-play pet=other chars=1']);
  });
});
