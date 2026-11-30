import assert from 'node:assert/strict';
import test from 'node:test';

import { setLyricEnabled, setWhisperInterval, writeHotkeysFile, type TweakDeps } from './tweaks';

/** 一台假宿主：把写盘内容记下来，其余口子给最小可用的值 */
function fakeDeps(raw: Record<string, unknown>) {
  const writes: { file: string; text: string }[] = [];
  let invalidated = 0;
  const deps: TweakDeps = {
    readUser: () => raw,
    userFile: () => 'C:/tmp/main-config.jsonc',
    writeText: (file, text) => {
      writes.push({ file, text });
    },
    invalidate: () => {
      invalidated += 1;
    },
    whisperPoolFile: () => 'C:/tmp/whisper.json',
    exists: () => true,
    mkdir: () => undefined,
    userRoot: () => 'C:/tmp',
    launch: () => undefined,
    tray: () => undefined,
    readMerged: () => ({ main: raw }),
    debug: () => undefined,
  };
  return { deps, writes, invalidated: () => invalidated };
}

test('碎碎念间隔写进 eventsRefreshSec.whisper，别的键一个不动', () => {
  const { deps, writes, invalidated } = fakeDeps({ pets: [{ id: 'main' }], eventsRefreshSec: { events: 30 } });
  setWhisperInterval(deps, 45);
  assert.equal(writes.length, 1);
  const saved = JSON.parse(writes[0].text) as Record<string, any>;
  assert.equal(saved.eventsRefreshSec.whisper, 45);
  assert.equal(saved.eventsRefreshSec.events, 30, '同段其它字段不该被抹掉');
  assert.equal(invalidated(), 1, '写完必须作废读盘缓存');
});

test('歌词开关只动 lyric.enabled，原 section 其它字段留着', () => {
  const { deps, writes } = fakeDeps({ lyric: { enabled: true, font: 'big' } });
  setLyricEnabled(deps, false);
  const saved = JSON.parse(writes[0].text) as Record<string, any>;
  assert.equal(saved.lyric.enabled, false);
  assert.equal(saved.lyric.font, 'big');
});

test('hotkeys.json 只写填了的键（空串让 ear 用默认键）', () => {
  const { deps, writes } = fakeDeps({
    pets: [{ id: 'main' }],
    hotkeys: { earHotkey: 'Alt+T', peekHotkey: '  ', sayHotkey: 'Alt+S' },
  });
  writeHotkeysFile(deps);
  assert.equal(writes.length, 1);
  assert.match(writes[0].file, /hotkeys\.json$/);
  const saved = JSON.parse(writes[0].text) as Record<string, string>;
  assert.deepEqual(saved, { earHotkey: 'Alt+T', sayHotkey: 'Alt+S' });
});
