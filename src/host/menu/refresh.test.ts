import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createMenuRefresh,
  menuStateOf,
  whisperIntervalSec,
  MENU_SIGNATURE_SEP,
  WHISPER_INTERVAL_FALLBACK_SEC,
  type MenuRefreshDeps,
} from './refresh';
import { PET_MENU_OWNER } from '../pet-menu';

interface Log { registered: string[][]; snapshots: number; warned: string[] }

/** 造一份「什么都没开」的菜单事实：测试只改自己关心的那几项 */
function makeDeps(over: Partial<MenuRefreshDeps> = {}): { deps: MenuRefreshDeps; log: Log } {
  const log: Log = { registered: [], snapshots: 0, warned: [] };
  let volume = 60;
  const deps: MenuRefreshDeps = {
    companionRunning: () => false,
    companionIntervalMs: () => 0,
    lyricRunning: () => false,
    earResident: () => false,
    searchEnabled: () => true,
    searchKind: () => 'free',
    vision: () => 'off',
    voice: () => 'off',
    voicePick: () => 'model',
    speakEnabled: () => true,
    voiceVolume: () => volume,
    lookHold: () => true,
    companionTicks: () => 0,
    watch: () => ({ running: false, pace: 'normal', speak: false, mode: 'auto' }),
    lookCount: () => 0,
    whisperEnabled: () => false,
    whisperIntervalSecRaw: () => 60,
    bridge: () => ({
      available: false,
      enabled: false,
      wanted: false,
      title: '没连上',
      selectedTitle: '',
    }),
    register: (labels) => {
      log.registered.push([...labels]);
      return { ok: true };
    },
    writeSnapshot: () => {
      log.snapshots += 1;
    },
    warn: (line) => {
      log.warned.push(line);
    },
    ...over,
  };
  return {
    deps,
    log: {
      get registered() { return log.registered; },
      get snapshots() { return log.snapshots; },
      get warned() { return log.warned; },
      setVolume(next: number) { volume = next; },
    } as Log & { setVolume(next: number): void },
  };
}

test('第一次 refresh：注册一次并写快照', () => {
  const { deps, log } = makeDeps();
  createMenuRefresh(deps).refresh();
  assert.equal(log.registered.length, 1);
  assert.equal(log.snapshots, 1);
  assert.ok(log.registered[0].length > 0);
});

test('标签没变：第二次 refresh 什么都不做（不打扰前端）', () => {
  const { deps, log } = makeDeps();
  const menu = createMenuRefresh(deps);
  menu.refresh();
  menu.refresh();
  menu.refresh();
  assert.equal(log.registered.length, 1);
  assert.equal(log.snapshots, 1);
});

test('运行态变了（音量）：重新注册并再写一次快照', () => {
  const { deps, log } = makeDeps();
  const menu = createMenuRefresh(deps);
  menu.refresh();
  (log as unknown as { setVolume(n: number): void }).setVolume(20);
  menu.refresh();
  assert.equal(log.registered.length, 2);
  assert.equal(log.snapshots, 2);
  assert.notDeepEqual(log.registered[0], log.registered[1]);
});

test('注册失败：只 warn 一句、不写快照，同一状态再刷新仍早退', () => {
  let fail = true;
  const { deps, log } = makeDeps({
    register: (labels) => {
      log.registered.push([...labels]);
      return fail ? { ok: false, message: '项太多' } : { ok: true };
    },
  });
  const menu = createMenuRefresh(deps);
  menu.refresh();
  assert.equal(log.snapshots, 0);
  assert.equal(log.warned.length, 1);
  assert.match(log.warned[0], new RegExp(PET_MENU_OWNER));
  assert.match(log.warned[0], /项太多/);
  // 原语义：签名已经记下，标签不变就不再撞同一堵墙（不然每个轮询滴答都刷一条）
  menu.refresh();
  assert.equal(log.warned.length, 1);
  // 标签变了再试一次，这次成功就能写进 S
  fail = false;
  (log as unknown as { setVolume(n: number): void }).setVolume(10);
  menu.refresh();
  assert.equal(log.snapshots, 1);
});

test('forget：标签没变也要重新注册（owner 被清掉后的自救）', () => {
  const { deps, log } = makeDeps();
  const menu = createMenuRefresh(deps);
  menu.refresh();
  menu.forget();
  menu.refresh();
  assert.equal(log.registered.length, 2);
  assert.equal(log.snapshots, 2);
});

test('碎碎念间隔：合法值照读，非法/缺失回落 60', () => {
  assert.equal(whisperIntervalSec(300), 300);
  assert.equal(whisperIntervalSec('300'), 300);
  assert.equal(whisperIntervalSec(0), WHISPER_INTERVAL_FALLBACK_SEC);
  assert.equal(whisperIntervalSec(-5), WHISPER_INTERVAL_FALLBACK_SEC);
  assert.equal(whisperIntervalSec('abc'), WHISPER_INTERVAL_FALLBACK_SEC);
  assert.equal(whisperIntervalSec(undefined), WHISPER_INTERVAL_FALLBACK_SEC);
  assert.equal(whisperIntervalSec(null), WHISPER_INTERVAL_FALLBACK_SEC);
  assert.equal(WHISPER_INTERVAL_FALLBACK_SEC, 60);
});

test('桥：连得上用文件里的开关，连不上按最后一次想要的状态显示', () => {
  const online = makeDeps({
    bridge: () => ({ available: true, enabled: true, wanted: false, title: '会话甲', selectedTitle: '甲' }),
  });
  assert.equal(menuStateOf(online.deps).dshBridge?.enabled, true);
  assert.equal(menuStateOf(online.deps).dshBridge?.title, '会话甲');

  const offline = makeDeps({
    bridge: () => ({ available: false, enabled: false, wanted: true, title: '没连上', selectedTitle: '' }),
  });
  const state = menuStateOf(offline.deps);
  assert.equal(state.dshBridge?.enabled, true); // 别假装「关」
  assert.equal(state.dshBridge?.available, false);
  assert.equal(state.dshBridge?.title, '没连上');
});

test('状态映射：每一项都从 getter 现读，不在构造时缓存', () => {
  let running = false;
  let ticks = 0;
  const { deps } = makeDeps({
    companionRunning: () => running,
    companionIntervalMs: () => 60_000,
    companionTicks: () => ticks,
    watch: () => ({ running: true, pace: 'dense', speak: true, mode: 'auto' }),
  });
  const first = menuStateOf(deps);
  assert.equal(first.companionRunning, false);
  running = true;
  ticks = 3;
  const second = menuStateOf(deps);
  assert.equal(second.companionRunning, true);
  assert.equal(second.companionTicks, 3);
  assert.equal(second.companionIntervalMs, 60_000);
  assert.equal(second.watch?.running, true);
  assert.equal(second.watch?.speak, true);
});

test('签名分隔符是 NUL：标签里带逗号也不会拼出同一个签名', () => {
  assert.equal(MENU_SIGNATURE_SEP, '\u0000');
  const a = ['a,b', 'c'].join(MENU_SIGNATURE_SEP);
  const b = ['a', 'b,c'].join(MENU_SIGNATURE_SEP);
  assert.notEqual(a, b);
});
