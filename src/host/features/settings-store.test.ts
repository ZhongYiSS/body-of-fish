import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFeatureSettingsStore } from './settings-store';

test('feature settings store: 分桶持久化、原子替换、坏文件当空', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-pet-feature-settings-'));
  try {
    const file = join(dir, 'nested', 'features.json');
    const store = createFeatureSettingsStore(file);
    assert.deepEqual(store.read('probe'), {});
    store.write('probe', { intervalSec: 45, on: true });
    assert.deepEqual(store.read('probe'), { intervalSec: 45, on: true });
    assert.deepEqual(store.read('other'), {});

    // 同一个文件重开还是那份值
    assert.deepEqual(createFeatureSettingsStore(file).read('probe'), { intervalSec: 45, on: true });

    writeFileSync(file, '{ 坏掉的', 'utf8');
    assert.deepEqual(store.read('probe'), {});
    store.write('probe', { intervalSec: 60 });
    assert.deepEqual(store.read('probe'), { intervalSec: 60 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
