/**
 * 余额服务商注册表（balance/registry.ts）：内置优先、第三方不得顶内置 id、重复 id 抛错、
 * 注销只删自己那一份（迟到的注销不能顶掉后来者）。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_PROVIDERS,
  listBalanceProviders,
  matchBalanceProvider,
  registerBalanceProvider,
} from './registry';
import type { PluginProvider } from './types';

const okResult = (id: string) => ({ ok: true as const, provider: id, shape: 'points' as const, data: { unit: '积分', total: '1' } });

const makePlugin = (id: string): PluginProvider => ({
  id,
  fetch: async (ctx) => okResult(ctx.provider),
});

describe('余额注册表：内置', () => {
  it('内置服务商按编译期顺序登记，id 都能查到、且带凭证规格', () => {
    const ids = BUILTIN_PROVIDERS.map((p) => p.id);
    assert.deepEqual(ids, ['opencode-go', 'commandcode', 'deepseek-official', 'deepseek-account']);
    const found = matchBalanceProvider('commandcode');
    assert.ok(found !== undefined);
    assert.ok('credential' in found);
  });

  it('没登记过的 id → undefined（调用方据此回 unsupported）', () => {
    assert.equal(matchBalanceProvider('nope-not-registered'), undefined);
  });
});

describe('余额注册表：第三方', () => {
  it('注册后能查到、出现在清单里；注销后消失', () => {
    const dispose = registerBalanceProvider(makePlugin('test-third'));
    try {
      assert.equal(matchBalanceProvider('test-third')?.id, 'test-third');
      assert.deepEqual(listBalanceProviders().external, ['test-third']);
    } finally {
      dispose();
    }
    assert.equal(matchBalanceProvider('test-third'), undefined);
    assert.deepEqual(listBalanceProviders().external, []);
  });

  it('不能占内置 id', () => {
    assert.throws(() => registerBalanceProvider(makePlugin('commandcode')), /不能覆盖内置服务商/);
  });

  it('同一个 id 不许注册两次（重复注册抛错，且原来那份还在）', () => {
    const dispose = registerBalanceProvider(makePlugin('test-dup'));
    try {
      assert.throws(() => registerBalanceProvider(makePlugin('test-dup')), /已被注册/);
      assert.equal(matchBalanceProvider('test-dup')?.id, 'test-dup');
    } finally {
      dispose();
    }
  });

  it('定义不合法时抛 TypeError：不是对象 / id 空 / fetch 不是函数', () => {
    assert.throws(() => registerBalanceProvider(null as unknown as PluginProvider), /必须是对象/);
    assert.throws(() => registerBalanceProvider({ id: '', fetch: async () => okResult('') }), /非空字符串/);
    assert.throws(() => registerBalanceProvider({ id: 'x', fetch: 1 } as unknown as PluginProvider), /fetch 必须是函数/);
  });

  it('迟到的注销不会顶掉后来者（旧 dispose 只删自己那一份）', () => {
    const disposeA = registerBalanceProvider(makePlugin('test-late'));
    disposeA();
    const disposeB = registerBalanceProvider(makePlugin('test-late'));
    try {
      disposeA(); // 迟到的第二次：登记的不是 A 了，不许删
      assert.equal(matchBalanceProvider('test-late')?.id, 'test-late');
    } finally {
      disposeB();
    }
    assert.equal(matchBalanceProvider('test-late'), undefined);
  });

  it('清单每次返回新数组：改返回值不影响注册表', () => {
    const dispose = registerBalanceProvider(makePlugin('test-list'));
    try {
      const snapshot = listBalanceProviders();
      snapshot.external.push('fake');
      snapshot.builtin.length = 0;
      assert.deepEqual(listBalanceProviders().external, ['test-list']);
      assert.equal(listBalanceProviders().builtin.length, 4);
    } finally {
      dispose();
    }
  });
});
