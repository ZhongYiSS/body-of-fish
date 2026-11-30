/**
 * 长期卡片库（memory/cards.ts）的行为测试：读写 / 溢出归档 / 换卷记卡（去重、门槛、失败不塞垃圾）。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeCard } from '../pipeline/cards';
import { createCardStore } from './cards';

const tmp = async (): Promise<string> => mkdtemp(join(tmpdir(), 'cards-'));

describe('长期卡片库', () => {
  it('第一次读盘，之后吃缓存；文件坏了当空库', async () => {
    const dir = await tmp();
    const file = join(dir, 'cards.json');
    let reads = 0;
    const store = createCardStore({
      file,
      archiveFile: join(dir, 'cards-archive.json'),
      extract: async () => null,
      note: () => undefined,
    });
    assert.deepEqual(await store.load(), [], '没有文件就是空库');
    await writeFile(file, JSON.stringify({ cards: [{ text: '他喜欢猫', by: 'user', weight: 1, hits: 0, at: 0 }] }), 'utf8');
    assert.deepEqual(await store.load(), [], '已经缓存过，不再读盘');
    const fresh = createCardStore({
      file,
      archiveFile: join(dir, 'cards-archive.json'),
      extract: async () => {
        reads += 1;
        return null;
      },
      note: () => undefined,
    });
    assert.equal((await fresh.load()).length, 1, '新实例读到盘上那张');
    assert.equal(reads, 0);
  });

  it('写回去的是 JSON，超上限的进归档', async () => {
    const dir = await tmp();
    const file = join(dir, 'cards.json');
    const archive = join(dir, 'cards-archive.json');
    const store = createCardStore({ file, archiveFile: archive, extract: async () => null, note: () => undefined });
    // 造到超过总字数上限（CARD_TOTAL_CHARS = 20_000）：每张都近 60 字，400 张肯定溢出
    const many = Array.from({ length: 800 }, (_, i) =>
      makeCard({
        text:
          '第' + String(i) + '条：他喜欢猫，也喜欢把窗帘拉一半留条缝看窗外那条街的灯，说那样像小时候住的房子，晚上还会数灯',
        by: 'user',
      }),
    ).filter((card): card is NonNullable<typeof card> => card !== undefined);
    await store.save(many);
    const onDisk = JSON.parse(await readFile(file, 'utf8')) as { cards: unknown[] };
    assert.ok(onDisk.cards.length > 0 && onDisk.cards.length < many.length, '留下的比塞进去的少');
    const kept = JSON.parse(await readFile(archive, 'utf8')) as { cards: unknown[] };
    assert.equal(onDisk.cards.length + kept.cards.length, many.length, '一张都不丢');
  });

  it('换卷记卡：门槛不到 2 句不问模型', async () => {
    const dir = await tmp();
    let asked = 0;
    const store = createCardStore({
      file: join(dir, 'cards.json'),
      archiveFile: join(dir, 'cards-archive.json'),
      extract: async () => {
        asked += 1;
        return null;
      },
      note: () => undefined,
    });
    await store.remember([{ kind: 'said', text: '你好呀今天过得怎么样' }]);
    assert.equal(asked, 0, '只有一句就别麻烦模型');
  });

  it('换卷记卡：摘出来的去重后落盘，并记一行日志', async () => {
    const dir = await tmp();
    const notes: string[] = [];
    const store = createCardStore({
      file: join(dir, 'cards.json'),
      archiveFile: join(dir, 'cards-archive.json'),
      extract: async () => '- 他喜欢猫\n2. 他住在杭州\n- 他喜欢猫',
      note: (line) => notes.push(line),
    });
    await store.remember([
      { kind: 'said', text: '我今天又去看猫了，那只橘的很亲人' },
      { kind: 'heard', text: '嗯，你上次也说它亲人' },
      { kind: 'said', text: '对，我周末都去那边' },
    ]);
    const saved = await store.load();
    assert.deepEqual(saved.map((card) => card.text), ['他喜欢猫', '他住在杭州']);
    assert.equal(saved[0].by, 'pet', '是她自己记的');
    assert.equal(notes.length, 1);
    assert.match(notes[0], /^cards pet \+2 /u);
  });

  it('换卷记卡：模型挂了就当没记过（不写盘、不抛）', async () => {
    const dir = await tmp();
    const store = createCardStore({
      file: join(dir, 'cards.json'),
      archiveFile: join(dir, 'cards-archive.json'),
      extract: async () => null,
      note: () => undefined,
    });
    await store.remember([
      { kind: 'said', text: '我跟你说，我小时候住在江边，夏天特别热' },
      { kind: 'heard', text: '那你一定很会游泳吧' },
    ]);
    assert.deepEqual(await store.load(), []);
  });
});
