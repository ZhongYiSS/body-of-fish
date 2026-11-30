/**
 * 第三方右键菜单三条（routes/menu.ts）的行为测试：注册/清除后必写快照、长轮询的 wait 夹取、业务失败一律 200。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleMenuRoutes, type MenuRouteDeps } from './menu';
import { MENU_WAIT_MAX_MS } from '../menu';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;
const asJson = (res: RouteResult | undefined): Json => {
  assert.ok(res !== undefined && res.kind === 'json', '应该是 json 应答');
  return res as Json;
};

function makeDeps(over: Partial<MenuRouteDeps> = {}) {
  const calls: string[] = [];
  const polls: { owner: string; waitMs: number }[] = [];
  const deps: MenuRouteDeps = {
    clear: (owner) => {
      calls.push('clear:' + owner);
      return { ok: true, removed: 2 };
    },
    register: (payload) => {
      calls.push('register:' + JSON.stringify(payload));
      return { ok: true };
    },
    poll: async (owner, waitMs) => {
      calls.push('poll:' + owner + ':' + waitMs);
      polls.push({ owner, waitMs });
      return [{ label: '看一眼' }];
    },
    click: (payload) => {
      calls.push('click');
      return { delivered: true, payload };
    },
    writeMenu: (items) => calls.push('write:' + String(items)),
    ...over,
  };
  return { deps, calls, polls };
}

const U = (rest: string, q = '') => new URL('http://x/dsh-pet-7340/' + rest + q);

describe('第三方菜单', () => {
  it('/menu/item DELETE：清掉后写空快照，回 removed', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handleMenuRoutes('menu/item', 'DELETE', U('menu/item', '?owner=accept-probe'), undefined, deps));
    assert.deepEqual(res.obj, { ok: true, removed: 2 });
    assert.deepEqual(calls, ['clear:accept-probe', 'write:null']);
  });

  it('/menu/item DELETE 失败：200 + 原因，且不动快照', async () => {
    const { deps, calls } = makeDeps({ clear: () => ({ ok: false, reason: 'bad-request', message: 'owner 必填' }) });
    const res = asJson(await handleMenuRoutes('menu/item', 'DELETE', U('menu/item'), undefined, deps));
    assert.equal(res.status, 200);
    assert.deepEqual(res.obj, { ok: false, reason: 'bad-request', message: 'owner 必填' });
    assert.deepEqual(calls, []);
  });

  it('/menu/item：GET 405、坏 JSON 400、注册失败 200 + 原因不写快照', async () => {
    const { deps, calls } = makeDeps({ register: () => ({ ok: false, reason: 'invalid-labels', message: 'labels 必须是数组' }) });
    assert.equal(asJson(await handleMenuRoutes('menu/item', 'GET', U('menu/item'), undefined, deps)).status, 405);
    assert.equal(asJson(await handleMenuRoutes('menu/item', 'POST', U('menu/item'), '{oops', deps)).status, 400);
    const res = asJson(await handleMenuRoutes('menu/item', 'POST', U('menu/item'), JSON.stringify({ owner: 'x', labels: 'no' }), deps));
    assert.deepEqual(res.obj, { ok: false, reason: 'invalid-labels', message: 'labels 必须是数组' });
    assert.deepEqual(calls, []);
  });

  it('/menu/item POST 成功：原样交给 register，然后写快照', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handleMenuRoutes('menu/item', 'POST', U('menu/item'), JSON.stringify({ owner: 'o', labels: ['a'] }), deps));
    assert.deepEqual(res.obj, { ok: true });
    assert.deepEqual(calls, ['register:{"owner":"o","labels":["a"]}', 'write:null']);
  });

  it('/menu/events：wait 被夹到上限、非正数当 0；事件原样回', async () => {
    const { deps, polls } = makeDeps();
    const res = asJson(await handleMenuRoutes('menu/events', 'GET', U('menu/events', '?owner=o&wait=9999999'), undefined, deps));
    assert.deepEqual(res.obj, { ok: true, events: [{ label: '看一眼' }] });
    assert.equal(polls[0].waitMs, MENU_WAIT_MAX_MS);
    await handleMenuRoutes('menu/events', 'GET', U('menu/events', '?owner=o&wait=abc'), undefined, deps);
    await handleMenuRoutes('menu/events', 'GET', U('menu/events', '?owner=o&wait=-5'), undefined, deps);
    assert.deepEqual(polls.slice(1).map((p) => p.waitMs), [0, 0]);
  });

  it('/menu/events：owner 不存在 → 200 + unknown-owner（业务失败不占协议层）', async () => {
    const { deps } = makeDeps({ poll: async () => null });
    const res = asJson(await handleMenuRoutes('menu/events', 'GET', U('menu/events', '?owner=ghost'), undefined, deps));
    assert.equal(res.status, 200);
    assert.equal((res.obj as { reason: string }).reason, 'unknown-owner');
  });

  it('/menu/events：只认 GET', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handleMenuRoutes('menu/events', 'POST', U('menu/events'), '{}', deps)).status, 405);
  });

  it('/menu/click：点击结果原样成为应答体；坏 JSON 才 400', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleMenuRoutes('menu/click', 'POST', U('menu/click'), JSON.stringify({ owner: 'o', label: '看一眼' }), deps));
    assert.deepEqual(res.obj, { delivered: true, payload: { owner: 'o', label: '看一眼' } });
    assert.equal(asJson(await handleMenuRoutes('menu/click', 'POST', U('menu/click'), 'oops', deps)).status, 400);
    assert.equal(asJson(await handleMenuRoutes('menu/click', 'GET', U('menu/click'), undefined, deps)).status, 405);
  });

  it('三条以外 → undefined', async () => {
    const { deps } = makeDeps();
    assert.equal(await handleMenuRoutes('chat', 'GET', U('chat'), undefined, deps), undefined);
  });
});
