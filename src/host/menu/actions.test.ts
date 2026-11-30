/**
 * 菜单动作分发（menu/actions.ts）的行为测试：只钉「点下去有没有真的动那一段配置 / 有没有
 * 把反馈塞进提示层」，不重复测各个宿主函数自己（那些在 menu/tweaks 等测试里）。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runMenuAction, type MenuActionDeps } from './actions';

function makeDeps(overrides: Partial<MenuActionDeps> = {}): {
  deps: MenuActionDeps;
  log: string[];
  writes: Array<Record<string, unknown>>;
} {
  const log: string[] = [];
  const writes: Array<Record<string, unknown>> = [];
  const base: MenuActionDeps = {
    noteCommand: (source, text) => log.push('note:' + source + ':' + text),
    lookOnce: async () => {
      log.push('look');
      return { ok: true };
    },
    bumpLook: () => log.push('bump'),
    refreshPetMenu: () => log.push('refresh'),
    lookHoldEnabled: () => true,
    updateUserConfig: (mutate) => {
      const raw: Record<string, unknown> = {};
      mutate(raw);
      writes.push(raw);
      log.push('write');
    },
    mainConf: () => ({ model: {} }),
    companion: () => null,
    companionIntervalMs: () => 0,
    configuredCompanionMs: () => 60_000,
    lyricAgent: () => null,
    watchRunning: () => false,
    watchPace: () => 'normal',
    watchSpeakEnabled: () => false,
    watchMode: () => 'auto',
    openCompanionIntervalWindow: () => ({ ok: true }),
    openWhisperIntervalWindow: () => ({ ok: true }),
    startCompanion: () => ({ ok: true }),
    stopCompanion: () => log.push('companion-stop'),
    startWatch: () => ({ ok: true }),
    stopWatch: () => log.push('watch-stop'),
    voiceSpeakOn: () => true,
    voiceVolume: () => 100,
    watchLogDir: () => 'D:/tmp/watch',
    searchEnabled: () => true,
    searchSource: () => ({ kind: 'free', apiKey: '' }),
    earResident: () => false,
    startLyric: () => ({ ok: true }),
    stopLyric: () => log.push('lyric-stop'),
    setLyricEnabled: () => log.push('lyric-enabled'),
    cycleVoicePick: () => ({ ok: true }),
    cycleBackend: () => ({ ok: true }),
    setVoicePick: () => ({ ok: true }),
    setBackend: () => ({ ok: true }),
    setWhisperEnabled: () => log.push('whisper'),
    setWhisperInterval: () => log.push('whisper-interval'),
    openWhisperPool: () => ({ ok: true }),
    speakOnce: async () => ({ ok: true }),
    refreshDshBridge: async () => ({ available: false, enabled: false }),
    setDshBridgeConfig: async () => false,
    fetchDshBridgeState: async () => ({ available: false, enabled: false, title: '', url: '', sessionId: '', sessions: [] }),
    setDshBridge: () => undefined,
    dshBridgeUrl: () => 'http://127.0.0.1:1',
    installBridgeToDsh: async () => ({ ok: true }),
    pushHint: (id, text, kind, ttlMs) => log.push('hint:' + id + ':' + kind + ':' + String(ttlMs) + ':' + text),
  };
  return { deps: { ...base, ...overrides }, log, writes };
}

describe('菜单动作分发', () => {
  test('认不出的标签：什么都不做（不记账、不刷新菜单）', async () => {
    const { deps, log } = makeDeps();
    await runMenuAction(deps, '这不是一个菜单项');
    assert.deepEqual(log, []);
  });

  test('联网查开关：只写 search.enabled，反馈进提示层而不是说话气泡', async () => {
    const { deps, log, writes } = makeDeps();
    await runMenuAction(deps, '状态：联网查 · 开');
    assert.equal(writes.length, 1, '只写一次配置');
    assert.deepEqual(writes[0].search, { enabled: false }, '按当前值取反，只动 enabled');
    assert.deepEqual(log.slice(0, 2), ['note:menu:状态：联网查 · 开', 'write']);
    const hint = log.find((line) => line.startsWith('hint:menu:event:3500:'));
    assert.ok(hint, '反馈是一条 3.5 秒的提示层事件');
    assert.ok(hint.includes('联网查资料关了'), '文案要说清楚改成了什么');
  });

  test('看一眼：跑一次并给菜单计数 +1，自己不说话', async () => {
    const { deps, log } = makeDeps();
    await runMenuAction(deps, '看一眼：现在看一眼');
    assert.ok(log.includes('look'), '真的看了一次');
    assert.ok(log.includes('bump'), '状态行的次数要 +1');
    assert.ok(!log.some((line) => line.startsWith('hint:')), '看一眼自己冒气泡，别再塞一条');
  });

  test('陪伴出声项：写的是全局 voice.speak（不许另存 watch.speak）', async () => {
    const { deps, writes } = makeDeps();
    await runMenuAction(deps, '陪伴：✓ 出声（点一下关）');
    assert.equal(writes.length, 1);
    assert.deepEqual(writes[0].voice, { speak: false });
    assert.equal(writes[0].watch, undefined);
  });

  test('接入开关：桥地址现取，装配时的空串不算（11-26「DSH 没响应」的根因）', async () => {
    const seen: string[] = [];
    const { deps, log } = makeDeps({
      refreshDshBridge: async () => ({ available: true, enabled: false }),
      dshBridgeUrl: () => 'http://127.0.0.1:63198/api/pet-bridge',
      setDshBridgeConfig: async (url) => {
        seen.push(url);
        return true;
      },
      fetchDshBridgeState: async () => ({
        available: true,
        enabled: true,
        title: '本鱼',
        url: '',
        sessionId: 's1',
        sessions: [],
      }),
    });
    await runMenuAction(deps, '状态：接入 · 关');
    assert.deepEqual(seen, ['http://127.0.0.1:63198/api/pet-bridge'], 'POST 用的是点击这一刻的地址');
    const hint = log.find((line) => line.startsWith('hint:menu:event:'));
    assert.ok(hint?.includes('接入 DSH：开（本鱼）'), '提示要说开了、接的是哪个会话');
  });

  test('接入开关：只有桥真不回才说「DSH 没响应」', async () => {
    const { deps, log } = makeDeps({
      refreshDshBridge: async () => ({ available: true, enabled: false }),
      dshBridgeUrl: () => 'http://127.0.0.1:63198/api/pet-bridge',
      setDshBridgeConfig: async () => false,
    });
    await runMenuAction(deps, '状态：接入 · 关');
    const hint = log.find((line) => line.startsWith('hint:menu:event:'));
    assert.ok(hint?.includes('DSH 没响应'), '失败才出这句');
  });
});
