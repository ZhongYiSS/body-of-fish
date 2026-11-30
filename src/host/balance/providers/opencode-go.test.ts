/**
 * OpenCode Go 的取数（balance/providers/opencode-go.ts）：接口保证三个窗口都在，
 * 所以三窗与三个重置时间全是必填——缺一个就说明响应形态变了，必须报错而不是留空。
 * 满额度（12 / 30 / 60 USD）是本服务商的业务常量，跟着数据带出去。
 */
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { opencodeGo } from './opencode-go';
import type { BalanceSuccess, WindowsUsage } from '../types';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });
const win = (r: BalanceSuccess): WindowsUsage => r.data as WindowsUsage;

const stub = (body: unknown, status = 200) => {
  globalThis.fetch = (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
};

const usage = {
  rolling: { percent: 25, resetsAt: '2026-11-26T10:00:00.000Z' },
  weekly: { percent: 50, resetsAt: '2026-12-01T00:00:00.000Z' },
  monthly: { percent: 75, resetsAt: '2026-12-20T00:00:00.000Z' },
};

describe('OpenCode Go：取数', () => {
  it('三窗百分比原样带出，满额度是业务常量 12/30/60，滚动窗叫 5h', async () => {
    stub({ usage });
    const r = await opencodeGo.fetch({ provider: 'opencode-go', key: 'K' } as never);
    assert.equal(r.shape, 'windows');
    const d = win(r);
    assert.equal(d.rolling, 25);
    assert.equal(d.weekly, 50);
    assert.equal(d.monthly, 75);
    assert.equal(d.rollingCapUsd, 12);
    assert.equal(d.weeklyCapUsd, 30);
    assert.equal(d.monthlyCapUsd, 60);
    assert.equal(d.rollingLabel, '5h');
    assert.equal(d.rollingResetsAt, usage.rolling.resetsAt);
  });

  it('HTTP 非 2xx 抛错，带上状态码', async () => {
    stub({}, 500);
    await assert.rejects(() => opencodeGo.fetch({ provider: 'opencode-go', key: 'K' } as never), /HTTP 500/);
  });

  it('响应里没有 usage / 三个窗口缺一个 → 抛错（形态变了不能静默）', async () => {
    stub({});
    await assert.rejects(() => opencodeGo.fetch({ provider: 'opencode-go', key: 'K' } as never), /缺少 usage/);
    stub({ usage: { rolling: usage.rolling, weekly: usage.weekly } });
    await assert.rejects(() => opencodeGo.fetch({ provider: 'opencode-go', key: 'K' } as never), /缺少窗口/);
  });

  it('百分比不是数字 / 重置时间不是字符串 → 指出是哪个字段', async () => {
    stub({ usage: { ...usage, rolling: { percent: 'abc', resetsAt: usage.rolling.resetsAt } } });
    await assert.rejects(() => opencodeGo.fetch({ provider: 'opencode-go', key: 'K' } as never), /rolling\.percent/);
    stub({ usage: { ...usage, weekly: { percent: 1, resetsAt: 0 } } });
    await assert.rejects(() => opencodeGo.fetch({ provider: 'opencode-go', key: 'K' } as never), /weekly\.resetsAt/);
  });
});
