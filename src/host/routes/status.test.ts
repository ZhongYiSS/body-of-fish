/**
 * 轮询与外部状态三条（routes/status.ts）的行为测试：长轮询收尾只认第一次、断开以 none 收尾、
 * /work-status 的校验与上限、/balance 只触发刷新不回数据。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleStatusRoutes, type StatusRouteDeps } from './status';
import { TASK_TEXT_MAX } from '../work-status';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;

function asJson(res: RouteResult | undefined): Json {
  assert.ok(res !== undefined && res.kind === 'json', '应该回 json');
  return res as Json;
}

interface Fake {
  wake: () => void;
  cancelled: number;
  calls: { since: number; timeoutMs: number }[];
}

function makeDeps(over: Partial<StatusRouteDeps> = {}, counter = 7): { deps: StatusRouteDeps; fake: Fake; sets: string[] } {
  const fake: Fake = { wake: () => {}, cancelled: 0, calls: [] };
  const sets: string[] = [];
  const deps: StatusRouteDeps = {
    stateRead: () => ({ counter }),
    stateWait: (args) => {
      fake.calls.push({ since: args.since, timeoutMs: args.timeoutMs });
      fake.wake = args.onWake;
      return () => {
        fake.cancelled += 1;
      };
    },
    clearWork: () => true,
    publishWork: () => sets.push('publish'),
    nextWorkSeq: () => 42,
    setWorkState: (state, seq) => sets.push('state:' + state + ':' + seq),
    setWorkTask: (task) => sets.push('task:' + String(task)),
    workState: () => 'working',
    workTask: () => null,
    refreshBalance: async (manual) => {
      sets.push('balance:' + String(manual));
    },
    ...over,
  };
  return { deps, fake, sets };
}

const at = (q = ''): URL => new URL('http://127.0.0.1:3080/dsh-pet-7340/state' + q);

describe('轮询与外部状态路由', () => {
  it('/state 不带参数：立刻回当前快照，并禁掉缓存', async () => {
    const { deps, fake } = makeDeps();
    const res = asJson(await handleStatusRoutes('state', 'GET', at(), undefined, deps));
    assert.equal(res.status, 200);
    assert.deepEqual(res.obj, { counter: 7 });
    assert.deepEqual(res.headers, { 'cache-control': 'no-cache, no-store' });
    assert.equal(fake.calls.length, 0, '不该挂起');
  });

  it('/state 已经有新东西：立刻回，不白等一整个 timeout', async () => {
    const { deps, fake } = makeDeps();
    const res = asJson(await handleStatusRoutes('state', 'GET', at('?since=3&timeout=5000'), undefined, deps));
    assert.deepEqual(res.obj, { counter: 7 });
    assert.equal(fake.calls.length, 0);
  });

  it('/state 版本一样才挂起，被叫醒后给新状态', async () => {
    const { deps, fake } = makeDeps();
    const pending = handleStatusRoutes('state', 'GET', at('?since=7&timeout=5000'), undefined, deps);
    assert.deepEqual(fake.calls, [{ since: 7, timeoutMs: 5000 }]);
    fake.wake();
    const res = asJson(await pending);
    assert.deepEqual(res.obj, { counter: 7 });
  });

  it('/state 调用方断开：取消等待者，以「无需应答」收尾', async () => {
    const { deps, fake } = makeDeps();
    const controller = new AbortController();
    const pending = handleStatusRoutes('state', 'GET', at('?since=7&timeout=5000'), undefined, deps, controller.signal);
    controller.abort();
    const res = await pending;
    assert.deepEqual(res, { kind: 'none' });
    assert.equal(fake.cancelled, 1);
  });

  it('/state 竞态：store 已经把这拍等完（cancel=undefined）也立刻给状态', async () => {
    const { deps } = makeDeps({ stateWait: () => undefined });
    const res = asJson(await handleStatusRoutes('state', 'GET', at('?since=7&timeout=0'), undefined, deps));
    assert.deepEqual(res.obj, { counter: 7 });
  });

  it('/state 参数不成对：400 并说清原因', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleStatusRoutes('state', 'GET', at('?since=7'), undefined, deps));
    assert.equal(res.status, 400);
    assert.equal((res.obj as { error: string }).error, 'since and timeout must be used together');
  });

  it('/state 只认 GET', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleStatusRoutes('state', 'POST', at(), '{}', deps));
    assert.equal(res.status, 405);
  });

  it('/work-status DELETE：清掉才广播，回 204', async () => {
    const { deps, sets } = makeDeps();
    const res = await handleStatusRoutes('work-status', 'DELETE', at(), undefined, deps);
    assert.deepEqual(res, { kind: 'text', status: 204, body: '' });
    assert.deepEqual(sets, ['publish']);
    const quiet = makeDeps({ clearWork: () => false });
    await handleStatusRoutes('work-status', 'DELETE', at(), undefined, quiet.deps);
    assert.deepEqual(quiet.sets, [], '本来就没有东西可清，不该广播');
  });

  it('/work-status POST：档位不认识就 400', async () => {
    const { deps, sets } = makeDeps();
    const res = asJson(await handleStatusRoutes('work-status', 'POST', at(), JSON.stringify({ state: '摸鱼' }), deps));
    assert.equal(res.status, 400);
    assert.deepEqual(sets, []);
  });

  it('/work-status POST：任务文案超长回 400 并带上限', async () => {
    const { deps } = makeDeps();
    const long = '字'.repeat(TASK_TEXT_MAX + 1);
    const res = asJson(await handleStatusRoutes('work-status', 'POST', at(), JSON.stringify({ state: 'working', task: long }), deps));
    assert.equal(res.status, 400);
    assert.match(String((res.obj as { error: string }).error), /task too long/);
  });

  it('/work-status POST：请求体超过 8 KB 直接 413', async () => {
    const { deps } = makeDeps();
    const huge = JSON.stringify({ state: 'working', task: 'x'.repeat(9000) });
    const res = asJson(await handleStatusRoutes('work-status', 'POST', at(), huge, deps));
    assert.equal(res.status, 413);
  });

  it('/work-status POST 成功：写档位 + 序号 + 任务，再广播，回执是当下真值', async () => {
    const { deps, sets } = makeDeps();
    const res = asJson(await handleStatusRoutes('work-status', 'POST', at(), JSON.stringify({ state: 'working', task: '  写代码  ' }), deps));
    assert.equal(res.status, 200);
    assert.deepEqual(sets, ['state:working:42', 'task:写代码', 'publish']);
    assert.deepEqual(res.obj, { state: 'working', task: null });
  });

  it('/balance 只触发刷新（manual），不回数据', async () => {
    const { deps, sets } = makeDeps();
    const res = asJson(await handleStatusRoutes('balance', 'POST', at(), undefined, deps));
    assert.deepEqual(res.obj, { ok: true });
    assert.deepEqual(sets, ['balance:true']);
    const get = asJson(await handleStatusRoutes('balance', 'GET', at(), undefined, deps));
    assert.equal(get.status, 405);
  });

  it('三条都不认领 → undefined，交给别的模块', async () => {
    const { deps } = makeDeps();
    assert.equal(await handleStatusRoutes('chat', 'POST', at(), '{}', deps), undefined);
  });
});
