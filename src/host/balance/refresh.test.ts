/**
 * 余额刷新这一段（balance/refresh.ts）。
 *
 * 干什么：钉住三条对外口径——manual 会多带一个 manual:true、查询本身抛错落 fetch-error/provider=unknown、
 *   账号服务不在场时 resolveAccount 仍然要传（返回 undefined，不是不传）。
 * 什么时候别用：服务商匹配与解析逻辑不在这（看 balance.test.ts 的 queryBalance）。
 * 常见坑：别用真实服务商名造用例（会真发 HTTP），用没注册的 provider 走 unsupported 分支。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { clientMetadata, refreshBalance, type BalanceDeps } from './refresh.ts';

function makeDeps(over: Partial<BalanceDeps> = {}) {
  const written: unknown[] = [];
  const deps: BalanceDeps = {
    packageRoot: 'D:/不存在的目录',
    selection: () => ({ provider: 'unregistered-provider' }),
    resolveCredential: async () => 'k',
    accountBalance: async () => undefined,
    write: (result) => {
      written.push(result);
    },
    ...over,
  };
  return { deps, written };
}

test('manual 刷新多带一个 manual:true，周期刷新不带', async () => {
  const a = makeDeps();
  await refreshBalance(a.deps, true);
  assert.deepEqual(a.written[0], { ok: false, provider: 'unregistered-provider', reason: 'unsupported', manual: true });
  const b = makeDeps();
  await refreshBalance(b.deps);
  assert.deepEqual(b.written[0], { ok: false, provider: 'unregistered-provider', reason: 'unsupported' });
});

test('查询本身抛错：落 fetch-error / provider=unknown，不伪造数字', async () => {
  const { deps, written } = makeDeps({
    // 用注册过的服务商（credential.mode='ref'），才会真的去解析凭证、把异常抛回 refreshBalance
    selection: () => ({ provider: 'commandcode' }),
    resolveCredential: async () => {
      throw new Error('凭证服务炸了');
    },
  });
  await refreshBalance(deps);
  assert.deepEqual(written[0], { ok: false, provider: 'unknown', reason: 'fetch-error', message: '凭证服务炸了' });
});

test('账号身份：读不到 package.json 也不炸，locale 固定 zh-CN', () => {
  const meta = clientMetadata('D:/不存在的目录');
  assert.equal(meta.version, '0.0.0');
  assert.equal(meta.locale, 'zh-CN');
  assert.equal(meta.timezoneOffsetSeconds, -new Date().getTimezoneOffset() * 60);
});
