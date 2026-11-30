import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { MemeEntry } from '../memes';
import type { WhisperPoolItem } from '../whisper-pool';
import { publishWhisper, type WhisperDeps, type WhisperSaid } from './publish';

function harness(options: {
  pet?: { entry: string; conf: Record<string, unknown> } | undefined;
  pool?: WhisperPoolItem[];
  memes?: MemeEntry[];
  busy?: boolean;
} = {}): {
  deps: WhisperDeps;
  said: WhisperSaid[];
  notes: string[];
  epochs: () => number;
} {
  const said: WhisperSaid[] = [];
  const notes: string[] = [];
  let epoch = 0;
  const pet = 'pet' in options ? options.pet : { entry: 'main', conf: {} };
  const deps: WhisperDeps = {
    findPet: () => pet,
    pool: () => options.pool ?? [],
    memes: () => options.memes ?? [],
    speakBusy: () => options.busy === true,
    noteSpeak: (line) => notes.push(line),
    bumpEpoch: () => {
      epoch += 1;
    },
    writeSay: (_petId, data) => said.push(data),
  };
  return { deps, said, notes, epochs: () => epoch };
}

const meme = { name: '揉眼睛' } as unknown as MemeEntry;

describe('碎碎念出话', () => {
  it('这只宠物没了就明确失败，不写空气泡', () => {
    const box = harness({ pet: undefined, pool: [{ text: '在的哥哥' }] });
    const result = publishWhisper(box.deps, 'ghost');
    assert.equal(result.ok, false);
    assert.equal(result.ok === false ? result.reason : '', 'unknown-pet');
    assert.deepEqual(box.said, []);
  });

  it('池子空着就安静：不回落模型、不写、不推代', () => {
    const box = harness({ pool: [] });
    const result = publishWhisper(box.deps, 'main');
    assert.equal(result.ok === false ? result.reason : '', 'empty-pool');
    assert.deepEqual(box.said, []);
    assert.equal(box.epochs(), 0);
  });

  it('池里有一条啥都没有的条目：回 empty-pool，不写空格泡', () => {
    const box = harness({ pool: [{}, { text: '   ' }] });
    const result = publishWhisper(box.deps, 'main');
    assert.equal(result.ok === false ? result.reason : '', 'empty-pool');
    assert.deepEqual(box.said, []);
  });

  it('嘴正忙就让位：记一行 reject，不推代也不写', () => {
    const box = harness({ pool: [{ text: '在的哥哥' }], busy: true });
    const result = publishWhisper(box.deps, 'main');
    assert.equal(result.ok === false ? result.reason : '', 'mouth-busy');
    assert.deepEqual(box.notes, ['reject key=whisper priority=low reason=mouth-busy']);
    assert.deepEqual(box.said, []);
    assert.equal(box.epochs(), 0);
  });

  it('说一句：池里的字与配图都进 say，并推一代', () => {
    const box = harness({ pool: [{ text: '在的哥哥', meme: '揉眼睛' }], memes: [meme] });
    const result = publishWhisper(box.deps, 'main');
    assert.equal(result.ok, true);
    assert.equal(result.ok === true ? result.text : '', '在的哥哥');
    assert.equal(result.ok === true ? result.image : '', '揉眼睛');
    assert.deepEqual(box.said, [{ text: '在的哥哥', image: '揉眼睛' }]);
    assert.equal(box.epochs(), 1);
  });
});
