import test from 'node:test';
import assert from 'node:assert/strict';
import { createFeatureHost } from './registry';
import { createTraceStore } from '../core/trace';
import type { RouteContext } from '../routes/dispatch';
import type { RouteResult } from '../routes/types';

function route(rest: string, method = 'GET', body?: string): RouteContext {
  return { rest, method, url: new URL('http://localhost/' + rest), body, signal: undefined };
}

function ok(obj: unknown): RouteResult {
  return { kind: 'json', status: 200, obj };
}

test('feature host: 注册、启动、认领路由、写 say', async () => {
  const trace = createTraceStore();
  const said: Array<[string, string, string]> = [];
  let disposed = 0;
  const host = createFeatureHost({ trace, say: (petId, text, path) => said.push([petId, text, path]) });
  host.register({
    id: 'probe',
    title: '探针',
    setup: () => () => {
      disposed += 1;
    },
    routes: [
      { rest: 'features/probe', methods: ['GET'], handle: () => ok({ ok: true }) },
      {
        rest: 'features/probe/say',
        methods: ['POST'],
        handle: (_ctx, feature) => {
          feature.say('main', '你好', 'feature.probe');
          return ok({ ok: true });
        },
      },
    ],
  });

  assert.equal(host.startAll(), undefined);
  assert.equal(trace.count('feature.start', 'feature.probe'), 1);
  assert.deepEqual(host.list(), [
    { id: 'probe', title: '探针', enabled: true, running: true, routes: ['features/probe', 'features/probe/say'] },
  ]);

  const got = await host.handleRoute(route('features/probe'));
  assert.equal(got?.kind, 'json');
  assert.deepEqual((got as { obj: unknown }).obj, { ok: true });

  const saidRes = await host.handleRoute(route('features/probe/say', 'POST'));
  assert.equal(saidRes?.kind, 'json');
  assert.deepEqual(said, [['main', '你好', 'feature.probe']]);

  assert.equal(host.stop('probe'), true);
  assert.equal(disposed, 1);
  assert.equal(trace.count('feature.stop', 'feature.probe'), 1);
  assert.equal(await host.handleRoute(route('features/probe')), undefined);
});

test('feature host: 关掉的功能不启动、不认领路由', async () => {
  const trace = createTraceStore();
  const host = createFeatureHost({ trace, say: () => {} });
  host.register({
    id: 'off',
    title: '关着的',
    enabled: false,
    setup: () => {},
    routes: [{ rest: 'features/off', handle: () => ok({ ok: true }) }],
  });
  host.startAll();
  assert.equal(host.list()[0]?.running, false);
  assert.equal(host.start('off'), false);
  assert.equal(await host.handleRoute(route('features/off')), undefined);
});

test('feature host: setup 抛错不拖垮宿主，记 trace 后保持未运行', () => {
  const trace = createTraceStore();
  const logs: string[] = [];
  const host = createFeatureHost({ trace, say: () => {}, log: (line) => logs.push(line) });
  host.register({
    id: 'bad',
    title: '坏的',
    setup: () => {
      throw new Error('boom');
    },
  });
  host.startAll();
  assert.equal(host.list()[0]?.running, false);
  assert.equal(trace.count('feature.error', 'feature.bad'), 1);
  assert.match(logs.join('\n'), /boom/u);
});

test('feature host: 设置默认值、越界整批拒绝、持久化后重开还在', () => {
  const trace = createTraceStore();
  const buckets = new Map<string, Record<string, boolean | number | string>>();
  const store = {
    read: (id: string) => buckets.get(id) ?? {},
    write: (id: string, values: Readonly<Record<string, boolean | number | string>>) => {
      buckets.set(id, { ...values });
    },
  };
  const make = () => {
    const host = createFeatureHost({ trace, say: () => {}, settings: store });
    host.register({
      id: 'tune',
      title: '可调',
      settings: [
        { key: 'on', title: '开关', kind: 'boolean', default: false },
        { key: 'sec', title: '秒', kind: 'number', default: 30, min: 10, max: 120 },
        { key: 'word', title: '字', kind: 'text', default: '嗨', maxChars: 3 },
      ],
      setup: () => {},
    });
    return host;
  };

  const host = make();
  assert.deepEqual(host.settingsOf('tune')?.values, { on: false, sec: 30, word: '嗨' });
  const bad = host.setSettings('tune', { sec: 5, word: '五个字啊' });
  assert.equal(bad.ok, false);
  assert.match((bad as { errors: Record<string, string> }).errors.sec ?? '', /不能小于/u);
  assert.match((bad as { errors: Record<string, string> }).errors.word ?? '', /不能超过/u);
  assert.deepEqual(host.settingsOf('tune')?.values, { on: false, sec: 30, word: '嗨' });

  assert.equal(host.setSettings('tune', { on: true, sec: 45 }).ok, true);
  assert.deepEqual(host.settingsOf('tune')?.values, { on: true, sec: 45, word: '嗨' });
  assert.equal(make().settingsOf('tune')?.values.sec, 45);
});

