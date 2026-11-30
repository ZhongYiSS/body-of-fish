import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeatureHost } from './registry';
import { probeFeature } from './probe';
import { createTraceStore } from '../core/trace';
import type { RouteContext } from '../routes/dispatch';

function route(rest: string, method = 'GET', body?: string): RouteContext {
  return { rest, method, url: new URL('http://localhost/' + rest), body, signal: undefined };
}

test('probe feature: 环境变量开，GET 状态、POST 写 say、关掉后不认领', async () => {
  const old = process.env.DSH_PET_FEATURE_PROBE;
  process.env.DSH_PET_FEATURE_PROBE = '1';
  try {
    const trace = createTraceStore();
    const said: Array<[string, string, string]> = [];
    const host = createFeatureHost({
      trace,
      say: (petId, text, path) => {
        said.push([petId, text, path]);
        trace.record({ kind: 'say.write', path, petId, chars: text.length });
      },
    });
    host.register(probeFeature);
    host.startAll();
    assert.equal(host.list()[0]?.running, true);

    const status = await host.handleRoute(route('features/probe'));
    assert.equal(status?.kind, 'json');
    assert.deepEqual((status as { obj: unknown }).obj, { ok: true, feature: 'probe', running: true });

    const posted = await host.handleRoute(route('features/probe/say', 'POST', JSON.stringify({ text: '探针说话' })));
    assert.equal(posted?.kind, 'json');
    assert.deepEqual(said, [['main', '探针说话', 'feature.probe']]);
    assert.equal(trace.count('say.write', 'feature.probe'), 1);

    const empty = await host.handleRoute(route('features/probe/say', 'POST', '{}'));
    assert.equal(empty?.kind, 'json');
    assert.equal((empty as { status: number }).status, 400);

    assert.deepEqual(host.list()[0]?.menu, ['功能 · 探针：现在响一下']);
    assert.equal(host.settingsOf('probe')?.values.intervalSec, 60);
    const changed = await host.handleRoute(
      route('features/probe/settings', 'POST', JSON.stringify({ intervalSec: 30 })),
    );
    assert.equal((changed as { status: number }).status, 200);
    assert.equal(host.settingsOf('probe')?.values.intervalSec, 30);

    const menu = await host.runMenu('功能 · 探针：现在响一下');
    assert.deepEqual(menu, { ok: true, message: '探针：响了' });
    assert.deepEqual(said.at(-1), ['main', '探针在这儿：每 30 秒跳一次。', 'feature.probe.manual']);

    host.stop('probe');
    assert.equal(await host.handleRoute(route('features/probe')), undefined);
  } finally {
    if (old === undefined) delete process.env.DSH_PET_FEATURE_PROBE;
    else process.env.DSH_PET_FEATURE_PROBE = old;
  }
});

test('probe feature: 环境变量关，启动时不运行', () => {
  const old = process.env.DSH_PET_FEATURE_PROBE;
  delete process.env.DSH_PET_FEATURE_PROBE;
  try {
    const trace = createTraceStore();
    const host = createFeatureHost({ trace, say: () => {} });
    host.register(probeFeature);
    host.startAll();
    assert.equal(host.list()[0]?.running, false);
    assert.equal(trace.count('feature.start', 'feature.probe'), 0);
  } finally {
    if (old !== undefined) process.env.DSH_PET_FEATURE_PROBE = old;
  }
});
