/**
 * 素材服务（routes/media.ts）的行为测试：路径归属、越界标识符显式 400、mov 缺失退回 webm。
 * 只验「谁的文件 / 什么状态码 / 哪种 content-type」，真读盘用假 resolve。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { handleMediaRoutes, type MediaRouteDeps } from './media';

const ROOT = 'C:/app';

function makeDeps(over: Partial<MediaRouteDeps> = {}): MediaRouteDeps {
  return {
    packageRoot: ROOT,
    petConfigDir: 'C:/user/pet',
    resolveExisting: (root, rel) => (rel === 'hit.png' || rel === 'hit.woff2' || rel === 'hit.webm' ? root + '/' + rel : undefined),
    resolveAsset: (_root, name) => (name === 'main-animation' ? 'C:/user/pet/main-animation' : undefined),
    memeDirsFor: (assetRoot) => ['C:/kind/' + assetRoot, 'C:/user/' + assetRoot, ROOT + '/assets/memes/' + assetRoot],
    idForbidden: /[\\/:*?"<>|]/,
    mimeFor: (ext) => (ext === '.webm' ? 'video/webm' : ext === '.woff2' ? 'font/woff2' : 'image/png'),
    userRootFor: (ext) => 'C:/user/anim/' + ext.slice(1),
    assetRootFor: (ext) => ROOT + '/assets/anim/' + ext.slice(1),
    ...over,
  };
}

describe('素材服务', () => {
  it('/font：找得到就按扩展名给 content-type', () => {
    const res = handleMediaRoutes('font/hit.woff2', makeDeps());
    assert.ok(res.kind === 'file');
    assert.equal(res.contentType, 'font/woff2');
    assert.ok(res.file.replace(/\\/g, '/').endsWith('assets/fonts/hit.woff2'), res.file);
  });

  it('/font：找不到 404', () => {
    assert.deepEqual(handleMediaRoutes('font/none.woff2', makeDeps()), { kind: 'text', status: 404, body: 'dsh-pet: font not found' });
  });

  it('/pic：包内图标照常给文件', () => {
    const res = handleMediaRoutes('pic/hit.png', makeDeps());
    assert.ok(res.kind === 'file');
    assert.equal(res.contentType, 'image/png');
    assert.ok(res.file.replace(/\\/g, '/').endsWith('assets/pic/hit.png'), res.file);
  });

  it('/pic/memes：素材根带反斜杠/保留字符 → 400，早于任何路径拼接', () => {
    const res = handleMediaRoutes('pic/memes/a\\b/hit.png', makeDeps());
    assert.deepEqual(res, { kind: 'text', status: 400, body: 'dsh-pet: invalid asset root' });
  });

  it('/pic/memes：按「种类独占 → 用户 → 包内」顺序找，命中第一个就停', () => {
    const seen: string[] = [];
    const deps = makeDeps({
      resolveExisting: (root, rel) => {
        seen.push(root + '#' + rel);
        return root === 'C:/user/main' && rel === 'hit.png' ? 'C:/user/main/hit.png' : undefined;
      },
    });
    const res = handleMediaRoutes('pic/memes/main/hit.png', deps);
    assert.deepEqual(res, { kind: 'file', file: 'C:/user/main/hit.png', contentType: 'image/png' });
    assert.deepEqual(seen, ['C:/kind/main#hit.png', 'C:/user/main#hit.png']);
  });

  it('/pic/memes：只有一段 = 旧扁平形式，等价素材根 main', () => {
    const seen: string[] = [];
    const deps = makeDeps({
      resolveExisting: (root, rel) => {
        seen.push(root + '#' + rel);
        return undefined;
      },
    });
    handleMediaRoutes('pic/memes/hit.png', deps);
    assert.equal(seen[0], 'C:/kind/main#hit.png');
  });

  it('/thumb：段数不够 → 400 且把期望形状写进 body', () => {
    const res = handleMediaRoutes('thumb/main', makeDeps());
    assert.equal(res.kind === 'text' ? res.status : 0, 400);
    assert.match(res.kind === 'text' ? res.body : '', /thumb\/<petId>\/<file>/);
  });

  it('/thumb：petId 是标识符，带反斜杠直接 400', () => {
    const res = handleMediaRoutes('thumb/a\\b/hit.webm', makeDeps());
    assert.deepEqual(res, { kind: 'text', status: 400, body: 'dsh-pet: invalid pet id' });
  });

  it('/thumb：只收 webm / mov', () => {
    const res = handleMediaRoutes('thumb/main/hit.gif', makeDeps());
    assert.deepEqual(res, { kind: 'text', status: 400, body: 'dsh-pet: unsupported animation format (expected .webm or .mov)' });
  });

  it('/thumb：这只宠物有自己的素材目录就只查它（查不到即 404，不混用主链）', () => {
    const seen: string[] = [];
    const deps = makeDeps({
      resolveExisting: () => undefined,
      resolveAsset: (root, name) => {
        seen.push(root + '#' + name);
        return 'C:/user/pet/main-animation';
      },
    });
    const res = handleMediaRoutes('thumb/main/hit.webm', deps);
    assert.equal(res.kind === 'text' ? res.status : 0, 404);
    assert.deepEqual(seen, ['C:/user/pet#main-animation'], '只问过一次自己的目录，没去碰用户/包内主链');
  });

  it('/thumb：mov 缺失退回同名 webm（宁可黑底也不 404）', () => {
    const deps = makeDeps({
      resolveExisting: (root, rel) => (rel === 'hit.webm' ? root + '/hit.webm' : undefined),
      resolveAsset: () => undefined,
    });
    const res = handleMediaRoutes('thumb/other/hit.mov', deps);
    assert.ok(res.kind === 'file');
    assert.equal(res.kind === 'file' ? res.contentType : '', 'video/webm');
    assert.match(res.kind === 'file' ? res.file : '', /hit\.webm$/);
  });

  it('认不出的 scope：按老口径报期望路径', () => {
    const res = handleMediaRoutes('nope/x.png', makeDeps());
    assert.equal(res.kind === 'text' ? res.status : 0, 400);
  });
});
