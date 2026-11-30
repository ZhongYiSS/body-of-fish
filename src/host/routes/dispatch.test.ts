/**
 * 路由分发器（routes/dispatch.ts）的行为测试：顺序、前缀映射、v1 落回内部、媒体兜底。
 * 各条路由自己的校验链由各自模块的测试管，这里只钉「谁先问、问到的 rest 是什么」。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createRouteDispatch, type RouteHandlers, type RouteContext } from './dispatch';
import type { RouteResult } from './types';

const PREFIX = '/dsh-pet-7340';

function makeHandlers(seen: string[], overrides: Partial<RouteHandlers> = {}): RouteHandlers {
  const ok = (name: string) => (ctx: RouteContext): RouteResult => {
    seen.push(name + ':' + ctx.rest);
    return { kind: 'json', status: 200, obj: { by: name } };
  };
  const pass = (name: string) => (ctx: RouteContext): undefined => {
    seen.push(name + ':');
    return undefined;
  };
  return {
    v1: () => Promise.resolve(undefined),
    window: pass('window'),
    config: pass('config'),
    services: pass('services'),
    look: pass('look'),
    voice: pass('voice'),
    summarize: pass('summarize'),
    pet: pass('pet'),
    menu: pass('menu'),
    status: pass('status'),
    say: pass('say'),
    live: pass('live'),
    motion: pass('motion'),
    playback: pass('playback'),
    selfCheck: pass('selfCheck'),
    chat: pass('chat'),
    media: ok('media'),
    ...overrides,
  };
}

describe('路由分发', () => {
  it('谁都不认领 → 素材服务兜底，rest 是前缀之后的那段', async () => {
    const seen: string[] = [];
    const dispatch = createRouteDispatch(PREFIX, makeHandlers(seen), { noteSense: () => undefined });
    const result = await dispatch(PREFIX + '/font/a.woff2?x=1', 'GET');
    assert.equal(result.kind, 'json');
    assert.deepEqual((result as { obj: unknown }).obj, { by: 'media' });
    assert.equal(seen[seen.length - 1], 'media:font/a.woff2');
  });

  it('features 前缀没人认领 → 404，不掉进媒体兜底', async () => {
    const seen: string[] = [];
    const dispatch = createRouteDispatch(
      PREFIX,
      makeHandlers(seen, {
        features: (ctx) => {
          seen.push('features:' + ctx.rest);
          return undefined;
        },
      }),
      { noteSense: () => undefined },
    );
    const result = await dispatch(PREFIX + '/features/probe', 'GET');
    assert.equal(result.kind, 'text');
    assert.equal((result as { status: number }).status, 404);
    assert.equal(seen[seen.length - 1], 'features:features/probe');
    assert.equal(seen.some((line) => line.startsWith('media:')), false, 'feature 路由不该落进媒体兜底');
  });

  it('前面的认领了就不再问后面的', async () => {
    const seen: string[] = [];
    const dispatch = createRouteDispatch(
      PREFIX,
      makeHandlers(seen, {
        say: (ctx) => {
          seen.push('say:' + ctx.rest);
          return { kind: 'json', status: 200, obj: { ok: true } };
        },
      }),
      { noteSense: () => undefined },
    );
    await dispatch(PREFIX + '/broadcast?pet=main', 'POST', '{}');
    assert.equal(seen[seen.length - 1], 'say:broadcast');
    assert.equal(seen.some((line) => line.startsWith('live:')), false, 'say 之后的不要再问');
  });

  it('/v1/* 先映射回内部路径，认不出才落回内部路由并记一笔', async () => {
    const seen: string[] = [];
    const notes: string[] = [];
    const dispatch = createRouteDispatch(
      PREFIX,
      makeHandlers(seen, {
        v1: (ctx) => {
          seen.push('v1:' + ctx.rest + '|path=' + ctx.rawPath);
          return Promise.resolve(undefined);
        },
      }),
      { noteSense: (line) => notes.push(line) },
    );
    const result = await dispatch('/v1/state', 'GET');
    assert.equal(seen[0], 'v1:state|path=/v1/state', '/v1/state 的 rest 是 state');
    assert.deepEqual(notes, ['v1 alias rest=state method=GET']);
    assert.equal(seen[seen.length - 1], 'media:state', '落回内部后一路问到 media');
    assert.equal(result.kind, 'json');
  });

  it('/v1 门面认领了就当场返回，不落回内部', async () => {
    const seen: string[] = [];
    const notes: string[] = [];
    const dispatch = createRouteDispatch(
      PREFIX,
      makeHandlers(seen, {
        v1: () => Promise.resolve({ kind: 'json', status: 200, obj: { ok: true } }),
      }),
      { noteSense: (line) => notes.push(line) },
    );
    const result = await dispatch('/v1/describe', 'GET');
    assert.equal((result as { obj: { ok: boolean } }).obj.ok, true);
    assert.deepEqual(notes, [], '认领了就不该记别名');
    assert.deepEqual(seen, [], '也不该再问内部路由');
  });

  it('只 decode 一次：%252F 不会变成斜杠', async () => {
    const seen: string[] = [];
    const dispatch = createRouteDispatch(PREFIX, makeHandlers(seen), { noteSense: () => undefined });
    await dispatch(PREFIX + '/thumb/a%252Fb.webm', 'GET');
    assert.equal(seen[seen.length - 1], 'media:thumb/a%2Fb.webm');
  });

  it('带多段的路径（playback/abc/report）整段交给 playback，切片顺序不变', async () => {
    const seen: string[] = [];
    const dispatch = createRouteDispatch(
      PREFIX,
      makeHandlers(seen, {
        playback: (ctx) => {
          seen.push('playback:' + ctx.rest);
          return { kind: 'json', status: 200, obj: { ok: true } };
        },
      }),
      { noteSense: () => undefined },
    );
    await dispatch(PREFIX + '/playback/abc/report', 'POST', '{}');
    assert.equal(seen[seen.length - 1], 'playback:playback/abc/report');
    assert.equal(seen.some((line) => line.startsWith('selfCheck:')), false);
  });
});
