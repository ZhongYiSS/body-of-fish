import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createWatchMemo, topicKey } from './memo';

function harness(overrides: Partial<Parameters<typeof createWatchMemo>[0]> = {}) {
  const writes: { path: string; text: string }[] = [];
  const made: string[] = [];
  let clock = 1_000;
  let failRead = false;
  let failWrite = false;
  let stored = '';
  const memo = createWatchMemo({
    scenePath: 'C:/notes/scene.json',
    sceneDir: 'C:/notes',
    noteTtlMs: 600_000,
    now: () => clock,
    readText: async () => {
      if (failRead) throw new Error('没这文件');
      return stored;
    },
    writeText: async (path, text) => {
      if (failWrite) throw new Error('写不进去');
      writes.push({ path, text });
    },
    mkdirp: async (dir) => {
      made.push(dir);
    },
    ...overrides,
  });
  return {
    memo,
    writes,
    made,
    at: (ms: number) => {
      clock = ms;
    },
    breakRead: () => {
      failRead = true;
    },
    breakWrite: () => {
      failWrite = true;
    },
    seed: (text: string) => {
      stored = text;
    },
  };
}

test('第一次跑没有档案：当空档案，不炸', async () => {
  const h = harness();
  h.breakRead();
  await h.memo.load();
  assert.deepEqual(h.memo.scene().events, []);
  assert.deepEqual(h.memo.scene().topics, []);
});

test('读回档案时把四组列表都夹到上限（5/5/8/12）', async () => {
  const h = harness();
  const many = (n: number, fill: Record<string, unknown>) => Array.from({ length: n }, (_, i) => ({ ...fill, i }));
  h.seed(JSON.stringify({
    brief: '在写代码',
    events: many(9, { at: 1, what: 'x' }),
    talked: many(9, { at: 1, text: 'x' }),
    lookedUp: many(11, { at: 1, key: 'x' }),
    topics: many(20, { key: 'k', text: 'x', at: 1, imp: 2 }),
  }));
  await h.memo.load();
  const scene = h.memo.scene();
  assert.equal(scene.events.length, 5);
  assert.equal(scene.talked.length, 5);
  assert.equal(scene.lookedUp.length, 8);
  assert.equal(scene.topics.length, 12);
  assert.equal(scene.brief, '在写代码');
});

test('笔记：记一条并丢掉过期的', () => {
  const h = harness();
  h.at(1_000);
  h.memo.addNote({ at: 1_000, note: '老笔记', imp: 2 }, 1_000);
  h.at(601_001);
  h.memo.addNote({ at: 601_001, note: '新笔记', imp: 3 }, 601_001);
  assert.deepEqual(h.memo.notes().map((n) => n.note), ['新笔记']);
});

test('清空笔记：换一轮看护不留旧笔记', () => {
  const h = harness();
  h.memo.addNote({ at: 1_000, note: 'x', imp: 1 }, 1_000);
  h.memo.clearNotes();
  assert.deepEqual(h.memo.notes(), []);
});

test('时间线：空白标题不记，重置清空', () => {
  const h = harness();
  h.memo.pushWindow(1_000, '  ');
  assert.deepEqual(h.memo.timeline(), []);
  h.memo.pushWindow(1_000, '写文档');
  h.memo.pushWindow(2_000, '看视频');
  assert.deepEqual(h.memo.timeline().map((x) => x.label), ['写文档', '看视频']);
  h.memo.resetWindow();
  assert.deepEqual(h.memo.timeline(), []);
});

test('写盘节流：一分钟内只写一次，先建目录', async () => {
  const h = harness();
  h.at(10_000);
  h.memo.save();
  h.at(20_000);
  h.memo.save();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.writes.length, 1);
  assert.deepEqual(h.made, ['C:/notes']);
  assert.equal(h.writes[0]!.path, 'C:/notes/scene.json');
  h.at(80_000);
  h.memo.save();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.writes.length, 2, '过了一分钟要再写一次');
});

test('写盘失败不出声（档案是辅助不是命脉）', async () => {
  const h = harness();
  h.breakWrite();
  h.at(10_000);
  h.memo.save();
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(h.writes.length, 0);
});

test('话题主题：有事件用事件，没事件用笔记前十字', () => {
  assert.equal(topicKey('黑神话', '打完二郎神', '随便'), '黑神话|打完二郎神');
  assert.equal(topicKey('黑神话', '   ', '一二三四五六七八九十十一'), '黑神话|一二三四五六七八九十');
});
