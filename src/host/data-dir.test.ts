/**
 * 用户数据目录（data-dir.ts）：0.4.0 改名 body-of-fish，老目录 dsh-pet 首次启动整体迁过来。
 * 这里最要紧的一条：**迁移失败宁可继续用老目录，也不能让用户丢数据**。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DATA_DIR_NAME, dataDirIn, runtimeDirIn } from './data-dir';

const sandbox = (): string => mkdtempSync(join(tmpdir(), 'dsh-pet-datadir-'));

describe('数据目录：认名字', () => {
  it('目录名是 body-of-fish；运行时目录与数据根同一处', () => {
    assert.equal(DATA_DIR_NAME, 'body-of-fish');
    const home = sandbox();
    try {
      assert.equal(runtimeDirIn(home), dataDirIn(home));
      assert.ok(dataDirIn(home).endsWith('body-of-fish'));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('什么都没有：只回新路径，不擅自建目录（建目录是调用方的事）', () => {
    const home = sandbox();
    try {
      const dir = dataDirIn(home);
      assert.equal(dir, join(home, 'body-of-fish'));
      assert.equal(existsSync(dir), false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('数据目录：老目录迁移', () => {
  it('只有老目录：整体搬到新名字，里面的东西都在', () => {
    const home = sandbox();
    try {
      const legacy = join(home, 'dsh-pet');
      mkdirSync(join(legacy, 'memes'), { recursive: true });
      writeFileSync(join(legacy, 'config.json'), '{}');
      writeFileSync(join(legacy, 'memes', 'a.png'), 'x');
      const dir = dataDirIn(home);
      assert.equal(dir, join(home, 'body-of-fish'));
      assert.equal(existsSync(join(dir, 'config.json')), true);
      assert.equal(existsSync(join(dir, 'memes', 'a.png')), true);
      assert.equal(existsSync(legacy), false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('新目录已经在了：直接用新的，老目录原样留着（说明早就迁过）', () => {
    const home = sandbox();
    try {
      mkdirSync(join(home, 'body-of-fish'), { recursive: true });
      mkdirSync(join(home, 'dsh-pet'), { recursive: true });
      writeFileSync(join(home, 'dsh-pet', 'keep.json'), '{}');
      assert.equal(dataDirIn(home), join(home, 'body-of-fish'));
      assert.equal(existsSync(join(home, 'dsh-pet', 'keep.json')), true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('调用两次结果一样（幂等，不会第二次又搬一遍）', () => {
    const home = sandbox();
    try {
      mkdirSync(join(home, 'dsh-pet'), { recursive: true });
      const first = dataDirIn(home);
      const second = dataDirIn(home);
      assert.equal(first, second);
      assert.equal(first, join(home, 'body-of-fish'));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
