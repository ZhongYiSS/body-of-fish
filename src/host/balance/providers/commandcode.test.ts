/**
 * Command Code 的解析（balance/providers/commandcode.ts 的 parseCommandCode）：纯函数，
 * 直接喂三份真实形状的报文。失败口径很硬：必填缺失一律抛错，**绝不伪造 0 余额**。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseCommandCode } from './commandcode';
import type { BalanceSuccess, WindowsUsage } from '../types';

/** 解析结果里 data 是三种形状的联合，这里按事实（shape: 'windows'）收窄一下 */
const win = (r: BalanceSuccess): WindowsUsage => r.data as WindowsUsage;

const credits = (c: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ credits: c, ...extra });
const summary = (totalCost: unknown) => ({ totalCost });

describe('Command Code：必填校验', () => {
  it('没有 credits 段直接抛错', () => {
    assert.throws(() => parseCommandCode({}, {}, summary(1), 'commandcode'), /缺少 credits/);
  });

  it('credits 里三个额度字段全缺 = 认不出形态，抛错（不把分母当 0 算成已用 100%）', () => {
    assert.throws(
      () => parseCommandCode(credits({ other: 1 }), {}, summary(1), 'commandcode'),
      /缺少额度字段/,
    );
  });

  it('usage 里没有 totalCost 抛错，非法数字也抛错', () => {
    assert.throws(() => parseCommandCode(credits({ monthlyCredits: 1 }), {}, {}, 'commandcode'), /缺少 totalCost/);
    assert.throws(
      () => parseCommandCode(credits({ monthlyCredits: 1 }), {}, summary('abc'), 'commandcode'),
      /余额数据非法字段 totalCost/,
    );
  });
});

describe('Command Code：月度百分比', () => {
  it('剩余 = 三份额度之和，月度百分比 = 消耗 /（消耗 + 剩余）', () => {
    const ok = parseCommandCode(
      credits({ monthlyCredits: 10, purchasedCredits: 5, freeCredits: 0 }),
      {},
      summary(15),
      'commandcode',
    );
    assert.equal(ok.ok, true);
    assert.equal(ok.shape, 'windows');
    assert.equal(win(ok).monthly, 50);
    assert.equal(win(ok).monthlyCapUsd, 30);
  });

  it('负额度按 0 读；分母为 0 时百分比 0 且不带满额度键', () => {
    const ok = parseCommandCode(credits({ monthlyCredits: -5, purchasedCredits: 0 }, ), {}, summary(0), 'commandcode');
    assert.equal(win(ok).monthly, 0);
    assert.equal(win(ok).monthlyCapUsd, undefined);
  });

  it('订阅接口只提供月度重置时间；没有就不带这个键', () => {
    const withSub = parseCommandCode(
      credits({ monthlyCredits: 1 }),
      { data: { currentPeriodEnd: '2026-12-01T00:00:00.000Z' } },
      summary(1),
      'commandcode',
    );
    assert.equal(win(withSub).monthlyResetsAt, '2026-12-01T00:00:00.000Z');
    const withoutSub = parseCommandCode(credits({ monthlyCredits: 1 }), {}, summary(1), 'commandcode');
    assert.equal(win(withoutSub).monthlyResetsAt, undefined);
  });
});

describe('Command Code：滚动窗', () => {
  it('limited 为真才出 5h/周窗口，并且带上「5h」这个展示名', () => {
    const ok = parseCommandCode(
      credits({ monthlyCredits: 1 }, {
        windowLimits: {
          limited: true,
          fiveHour: { used: 1, cap: 4, resetAt: '2026-11-26T10:00:00.000Z' },
          weekly: { used: 3, cap: 6 },
        },
      }),
      {},
      summary(1),
      'commandcode',
    );
    assert.equal(win(ok).rolling, 25);
    assert.equal(win(ok).rollingCapUsd, 4);
    assert.equal(win(ok).rollingLabel, '5h');
    assert.equal(win(ok).rollingResetsAt, '2026-11-26T10:00:00.000Z');
    assert.equal(win(ok).weekly, 50);
    assert.equal(win(ok).weeklyCapUsd, 6);
  });

  it('windowLimits 嵌在 credits 里也认（兼容变体）', () => {
    const ok = parseCommandCode(
      credits({ monthlyCredits: 1, windowLimits: { limited: true, fiveHour: { used: 2, cap: 8 } } }),
      {},
      summary(1),
      'commandcode',
    );
    assert.equal(win(ok).rolling, 25);
  });

  it('limited 不为真（或不限额窗口形态不认识）就不出这些字段', () => {
    const off = parseCommandCode(
      credits({ monthlyCredits: 1 }, { windowLimits: { limited: false, fiveHour: { used: 1, cap: 2 } } }),
      {},
      summary(1),
      'commandcode',
    );
    assert.equal(win(off).rolling, undefined);
    assert.equal(win(off).rollingLabel, undefined);
    const bad = parseCommandCode(
      credits({ monthlyCredits: 1 }, { windowLimits: { limited: true, fiveHour: { used: 1 } } }),
      {},
      summary(1),
      'commandcode',
    );
    assert.equal(win(bad).rolling, undefined);
  });
});
