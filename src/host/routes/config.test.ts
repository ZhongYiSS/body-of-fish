/**
 * 配置与模型六条（routes/config.ts）的行为测试：三条存盘路径的口径（409 needConfirm / force 重建 /
 * 写盘失败不留半份）、必须杀缓存的四条、/reload 不 await 重启。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleConfigRoutes, type ConfigRouteDeps } from './config';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;
const asJson = (res: RouteResult | undefined): Json => {
  assert.ok(res !== undefined && res.kind === 'json', '应该是 json 应答');
  return res as Json;
};

function makeDeps(over: Partial<ConfigRouteDeps> = {}) {
  const calls: string[] = [];
  const written: string[] = [];
  const deps: ConfigRouteDeps = {
    cfg: () => { calls.push('cfg'); return { main: { pets: [] } }; },
    readUser: () => ({ physics: { gravity: 1 } }),
    saveUser: (parsed) => { calls.push('saveUser'); return parsed; },
    unparsable: () => false,
    userFile: () => 'C:/Users/x/.dsh/body-of-fish/main-config.jsonc',
    userRoot: () => 'C:/Users/x/.dsh/body-of-fish',
    packageRoot: () => 'C:/app',
    writeUser: async (text) => { calls.push('writeUser'); written.push(text); },
    syncDefault: () => calls.push('syncDefault'),
    syncDesktop: () => calls.push('syncDesktop'),
    writeHotkeys: () => calls.push('writeHotkeys'),
    modelStatus: () => ({ ok: true, obj: { ok: true, model: 'gpt-x' } }),
    connection: async () => ({ standalone: true }),
    meta: () => ({ user: 'C:/Users/x/.dsh/body-of-fish/main-config.jsonc' }),
    models: async () => ({ providers: [{ id: 'p' }] }),
    ...over,
  };
  return { deps, calls, written };
}

const U = (rest: string, q = '') => new URL('http://x/dsh-pet-7340/' + rest + q);

describe('/config 读', () => {
  it('GET：回成品聚合且必须杀缓存', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleConfigRoutes('config', 'GET', U('config'), undefined, deps));
    assert.deepEqual(res.obj, { main: { pets: [] } });
    assert.deepEqual(res.headers, { 'cache-control': 'no-cache, no-store' });
  });

  it('GET：readAllConfig 炸了 → 500 + 原文', async () => {
    const { deps } = makeDeps({ cfg: () => { throw new Error('配置目录没了'); } });
    const res = asJson(await handleConfigRoutes('config', 'GET', U('config'), undefined, deps));
    assert.equal(res.status, 500);
    assert.deepEqual(res.obj, { error: '配置目录没了' });
  });

  it('PATCH → 405', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handleConfigRoutes('config', 'PATCH', U('config'), '{}', deps)).status, 405);
  });
});

describe('/config 存', () => {
  it('PUT：坏 JSON → 400，什么都不碰', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handleConfigRoutes('config', 'PUT', U('config'), '{oops', deps));
    assert.equal(res.status, 400);
    assert.deepEqual(calls, []);
  });

  it('PUT：白名单校验不过 → 400，且错误里带期望形状', async () => {
    const { deps, calls } = makeDeps({ saveUser: () => { calls.push('saveUser'); return null; } });
    const res = asJson(await handleConfigRoutes('config', 'PUT', U('config'), JSON.stringify({ pets: 'x' }), deps));
    assert.equal(res.status, 400);
    assert.match(String((res.obj as { error: string }).error), /invalid pet config/);
    assert.deepEqual(calls, ['saveUser']);
  });

  it('PUT：用户文件真损坏且没带 force → 409 + needConfirm，绝不写盘', async () => {
    const { deps, calls } = makeDeps({ unparsable: () => true });
    const res = asJson(await handleConfigRoutes('config', 'PUT', U('config'), JSON.stringify({}), deps));
    assert.equal(res.status, 409);
    assert.deepEqual(res.obj, {
      error: 'user config is unparsable',
      needConfirm: true,
      userFile: 'C:/Users/x/.dsh/body-of-fish/main-config.jsonc',
    });
    assert.deepEqual(calls, ['saveUser']);
  });

  it('PUT：带 ?force=1 才强行重建，写完才重启桌面', async () => {
    const { deps, calls, written } = makeDeps({ unparsable: () => true });
    const res = asJson(await handleConfigRoutes('config', 'PUT', U('config', '?force=1'), JSON.stringify({ pets: [] }), deps));
    assert.equal(res.status, 200);
    assert.equal(written[0], JSON.stringify({ pets: [] }, null, 2));
    assert.deepEqual(calls, ['saveUser', 'writeUser', 'syncDesktop', 'cfg']);
  });

  it('PUT：existing 用的是 readUser 的原文（JSONC 容忍读法）——透传保留交给 saveUser', async () => {
    const seen: unknown[] = [];
    const { deps } = makeDeps({
      saveUser: (parsed, existing) => { seen.push([parsed, existing]); return parsed; },
    });
    await handleConfigRoutes('config', 'PUT', U('config'), JSON.stringify({ pets: [] }), deps);
    assert.deepEqual(seen[0], [{ pets: [] }, { physics: { gravity: 1 } }]);
  });

  it('PUT：写盘失败 → 500，不重启桌面、不回聚合', async () => {
    const { deps, calls } = makeDeps({ writeUser: async () => { throw new Error('磁盘满'); } });
    const res = asJson(await handleConfigRoutes('config', 'PUT', U('config'), JSON.stringify({}), deps));
    assert.equal(res.status, 500);
    assert.deepEqual(res.obj, { error: '磁盘满' });
    assert.deepEqual(calls, ['saveUser']);
  });

  it('POST（恢复默认）：先同步默认再重启桌面，回成品聚合', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handleConfigRoutes('config', 'POST', U('config'), undefined, deps));
    assert.equal(res.status, 200);
    assert.deepEqual(calls, ['syncDefault', 'syncDesktop', 'cfg']);
  });

  it('POST：默认文件缺了 → 500，不重启桌面', async () => {
    const { deps, calls } = makeDeps({ syncDefault: () => { calls.push('syncDefault'); throw new Error('assets/config.jsonc 没了'); } });
    const res = asJson(await handleConfigRoutes('config', 'POST', U('config'), undefined, deps));
    assert.equal(res.status, 500);
    assert.deepEqual(calls, ['syncDefault']);
  });
});

describe('模型与连接', () => {
  it('/model：状态卡原样回 + 杀缓存；宠物找不到就回它的应答', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleConfigRoutes('model', 'GET', U('model', '?pet=main'), undefined, deps));
    assert.deepEqual(res.obj, { ok: true, model: 'gpt-x' });
    assert.deepEqual(res.headers, { 'cache-control': 'no-cache, no-store' });

    const ghost = makeDeps({
      modelStatus: () => ({ ok: false, res: { kind: 'json', status: 404, obj: { error: 'unknown pet: ghost' } } }),
    });
    assert.equal(asJson(await handleConfigRoutes('model', 'GET', U('model', '?pet=ghost'), undefined, ghost.deps)).status, 404);
    assert.equal(asJson(await handleConfigRoutes('model', 'POST', U('model'), '{}', deps)).status, 405);
  });

  it('/connection：只读一次并回 + 杀缓存；只认 GET', async () => {
    const { deps } = makeDeps();
    const res = asJson(await handleConfigRoutes('connection', 'GET', U('connection'), undefined, deps));
    assert.deepEqual(res.obj, { standalone: true });
    assert.deepEqual(res.headers, { 'cache-control': 'no-cache, no-store' });
    assert.equal(asJson(await handleConfigRoutes('connection', 'POST', U('connection'), undefined, deps)).status, 405);
  });

  it('/models：GET 回清单；服务商探测炸了 → 500', async () => {
    const { deps } = makeDeps();
    assert.deepEqual(asJson(await handleConfigRoutes('models', 'GET', U('models'), undefined, deps)).obj, { providers: [{ id: 'p' }] });
    const boom = makeDeps({ models: async () => { throw new Error('清单源炸了'); } });
    assert.equal(asJson(await handleConfigRoutes('models', 'GET', U('models'), undefined, boom.deps)).status, 500);
  });
});

describe('/reload', () => {
  it('先落热键再重开小窗，立刻回 reloading（不 await 重启）', async () => {
    const { deps, calls } = makeDeps();
    const res = asJson(await handleConfigRoutes('reload', 'POST', U('reload'), undefined, deps));
    assert.deepEqual(res.obj, { reloading: true });
    assert.deepEqual(calls, ['writeHotkeys', 'syncDesktop']);
  });

  it('只认 POST', async () => {
    const { deps } = makeDeps();
    assert.equal(asJson(await handleConfigRoutes('reload', 'GET', U('reload'), undefined, deps)).status, 405);
  });
});

describe('/config/meta', () => {
  it('回路径清单（不分方法）', async () => {
    const { deps } = makeDeps();
    assert.deepEqual(asJson(await handleConfigRoutes('config/meta', 'GET', U('config/meta'), undefined, deps)).obj, {
      user: 'C:/Users/x/.dsh/body-of-fish/main-config.jsonc',
    });
  });

  it('六条以外 → undefined', async () => {
    const { deps } = makeDeps();
    assert.equal(await handleConfigRoutes('chat', 'GET', U('chat'), undefined, deps), undefined);
  });
});
