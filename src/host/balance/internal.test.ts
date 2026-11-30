/**
 * 余额内部工具（balance/internal.ts）：所有服务商共用的校验与金额口径。
 * 重点：必填字段非法一律抛错（**绝不静默当 0**）、可选字段缺失就是 undefined、
 * 时间戳秒/毫秒自动识别、金额收敛到两位小数。
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchWithRetry,
  looseNum,
  money,
  num,
  obj,
  queryString,
  readWindow,
  str,
  sumMoney,
} from './internal';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe('余额工具：必填校验', () => {
  it('num 接受数字字符串，非有限数一律抛错（不静默当 0）', () => {
    assert.equal(num('12', 'monthly'), 12);
    assert.equal(num(0, 'monthly'), 0);
    assert.throws(() => num('abc', 'monthly'), /余额数据非法字段 monthly/);
    assert.throws(() => num(undefined, 'monthly'), /余额数据非法字段 monthly/);
    assert.throws(() => num(Infinity, 'monthly'), /余额数据非法字段 monthly/);
  });

  it('str 只认非空字符串，且错误文案指向字段名', () => {
    assert.equal(str('CNY', 'currency'), 'CNY');
    assert.throws(() => str('', 'currency'), /余额数据非法字段 currency/);
    assert.throws(() => str(5, 'currency'), /余额数据非法字段 currency/);
  });

  it('looseNum 是可选字段口径：缺失/空/非法 → undefined，但 0 保留', () => {
    assert.equal(looseNum(undefined), undefined);
    assert.equal(looseNum(null), undefined);
    assert.equal(looseNum(''), undefined);
    assert.equal(looseNum('abc'), undefined);
    assert.equal(looseNum('3.5'), 3.5);
    assert.equal(looseNum(0), 0);
  });

  it('obj 只认普通对象（数组 / null / 标量 → undefined）', () => {
    assert.deepEqual(obj({ a: 1 }), { a: 1 });
    assert.equal(obj([]), undefined);
    assert.equal(obj(null), undefined);
    assert.equal(obj('x'), undefined);
  });
});

describe('余额工具：限额窗口', () => {
  it('百分比 + 满额度，缺 resetAt 就不带这个键', () => {
    assert.deepEqual(readWindow({ used: 5, cap: 10 }), { percent: 50, capUsd: 10, resetsAt: undefined });
    assert.equal(readWindow({ used: '2.5', cap: '5' })?.percent, 50);
  });

  it('形态不认识 → undefined（该窗口视为不存在）', () => {
    assert.equal(readWindow(undefined), undefined);
    assert.equal(readWindow({ used: 5 }), undefined);
    assert.equal(readWindow({ used: 5, cap: 0 }), undefined);
    assert.equal(readWindow({ used: 'x', cap: 10 }), undefined);
  });

  it('负用量按下界 0 读，超额如实报 >100%（不夹上界）', () => {
    assert.equal(readWindow({ used: -1, cap: 10 })?.percent, 0);
    assert.equal(readWindow({ used: 30, cap: 10 })?.percent, 300);
  });

  it('resetAt：字符串原样、秒级/毫秒级时间戳转 ISO、0 与负数视为没有', () => {
    assert.equal(readWindow({ used: 1, cap: 2, resetAt: '2026-01-01T00:00:00.000Z' })?.resetsAt, '2026-01-01T00:00:00.000Z');
    const sec = readWindow({ used: 1, cap: 2, resetAt: 1_700_000_000 })?.resetsAt;
    const ms = readWindow({ used: 1, cap: 2, resetAt: 1_700_000_000_000 })?.resetsAt;
    assert.equal(sec, new Date(1_700_000_000_000).toISOString());
    assert.equal(ms, sec);
    assert.equal(readWindow({ used: 1, cap: 2, resetAt: 0 })?.resetsAt, undefined);
    assert.equal(readWindow({ used: 1, cap: 2, resetAt: -5 })?.resetsAt, undefined);
    assert.equal(readWindow({ used: 1, cap: 2, resetAt: '' })?.resetsAt, undefined);
  });
});

describe('余额工具：查询串与金额', () => {
  it('queryString 只带出现过的参数，值要编码', () => {
    assert.equal(queryString({}), '');
    assert.equal(queryString({ orgId: undefined }), '');
    assert.equal(queryString({ a: '1', b: undefined, c: 'x y&z' }), '?a=1&c=x%20y%26z');
  });

  it('money 收敛到两位小数（服务端原始精度不外泄），非法仍抛错', () => {
    assert.equal(money('9.9902690000000000', 'total'), '9.99');
    assert.equal(money('0E-16', 'total'), '0.00');
    assert.throws(() => money('abc', 'total'), /账号余额金额非法 total/);
    assert.throws(() => money('', 'total'), /余额数据非法字段 total/);
  });

  it('sumMoney 走整数分相加，不显形浮点误差', () => {
    assert.equal(sumMoney('0.1', '0.2'), '0.30');
    assert.equal(sumMoney('1.10', '2.20'), '3.30');
    assert.equal(sumMoney('0', '0'), '0.00');
  });
});

describe('余额工具：取数', () => {
  it('带 Bearer 令牌与固定 UA，并挂超时信号', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('ok');
    }) as unknown as typeof fetch;
    const res = await fetchWithRetry('https://example.test/a', 'KEY123');
    assert.equal(await res.text(), 'ok');
    assert.equal(calls.length, 1);
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer KEY123');
    assert.equal(headers['User-Agent'], 'dsh-pet-balance');
    assert.ok(calls[0].init.signal !== undefined);
  });

  it('失败会重试，全败时抛最后那个错误', async () => {
    let n = 0;
    globalThis.fetch = (async () => {
      n += 1;
      throw new Error('boom-' + n);
    }) as unknown as typeof fetch;
    await assert.rejects(() => fetchWithRetry('https://example.test/b', 'K'), /boom-4/);
    assert.equal(n, 4);
  });
});
