/**
 * DSH 账号余额的解析（balance/providers/deepseek-account.ts 的 parseAccountBalance）：
 * 纯函数，直接喂账号服务快照。两条硬口径：**没钱包就报错、绝不显示 ¥0.00**；
 * **多币种各出一条**，选哪个显示交给展示层。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseAccountBalance } from './deepseek-account';
import type { BalanceSuccess, MoneyBalance } from '../types';

const moneyOf = (r: BalanceSuccess): MoneyBalance => r.data as MoneyBalance;
type RawWallet = { currency?: unknown; balance?: unknown };
const ready = (value: unknown[], bonusWallets?: unknown[]) => ({
  status: 'ready' as const,
  value: value as RawWallet[],
  bonusWallets: bonusWallets as RawWallet[] | undefined,
});
const wallet = (currency: unknown, balance: unknown) => ({ currency, balance });

describe('账号余额：取不到就报错（绝不伪造 0）', () => {
  it('没登录（null）与查询失败分别说清楚', () => {
    assert.throws(() => parseAccountBalance(null, 'deepseek-account'), /账号未登录/);
    assert.throws(
      () => parseAccountBalance({ status: 'failed' }, 'deepseek-account'),
      /账号余额查询失败/,
    );
  });

  it('充值钱包为空（只送不充的新号）→ 报错，不显示 ¥0.00', () => {
    assert.throws(() => parseAccountBalance(ready([]), 'deepseek-account'), /没有充值钱包余额/);
    assert.throws(
      () => parseAccountBalance({ status: 'ready', value: 'x' as unknown as [] }, 'deepseek-account'),
      /没有充值钱包余额/,
    );
  });

  it('钱包结构非法（全是标量）也要报错', () => {
    assert.throws(() => parseAccountBalance(ready(['x', 1]), 'deepseek-account'), /钱包结构非法/);
  });
});

describe('账号余额：单币种口径', () => {
  it('total = 赠送 + 充值，并带上该币种的档位基准', () => {
    const r = parseAccountBalance(ready([wallet('CNY', '9.99')], [wallet('CNY', '1.00')]), 'deepseek-account');
    assert.equal(r.ok, true);
    assert.equal(r.shape, 'money');
    const [cny] = moneyOf(r).wallets;
    assert.equal(cny.currency, 'CNY');
    assert.equal(cny.toppedUp, '9.99');
    assert.equal(cny.granted, '1.00');
    assert.equal(cny.total, '10.99');
    assert.equal(cny.fullBalance, '20');
  });

  it('没有赠送钱包时 granted 是 0.00（键在，值不为空）', () => {
    const r = parseAccountBalance(ready([wallet('CNY', '5')]), 'deepseek-account');
    const [cny] = moneyOf(r).wallets;
    assert.equal(cny.granted, '0.00');
    assert.equal(cny.total, '5.00');
  });

  it('币种缺失按 CNY 读；没有基准的币种不带 fullBalance 键', () => {
    const noCurrency = parseAccountBalance(ready([wallet(undefined, '1')]), 'deepseek-account');
    assert.equal(moneyOf(noCurrency).wallets[0].currency, 'CNY');
    const eur = parseAccountBalance(ready([wallet('EUR', '3')]), 'deepseek-account');
    assert.equal(moneyOf(eur).wallets[0].fullBalance, undefined);
  });

  it('同币种多钱包累加（不丢钱）', () => {
    const r = parseAccountBalance(ready([wallet('CNY', '0.1'), wallet('CNY', '0.2')]), 'deepseek-account');
    assert.equal(moneyOf(r).wallets.length, 1);
    assert.equal(moneyOf(r).wallets[0].toppedUp, '0.30');
  });

  it('金额非法一律抛错（不伪造 0）', () => {
    assert.throws(() => parseAccountBalance(ready([wallet('CNY', 'abc')]), 'deepseek-account'), /账号余额金额非法 balance/);
  });
});

describe('账号余额：多币种', () => {
  it('CNY / USD 各出一条，基准各按自己的', () => {
    const r = parseAccountBalance(
      ready([wallet('USD', '2'), wallet('CNY', '8')], [wallet('USD', '1')]),
      'deepseek-account',
    );
    const wallets = moneyOf(r).wallets;
    assert.deepEqual(wallets.map((w) => w.currency), ['USD', 'CNY']);
    assert.equal(wallets[0].total, '3.00');
    assert.equal(wallets[0].fullBalance, '5');
    assert.equal(wallets[1].fullBalance, '20');
  });

  it('只在赠送钱包里出现的币种也补一条（充值记 0.00）', () => {
    const r = parseAccountBalance(ready([wallet('CNY', '1')], [wallet('USD', '2')]), 'deepseek-account');
    const usd = moneyOf(r).wallets.find((w) => w.currency === 'USD');
    assert.ok(usd);
    assert.equal(usd.toppedUp, '0.00');
    assert.equal(usd.granted, '2.00');
    assert.equal(usd.total, '2.00');
  });

  it('赠送钱包没有合法币种就跳过（无法归属，不硬配）', () => {
    const r = parseAccountBalance(ready([wallet('CNY', '1')], [wallet(undefined, '5'), 'junk']), 'deepseek-account');
    assert.equal(moneyOf(r).wallets.length, 1);
    assert.equal(moneyOf(r).wallets[0].granted, '0.00');
  });

  it('顺带带出峰谷档位（取数时刻算好）', () => {
    const r = parseAccountBalance(ready([wallet('CNY', '1')]), 'deepseek-account');
    assert.ok(moneyOf(r).tier === 'peak' || moneyOf(r).tier === 'idle');
  });
});
