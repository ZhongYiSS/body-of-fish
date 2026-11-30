/**
 * 设置页两条读端点（routes/window.ts）的行为测试：窗口过滤与截断、当天笔记尾部 20 行且新的在上。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleWindowRoutes, type WindowEntry, type WindowRouteDeps } from './window';
import type { RouteResult } from './types';

type Json = Extract<RouteResult, { kind: 'json' }>;

function asJson(res: RouteResult | undefined): Json {
  assert.ok(res !== undefined && res.kind === 'json', '应该回 json');
  return res as Json;
}

function entry(hwnd: number, title: string, w: number, h: number): WindowEntry {
  return { hwnd, title, exe: 'a.exe', rect: { w, h } };
}

function makeDeps(over: Partial<WindowRouteDeps> = {}): WindowRouteDeps {
  return {
    listWindows: async () => [
      entry(1, '正常窗口', 800, 600),
      entry(2, '太小', 100, 100),
      entry(3, '   ', 800, 600),
      entry(4, '长标题', 400, 300),
    ],
    watchNotesDir: () => 'C:/user/watch-notes',
    readTailLines: async () => ['{"a":1}', '不是 json', '{"b":2}'],
    ...over,
  };
}

describe('设置页读端点', () => {
  it('/windows：太小的、没标题的不列', async () => {
    const res = asJson(await handleWindowRoutes('windows', 'GET', makeDeps()));
    const list = (res.obj as { windows: { hwnd: number }[] }).windows;
    assert.deepEqual(list.map((w) => w.hwnd), [1, 4]);
    assert.deepEqual(res.headers, { 'cache-control': 'no-cache, no-store' });
  });

  it('/windows：标题留前 120 字、最多 60 条', async () => {
    const many = Array.from({ length: 70 }, (_, i) => entry(i + 1, 'x'.repeat(200), 800, 600));
    const res = asJson(await handleWindowRoutes('windows', 'GET', makeDeps({ listWindows: async () => many })));
    const list = (res.obj as { windows: { title: string }[] }).windows;
    assert.equal(list.length, 60);
    assert.equal(list[0].title.length, 120);
  });

  it('/windows：只认 GET', async () => {
    const res = asJson(await handleWindowRoutes('windows', 'POST', makeDeps()));
    assert.equal(res.status, 405);
  });

  it('/watch-stats：坏行丢掉，顺序反过来（新的在上）', async () => {
    const res = asJson(await handleWindowRoutes('watch-stats', 'GET', makeDeps()));
    const obj = res.obj as { entries: { a?: number; b?: number }[] };
    assert.deepEqual(obj.entries, [{ b: 2 }, { a: 1 }]);
  });

  it('/watch-stats：当天没写过 → 空列表，不报错', async () => {
    const res = asJson(await handleWindowRoutes('watch-stats', 'GET', makeDeps({
      readTailLines: async () => {
        throw new Error('ENOENT');
      },
    })));
    assert.equal(res.status, 200);
    assert.deepEqual((res.obj as { entries: unknown[] }).entries, []);
  });

  it('两条都不认领 → undefined', async () => {
    assert.equal(await handleWindowRoutes('chat', 'GET', makeDeps()), undefined);
  });
});