test('feature host: 菜单只列在跑的功能，runMenu 认领并写 say', async () => {
  const trace = createTraceStore();
  const said: string[] = [];
  let clicks = 0;
  const host = createFeatureHost({
    trace,
    say: (_petId, text) => said.push(text),
  });
  host.register({
    id: 'echo',
    title: '回声',
    setup: () => {},
    menu: [
      {
        label: '说一声',
        run: (ctx, settings) => {
          clicks += 1;
          ctx.say('main', '收到 ' + String(settings.n ?? 0), 'feature.echo');
          return '回声：说了';
        },
      },
    ],
    settings: [{ key: 'n', title: '次数', kind: 'number', default: 2 }],
  });
  assert.deepEqual(host.menuLabels(), []);
  host.startAll();
  assert.deepEqual(host.menuLabels(), ['功能 · 说一声']);
  const result = await host.runMenu('功能 · 说一声');
  assert.deepEqual(result, { ok: true, message: '回声：说了' });
  assert.deepEqual(said, ['收到 2']);
  assert.equal(clicks, 1);
  assert.equal(await host.runMenu('功能 · 不认识'), undefined);
  host.stop('echo');
  assert.deepEqual(host.menuLabels(), []);
  assert.equal(await host.runMenu('功能 · 说一声'), undefined);
});

test('feature host: 通用设置路由 GET/POST，坏 body 与越界都是 400', async () => {
  const trace = createTraceStore();
  const host = createFeatureHost({ trace, say: () => {} });
  host.register({
    id: 'tune',
    title: '可调',
    setup: () => {},
    settings: [{ key: 'sec', title: '秒', kind: 'number', default: 30, min: 10, max: 120 }],
  });
  host.startAll();

  const list = await host.handleRoute(route('features'));
  assert.equal(list?.kind, 'json');
  assert.equal((list as { status: number }).status, 200);

  const got = await host.handleRoute(route('features/tune/settings'));
  assert.deepEqual((got as { obj: unknown }).obj, {
    ok: true,
    id: 'tune',
    settings: { fields: [{ key: 'sec', title: '秒', kind: 'number', default: 30, min: 10, max: 120 }], values: { sec: 30 } },
  });

  const posted = await host.handleRoute(route('features/tune/settings', 'POST', JSON.stringify({ sec: 60 })));
  assert.equal((posted as { status: number }).status, 200);
  assert.equal(host.settingsOf('tune')?.values.sec, 60);

  const badJson = await host.handleRoute(route('features/tune/settings', 'POST', '{'));
  assert.equal((badJson as { status: number }).status, 400);
  const tooLow = await host.handleRoute(route('features/tune/settings', 'POST', JSON.stringify({ sec: 1 })));
  assert.equal((tooLow as { status: number }).status, 400);
  assert.equal(host.settingsOf('tune')?.values.sec, 60);
  const unknown = await host.handleRoute(route('features/nope/settings'));
  assert.equal((unknown as { status: number }).status, 404);
});

test('feature host: 重复 id 直接抛错，disposeAll 倒序且幂等', () => {
  const trace = createTraceStore();
  const order: string[] = [];
  const host = createFeatureHost({ trace, say: () => {} });
  const spec = (id: string) => ({
    id,
    title: id,
    setup: () => () => {
      order.push(id);
    },
  });
  host.register(spec('a'));
  assert.throws(() => host.register(spec('a')), /已注册/u);
  host.register(spec('b'));
  host.startAll();
  host.disposeAll();
  assert.deepEqual(order, ['b', 'a']);
  host.disposeAll();
  assert.deepEqual(order, ['b', 'a']);
  assert.equal(host.list().every((item) => !item.running), true);
});
