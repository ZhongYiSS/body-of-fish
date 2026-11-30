/**
 * DeepSeek 官方路由的取数（balance/providers/deepseek-official.ts）：三个金额原样透传，
 * **不自己按 granted + topped_up 重算**（官方给的数字更可信）；余额按币种分条搬出去。
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deepseekOfficial } from './deepseek-official';
import type { BalanceSuccess, MoneyBalance } from '../types';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const moneyOf = (r: BalanceSuccess): MoneyBalance => r.data as MoneyBalance;
const stub = (body: unknown, status = 200) => {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
};
const call = () => deepseekOfficial.fetch({ provider: 'deepseek-official', key: 'K' } as never);
const info = (currency: string, total: string, granted: string, topped: string) => ({
  currency,
  total_balance: total,
  granted_balance: granted,
  topped_up_balance: topped,
});

describe('DeepSeek 官方：取数', () => {
  it('金额原样透传，不被重算；两个币种各一条', async () => {
    stub({ balance_infos: [info('CNY', '18.00', '2.00', '16.00'), info('USD', '4.00', '1.00', '3.00')] });
    const r = await call();
    assert.equal(r.shape, 'money');
    const wallets = moneyOf(r).wallets;
    assert.equal(wallets.length, 2);
    assert.deepEqual(wallets[0], { currency: 'CNY', total: '18.00', granted: '2.00', toppedUp: '16.00', fullBalance: '20' });
    assert.equal(wallets[1].fullBalance, '5');
  });

  it('没有档位基准的币种不带 fullBalance 键', async () => {
    stub({ balance_infos: [info('EUR', '1.00', '0.00', '1.00')] });
    const r = await call();
    assert.equal(moneyOf(r).wallets[0].fullBalance, undefined);
  });

  it('缺 balance_infos / 空数组 → 抛错', async () => {
    stub({});
    await assert.rejects(call, /缺少 balance_infos/);
    stub({ balance_infos: [] });
    await assert.rejects(call, /缺少 balance_infos/);
  });

  it('字段非法时点名是哪个字段（不伪造 0）', async () => {
    stub({ balance_infos: [{ total_balance: '1', granted_balance: '0', topped_up_balance: '1' }] });
    await assert.rejects(call, /currency/);
    stub({ balance_infos: [{ currency: 'CNY', granted_balance: '0', topped_up_balance: '1' }] });
    await assert.rejects(call, /total_balance/);
  });

  it('HTTP 非 2xx 抛错并带状态码', async () => {
    stub({}, 502);
    await assert.rejects(call, /HTTP 502/);
  });
});
