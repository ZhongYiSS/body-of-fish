/**
 * 「接入 DSH」桌宠侧 `say()` 的契约测试。
 *
 * 钉住两件事（11-25 任务 2）：
 *   ① 不带图时请求体还是老形状 `{ text }`（桥插件按老版本跑也能收）；
 *   ② 带图时是 `{ text, images: [...] }`，路径原样传、顺序不丢 —— 桥那边靠它
 *      把截图存进附件仓库，跟这句话拼成**一条**消息（图 + 话）。
 *
 * fetch 用手写 stub 顶替，不联网。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { say } from './dsh-bridge.ts';

/** 装 fetch stub：只记录 URL 与请求体，回一个空 JSON */
function stubFetch(): {
  bodies: unknown[];
  urls: string[];
  restore: () => void;
} {
  const bodies: unknown[] = [];
  const urls: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(String(input));
    const raw = init?.body;
    bodies.push(typeof raw === 'string' ? JSON.parse(raw) : null);
    return Promise.resolve({ ok: true, status: 200, text: async () => '{}' } as unknown as Response);
  }) as unknown as typeof fetch;
  return {
    bodies,
    urls,
    restore: () => {
      globalThis.fetch = real;
    },
  };
}

describe('say —— 投进会话的请求体', () => {
  test('不带图：还是老的 { text }，不凭空多一个空数组', async () => {
    const stub = stubFetch();
    try {
      assert.equal(await say('http://127.0.0.1:1/api/pet-bridge', '你好'), true);
    } finally {
      stub.restore();
    }
    assert.deepEqual(stub.bodies, [{ text: '你好' }]);
    assert.equal(stub.urls[0], 'http://127.0.0.1:1/api/pet-bridge/say');
  });

  test('带图：images 按传入顺序原样带上（桥那边一张张存）', async () => {
    const stub = stubFetch();
    try {
      const ok = await say('http://127.0.0.1:1/api/pet-bridge', '你看这个', [
        'C:/shot/a.png',
        'C:/shot/b.jpg',
      ]);
      assert.equal(ok, true);
    } finally {
      stub.restore();
    }
    assert.deepEqual(stub.bodies, [{ text: '你看这个', images: ['C:/shot/a.png', 'C:/shot/b.jpg'] }]);
  });

  test('桥回不了：say 返回 false（调用方据此降级自己答）', async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch;
    try {
      assert.equal(await say('http://127.0.0.1:1/api/pet-bridge', '喂', ['C:/a.png']), false);
    } finally {
      globalThis.fetch = real;
    }
  });
});
