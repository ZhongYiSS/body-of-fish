/**
 * 借眼睛看图（routes/eyes.ts）的行为测试：状态码口径、提示词三条分支、失败折码与气泡。
 * 眼睛本身是假的（PetServices 只实现 eyes.look），这里只验路由这一段。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleLookRoute, type LookRouteDeps } from './eyes';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;
const asJson = (res: RouteResult | undefined): Json => {
  assert.ok(res !== undefined && res.kind === 'json', '应该是 json 应答');
  return res as Json;
};

function makeDeps(over: Partial<LookRouteDeps> = {}, look?: (input: { image: string; prompt: string }) => Promise<unknown>) {
  const calls: string[] = [];
  const bubbles: string[] = [];
  const seen: { image: string; prompt: string }[] = [];
  const deps: LookRouteDeps = {
    hasPet: (id) => {
      calls.push('hasPet:' + id);
      return id === 'main';
    },
    services: (id) => {
      calls.push('services:' + id);
      return {
        eyes: {
          look: async (input: { image: string; prompt: string }) => {
            seen.push(input);
            return look ? look(input) : { text: '图里是一只猫', backend: 'vision' };
          },
        },
      } as never;
    },
    noteCommand: (source, text) => calls.push('note:' + source + ':' + text),
    statusBubble: async (text) => { bubbles.push(text); },
    exists: (file) => file.endsWith('.png'),
    detailPrompt: '请把这张图看清。',
    errorCode: (e) => (e as { code?: string }).code ?? 'generate-error',
    ...over,
  };
  return { deps, calls, bubbles, seen };
}

const U = (q = '') => new URL('http://x/dsh-pet-7340/look' + q);

describe('借眼睛看图', () => {
  it('不是 /look → undefined', async () => {
    const { deps } = makeDeps();
    assert.equal(await handleLookRoute('chat', 'POST', U(), '{}', deps), undefined);
  });

  it('只认 POST', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handleLookRoute('look', 'GET', U(), undefined, deps)).status, 405);
  });

  it('坏 JSON → 400 且不碰宠物', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handleLookRoute('look', 'POST', U(), '{oops', deps));
    assert.equal(res.status, 400);
    assert.deepEqual(calls, []);
  });

  it('宠物不存在 → 404，且不造服务、不记动作', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handleLookRoute('look', 'POST', U('?pet=ghost'), JSON.stringify({ file: 'a.png' }), deps));
    assert.equal(res.status, 404);
    assert.match(String((res.obj as { error: string }).error), /unknown pet: ghost/);
    assert.deepEqual(calls, ['hasPet:ghost']);
  });

  it('先记「看一眼」再校验 file：缺 file 时动作已经记下了', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handleLookRoute('look', 'POST', U('?pet=main'), JSON.stringify({}), deps));
    assert.equal(res.status, 400);
    assert.deepEqual(calls, ['hasPet:main', 'services:main', 'note:hotkey:看一眼']);
    assert.equal((res.obj as { ok: boolean }).ok, false);
  });

  it('路径不存在 → 404 并回原路径', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleLookRoute('look', 'POST', U('?pet=main'), JSON.stringify({ file: 'C:/x/a.webp' }), deps));
    assert.equal(res.status, 404);
    assert.match(String((res.obj as { error: string }).error), /图片不存在：C:\/x\/a\.webp/);
  });

  it('提示词三条分支：显式 prompt / 只给 name / 都不给', async () => {
    const { deps, seen } = makeDeps();
    await handleLookRoute('look', 'POST', U('?pet=main'), JSON.stringify({ file: 'a.png', prompt: '数一数几只脚' }), deps);
    await handleLookRoute('look', 'POST', U('?pet=main'), JSON.stringify({ file: 'a.png', name: '猫.png' }), deps);
    await handleLookRoute('look', 'POST', U('?pet=main'), JSON.stringify({ file: 'a.png' }), deps);
    assert.deepEqual(seen.map((s) => s.prompt), ['数一数几只脚', '这是一张图片（猫.png）。请把这张图看清。', '请把这张图看清。']);
    assert.deepEqual(seen.map((s) => s.image), ['a.png', 'a.png', 'a.png']);
  });

  it('成功：先冒「正在偷看」再回文本与后端', async () => {
    const { deps, bubbles } = makeDeps();
    const res = asJson(await handleLookRoute('look', 'POST', U('?pet=main'), JSON.stringify({ file: 'a.png' }), deps));
    assert.deepEqual(res.obj, { ok: true, text: '图里是一只猫', backend: 'vision' });
    assert.deepEqual(bubbles, ['本鱼正在偷看这张图…']);
  });

  it('识图失败：按错误码折 400 / 500，并冒一条说得清的失败气泡', async () => {
    const boom = Object.assign(new Error('接口 401'), { code: 'not-configured' });
    const a = makeDeps({}, async () => {
      throw boom;
    });
    const resA = asJson(await handleLookRoute('look', 'POST', U('?pet=main'), JSON.stringify({ file: 'a.png' }), a.deps));
    assert.equal(resA.status, 400);
    assert.deepEqual(resA.obj, { ok: false, reason: 'not-configured', error: '接口 401' });
    assert.equal(a.bubbles.length, 2);
    assert.match(a.bubbles[1], /^识图失败：接口 401/);

    const other = Object.assign(new Error('炸了'), { code: 'generate-error' });
    const b = makeDeps({}, async () => {
      throw other;
    });
    assert.equal(asJson(await handleLookRoute('look', 'POST', U('?pet=main'), JSON.stringify({ file: 'a.png' }), b.deps)).status, 500);
  });
});
