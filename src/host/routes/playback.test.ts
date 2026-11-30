/**
 * 播放回执两条（routes/playback.ts）的行为测试：上报是幂等的、查询的挂起/立刻返回/超时/断开四种收尾，
 * 以及「记录在 get 之后被清理」的极端竞态不许挂死。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handlePlaybackRoutes, type PlaybackRouteDeps } from './playback';
import type { RouteResult } from './types';
import type { PlaybackRecord, PlaybackStatus, WaitParse } from '../playback';

type Json = Extract<RouteResult, { kind: 'json' }>;
const asJson = (res: RouteResult | undefined): Json => {
  assert.ok(res !== undefined && res.kind === 'json', '应该是 json 应答');
  return res as Json;
};

const REC = { playbackId: 'p1', status: 'accepted' } as unknown as PlaybackRecord;

function makeDeps(over: Partial<PlaybackRouteDeps> = {}) {
  const calls: string[] = [];
  const waited: WaitArgsLog[] = [];
  const deps: PlaybackRouteDeps = {
    parsePath: (rest) => {
      const m = /^playback\/([^/]+)(\/report)?$/.exec(rest);
      if (!m) return undefined;
      return { playbackId: m[1], isReport: m[2] !== undefined };
    },
    parseWait: (wait): WaitParse => {
      if (wait === null) return { kind: 'none' };
      if (wait === 'oops') return { kind: 'error', error: 'wait must be done,playing' };
      return { kind: 'ok', wait: wait.split(',') as PlaybackStatus[], timeoutMs: 50 };
    },
    report: (id, status, reason) => {
      calls.push('report:' + id + ':' + String(status) + ':' + String(reason));
      return 'ok';
    },
    get: (id) => (id === 'p1' ? REC : undefined),
    wait: (args) => {
      waited.push(args as unknown as WaitArgsLog);
      return () => calls.push('cancel');
    },
    ...over,
  };
  return { deps, calls, waited };
}
type WaitArgsLog = { playbackId: string; wait: PlaybackStatus[]; timeoutMs: number; onWake: (r: PlaybackRecord, matched: boolean) => void };

const U = (rest: string, q = '') => new URL('http://x/dsh-pet-7340/' + rest + q);
const run = (rest: string, method: string, q = '', body?: string, signal?: AbortSignal, deps = makeDeps().deps) =>
  handlePlaybackRoutes(rest, method, U(rest, q), body, signal, deps);

describe('播放回执：上报', () => {
  it('ok / ignored 都回 200（上报是幂等的），status 与 reason 原样交给 report', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handlePlaybackRoutes('playback/p1/report', 'POST', U('playback/p1/report'), JSON.stringify({ status: 'done', reason: 'natural' }), undefined, deps));
    assert.deepEqual(res.obj, { ok: true });
    assert.deepEqual(calls, ['report:p1:done:natural']);

    const ignored = makeDeps({ report: () => 'ignored' });
    assert.equal(asJson(await handlePlaybackRoutes('playback/p1/report', 'POST', U('playback/p1/report'), '{}', undefined, ignored.deps)).status, 200);
  });

  it('上报体不是对象 → 当空对象（不炸）', async () => {
    const { deps, calls } = makeDeps();
    await handlePlaybackRoutes('playback/p1/report', 'POST', U('playback/p1/report'), 'null', undefined, deps);
    assert.deepEqual(calls, ['report:p1:undefined:undefined']);
  });

  it('认不出的记录 404、非法状态 400、坏 JSON 400、GET 405', async () => {
    const unknown = makeDeps({ report: () => 'unknown' });
    assert.equal(asJson(await handlePlaybackRoutes('playback/p1/report', 'POST', U('playback/p1/report'), '{}', undefined, unknown.deps)).status, 404);
    const invalid = makeDeps({ report: () => 'invalid' });
    assert.equal(asJson(await handlePlaybackRoutes('playback/p1/report', 'POST', U('playback/p1/report'), '{}', undefined, invalid.deps)).status, 400);
    const { deps } = makeDeps();
    assert.equal(asJson(await handlePlaybackRoutes('playback/p1/report', 'POST', U('playback/p1/report'), '{oops', undefined, deps)).status, 400);
    assert.equal(asJson(await handlePlaybackRoutes('playback/p1/report', 'GET', U('playback/p1/report'), undefined, undefined, deps)).status, 405);
  });
});

describe('播放回执：查询', () => {
  it('认不出前缀 → undefined（交给后面的路由）', async () => {
    const { deps } = makeDeps();
    assert.equal(await handlePlaybackRoutes('chat', 'GET', U('chat'), undefined, undefined, deps), undefined);
  });

  it('记录不存在 → 404；非 GET → 405', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handlePlaybackRoutes('playback/ghost', 'GET', U('playback/ghost'), undefined, undefined, deps)).status, 404);
    assert.equal(asJson(await handlePlaybackRoutes('playback/p1', 'POST', U('playback/p1'), undefined, undefined, deps)).status, 405);
  });

  it('wait 参数不合法 → 400 且带原因；两者都不传 → 立刻回 matched:false', async () => {
    const { deps, waited } = makeDeps();
    const bad = asJson(await handlePlaybackRoutes('playback/p1', 'GET', U('playback/p1', '?wait=oops'), undefined, undefined, deps));
    assert.equal(bad.status, 400);
    assert.deepEqual(bad.obj, { error: 'wait must be done,playing' });

    const now = asJson(await handlePlaybackRoutes('playback/p1', 'GET', U('playback/p1'), undefined, undefined, deps));
    assert.equal((now.obj as { matched: boolean }).matched, false);
    assert.equal((now.obj as { playbackId: string }).playbackId, 'p1');
    assert.deepEqual(waited, []);
  });

  it('当前状态已在等的集合里 → 立刻 matched:true，不白等', async () => {
    const { deps, waited } = makeDeps({ get: () => ({ playbackId: 'p1', status: 'playing' } as unknown as PlaybackRecord) });
    const res = asJson(await handlePlaybackRoutes('playback/p1', 'GET', U('playback/p1', '?wait=playing,done'), undefined, undefined, deps));
    assert.equal((res.obj as { matched: boolean }).matched, true);
    assert.deepEqual(waited, []);
  });

  it('状态不匹配才挂起：唤醒时回当时的记录 + matched', async () => {
    const { deps, waited } = makeDeps();
    const p = handlePlaybackRoutes('playback/p1', 'GET', U('playback/p1', '?wait=done&timeout=1234'), undefined, undefined, deps);
    // 等微任务让 wait 被调用
    await Promise.resolve();
    assert.equal(waited.length, 1);
    assert.deepEqual(waited[0].wait, ['done']);
    assert.equal(waited[0].timeoutMs, 50);
    waited[0].onWake({ playbackId: 'p1', status: 'done' } as unknown as PlaybackRecord, true);
    const res = asJson(await p);
    assert.equal((res.obj as { matched: boolean }).matched, true);
  });

  it('超时（onWake matched:false）回 200 且不影响后续', async () => {
    const { deps, waited } = makeDeps();
    const p = handlePlaybackRoutes('playback/p1', 'GET', U('playback/p1', '?wait=done'), undefined, undefined, deps);
    await Promise.resolve();
    waited[0].onWake({ playbackId: 'p1', status: 'accepted' } as unknown as PlaybackRecord, false);
    const res = asJson(await p);
    assert.equal(res.status, 200);
    assert.equal((res.obj as { matched: boolean }).matched, false);
  });

  it('get 之后记录被清理（wait 回 undefined）→ 立刻 404，不挂死', async () => {
    const { deps } = makeDeps({ wait: () => undefined });
    const res = asJson(await handlePlaybackRoutes('playback/p1', 'GET', U('playback/p1', '?wait=done'), undefined, undefined, deps));
    assert.equal(res.status, 404);
  });

  it('调用方已经断开 → 立刻 {kind:none} 且撤销等待', async () => {
    const { deps, calls } = makeDeps();
    const ac = new AbortController();
    ac.abort();
    const res = await handlePlaybackRoutes('playback/p1', 'GET', U('playback/p1', '?wait=done'), undefined, ac.signal, deps);
    assert.deepEqual(res, { kind: 'none' });
    assert.deepEqual(calls, ['cancel']);
  });

  it('等着的过程中断开 → 撤销等待并以 {kind:none} 收尾', async () => {
    const { deps, calls } = makeDeps();
    const ac = new AbortController();
    const p = handlePlaybackRoutes('playback/p1', 'GET', U('playback/p1', '?wait=done'), undefined, ac.signal, deps);
    await Promise.resolve();
    ac.abort();
    assert.deepEqual(await p, { kind: 'none' });
    assert.deepEqual(calls, ['cancel']);
  });
});
