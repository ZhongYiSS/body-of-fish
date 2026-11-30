/**
 * 对外门面（routes/v1.ts）的行为测试：信封形状、body 里的 pet/surface 搬进查询串、
 * `do` 的 kind 白名单、`media/*` → `thumb/*`、认不出就交回（undefined）。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleV1Rest, type V1RouteDeps } from './v1';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;
const asJson = (res: RouteResult | undefined): Json => {
  assert.ok(res !== undefined && res.kind === 'json', '应该是 json 应答');
  return res as Json;
};
const PREFIX = '/dsh-pet-7340';

function makeDeps(over: Partial<V1RouteDeps> = {}) {
  const seen: { path: string; method: string; body?: string }[] = [];
  const deps: V1RouteDeps = {
    describe: () => ({ sources: ['ear'], sinks: ['mouth'] }),
    forward: async (path, method, body) => {
      seen.push({ path, method, body });
      return { kind: 'json', status: 200, obj: { ok: true, echoed: path } };
    },
    ...over,
  };
  return { deps, seen };
}

const call = (rest: string, method = 'GET', body?: string, deps = makeDeps().deps) => handleV1Rest(rest, method, body, deps, PREFIX);

describe('/v1 门面：信封与转发', () => {
  it('describe：直接把接线表塞进 data，只认 GET', async () => {
    const { deps, seen } = makeDeps();
    assert.deepEqual(asJson(await call('describe', 'GET', undefined, deps)).obj, { ok: true, data: { sources: ['ear'], sinks: ['mouth'] } });
    assert.equal(asJson(await call('describe', 'POST', '{}', deps)).status, 405);
    assert.deepEqual(seen, []);
  });

  it('内部结果一律套信封：成功进 data、失败（>=400）进 error，状态码与头原样保留', async () => {
    const okDeps = makeDeps({ forward: async () => ({ kind: 'json', status: 200, obj: { say: '嗯' }, headers: { 'cache-control': 'no-cache' } }) });
    const ok = asJson(await call('state', 'GET', undefined, okDeps.deps));
    assert.deepEqual(ok.obj, { ok: true, data: { say: '嗯' } });
    assert.deepEqual(ok.headers, { 'cache-control': 'no-cache' });

    const badDeps = makeDeps({ forward: async () => ({ kind: 'json', status: 404, obj: { reason: 'unknown-pet' } }) });
    const bad = asJson(await call('state', 'GET', undefined, badDeps.deps));
    assert.equal(bad.status, 404);
    assert.deepEqual(bad.obj, { ok: false, error: { reason: 'unknown-pet' } });
  });

  it('非 json 结果（文件 / 取消）不套信封，原样交回', async () => {
    const file = makeDeps({ forward: async () => ({ kind: 'file', file: 'C:/x.png', contentType: 'image/png' }) });
    assert.equal((await call('state', 'GET', undefined, file.deps))?.kind, 'file');
    const none = makeDeps({ forward: async () => ({ kind: 'none' }) });
    assert.equal((await call('state', 'GET', undefined, none.deps))?.kind, 'none');
  });

  it('转发路径带上前缀，方法照原样传下去', async () => {
    const { deps, seen } = makeDeps();
    await call('state', 'GET', undefined, deps);
    await call('config', 'POST', '{}', deps);
    await call('say', 'POST', JSON.stringify({ pet: 'main', text: '在吗' }), deps);
    assert.deepEqual(seen, [
      { path: '/dsh-pet-7340/state', method: 'GET', body: undefined },
      { path: '/dsh-pet-7340/config', method: 'POST', body: '{}' },
      { path: '/dsh-pet-7340/say?pet=main', method: 'POST', body: JSON.stringify({ pet: 'main', text: '在吗' }) },
    ]);
  });

  it('body 里的 pet 只对 PET_QUERY 那几条搬进查询串（state 不吃 body 里的 pet）', async () => {
    const a = makeDeps();
    await call('state', 'GET', JSON.stringify({ pet: 'main' }), a.deps);
    assert.equal(a.seen[0].path, '/dsh-pet-7340/state');
    const b = makeDeps();
    await call('do', 'POST', JSON.stringify({ kind: 'anim', pet: 'main' }), b.deps);
    assert.match(b.seen[0].path, /\/anim\?pet=main$/);
  });

  it('show：落到内部 /broadcast，surface 缺省 any、给了就用给的', async () => {
    const a = makeDeps();
    await call('show', 'POST', JSON.stringify({ pet: 'main', text: '在' }), a.deps);
    assert.equal(a.seen[0].path, '/dsh-pet-7340/broadcast?pet=main&surface=any');

    const b = makeDeps();
    await call('show', 'POST', JSON.stringify({ pet: 'main', surface: ' desktop ' }), b.deps);
    assert.equal(b.seen[0].path, '/dsh-pet-7340/broadcast?pet=main&surface=desktop');
  });

  it('surface 只对 broadcast / lyric 补，其它条目不乱加', async () => {
    const { deps, seen } = makeDeps();
    await call('do', 'POST', JSON.stringify({ kind: 'lyric', pet: 'main', text: '唱' }), deps);
    await call('say', 'POST', JSON.stringify({ pet: 'main', text: '说' }), deps);
    assert.match(seen[0].path, /surface=any/);
    assert.doesNotMatch(seen[1].path, /surface=/);
  });
});

describe('/v1/do', () => {
  it('kind 白名单内 → 转到同名内部路由，并把 pet 搬进查询串', async () => {
    for (const kind of ['anim', 'throw', 'lock', 'position', 'lyric']) {
      const { deps, seen } = makeDeps();
      await call('do', 'POST', JSON.stringify({ kind, pet: 'main' }), deps);
      // lyric 会额外补 surface=any（对外门面默认两头都写），其余四条例不补
      const suffix = kind === 'lyric' ? '?pet=main&surface=any' : '?pet=main';
      assert.equal(seen[0].path, '/dsh-pet-7340/' + kind + suffix);
    }
  });

  it('认不出的 kind / 坏 JSON / 不是 POST → 400 或 405，且不转发', async () => {
    const { deps, seen } = makeDeps();
    const bad = asJson(await call('do', 'POST', JSON.stringify({ kind: 'dance' }), deps));
    assert.equal(bad.status, 400);
    assert.match(String((bad.obj as { error: string }).error), /anim \/ throw \/ lock \/ position \/ lyric/);
    assert.equal(asJson(await call('do', 'POST', '{oops', deps)).status, 400);
    assert.equal(asJson(await call('do', 'GET', undefined, deps)).status, 405);
    assert.deepEqual(seen, []);
  });
});

describe('/v1 别名与交回', () => {
  it('media/x → thumb/x（只认 GET）', async () => {
    const { deps, seen } = makeDeps();
    await call('media/main-preview', 'GET', undefined, deps);
    assert.equal(seen[0].path, '/dsh-pet-7340/thumb/main-preview');
    assert.equal(asJson(await call('media/main-preview', 'POST', '{}', deps)).status, 405);
  });

  it('认不出的 /v1/* 与事件流都交回（undefined），让宿主按别名落回内部路由', async () => {
    const { deps, seen } = makeDeps();
    assert.equal(await call('events', 'GET', undefined, deps), undefined);
    assert.equal(await call('nonsense', 'GET', undefined, deps), undefined);
    assert.deepEqual(seen, []);
  });
});
