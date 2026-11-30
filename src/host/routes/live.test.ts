/**
 * 现场两条（routes/live.ts）的行为测试：歌词原样转发（整句替换 / 空串隐藏）、听的口型三态与两个副作用。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleLiveRoutes, type LiveRouteDeps } from './live';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;
const asJson = (res: RouteResult | undefined): Json => {
  assert.ok(res !== undefined && res.kind === 'json', '应该是 json 应答');
  return res as Json;
};

function makeDeps(over: Partial<LiveRouteDeps> = {}) {
  const calls: string[] = [];
  const lyricArgs: { input: Record<string, unknown>; params: string }[] = [];
  let phase = 'idle';
  const deps: LiveRouteDeps = {
    lyric: (input, params) => {
      calls.push('lyric');
      lyricArgs.push({ input: input as unknown as Record<string, unknown>, params: params.toString() });
      return { sheet: 'ok', text: input.text };
    },
    setEarPhase: (p) => {
      phase = p;
      calls.push('phase:' + p);
    },
    earPhaseNow: () => phase,
    noteCommand: (source, text) => calls.push('note:' + source + ':' + text),
    pushHint: (kind, text, level, ms) => calls.push('hint:' + kind + ':' + text + ':' + level + ':' + ms),
    ...over,
  };
  return { deps, calls, lyricArgs };
}

const U = (rest: string, q = '') => new URL('http://x/dsh-pet-7340/' + rest + q);

describe('歌词气泡', () => {
  it('只认 POST', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handleLiveRoutes('lyric', 'GET', U('lyric'), undefined, deps)).status, 405);
  });

  it('坏 JSON → 400，不调 core.lyric', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handleLiveRoutes('lyric', 'POST', U('lyric'), '{oops', deps));
    assert.equal(res.status, 400);
    assert.deepEqual(calls, []);
  });

  it('原样转发：pet / text / instrumental / surface 与整个查询串都递下去，core 的结论就是应答体', async () => {
    const { deps, lyricArgs } = makeDeps();
    const res = asJson(await handleLiveRoutes('lyric', 'POST', U('lyric', '?pet=main&surface=desktop&extra=1'), JSON.stringify({ text: '第一句', instrumental: true }), deps));
    assert.deepEqual(res.obj, { sheet: 'ok', text: '第一句' });
    assert.deepEqual(lyricArgs[0].input, { petId: 'main', text: '第一句', instrumental: true, surface: 'desktop' });
    assert.equal(lyricArgs[0].params, 'pet=main&surface=desktop&extra=1');
  });

  it('空串是「立即隐藏」而不是缺省：照样整句替换下去', async () => {
    const { deps, lyricArgs } = makeDeps();
    await handleLiveRoutes('lyric', 'POST', U('lyric', '?pet=main'), JSON.stringify({ text: '' }), deps);
    assert.equal(lyricArgs[0].input.text, '');
  });
});

describe('听的口型', () => {
  it('只认 POST / 坏 JSON 400', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handleLiveRoutes('ear', 'GET', U('ear'), undefined, deps)).status, 405);
    assert.equal(asJson(await handleLiveRoutes('ear', 'POST', U('ear'), 'nope', deps)).status, 400);
  });

  it('三态映射：listen / think 认识，其余一律当 idle', async () => {
    const { deps, calls } = makeDeps();
    const a = asJson(await handleLiveRoutes('ear', 'POST', U('ear'), JSON.stringify({ phase: 'listen' }), deps));
    assert.deepEqual(a.obj, { ok: true, phase: 'listen' });
    const b = asJson(await handleLiveRoutes('ear', 'POST', U('ear'), JSON.stringify({ phase: 'think' }), deps));
    assert.deepEqual(b.obj, { ok: true, phase: 'think' });
    const c = asJson(await handleLiveRoutes('ear', 'POST', U('ear'), JSON.stringify({ phase: '脑补' }), deps));
    assert.deepEqual(c.obj, { ok: true, phase: 'idle' });
    assert.deepEqual(calls, ['phase:listen', 'note:hotkey:听一句', 'phase:think', 'phase:idle']);
  });

  it('只有 listen 记 4 级手动入口（屏幕想要让路）', async () => {
    const { deps, calls } = makeDeps();
    await handleLiveRoutes('ear', 'POST', U('ear'), JSON.stringify({ phase: 'think' }), deps);
    assert.deepEqual(calls, ['phase:think']);
  });

  it('给了 note 才冒提示：去空白、最多 60 字、2 秒的 event 档', async () => {
    const { deps, calls } = makeDeps();
    await handleLiveRoutes('ear', 'POST', U('ear'), JSON.stringify({ phase: 'idle', note: '  ' }), deps);
    assert.deepEqual(calls, ['phase:idle']);
    await handleLiveRoutes('ear', 'POST', U('ear'), JSON.stringify({ phase: 'idle', note: ' 没听清 ' + 'x'.repeat(80) }), deps);
    const hint = calls[calls.length - 1];
    const m = /^hint:status:(.*):event:2000$/.exec(hint);
    assert.ok(m !== null, hint);
    assert.match(m![1], /^没听清 x+$/);
    assert.equal(m![1].length, 60);
  });

  it('两条以外 → undefined', async () => {
    const { deps } = makeDeps();
    assert.equal(await handleLiveRoutes('chat', 'POST', U('chat'), '{}', deps), undefined);
  });
});
