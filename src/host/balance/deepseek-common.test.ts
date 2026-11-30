/**
 * DeepSeek 两条路由共用的业务口径（balance/deepseek-common.ts）：档位基准按币种、峰谷按北京时间。
 * 档位算错的症状是「半夜动画显示高峰」或「周末显示高峰」——用户一刷新就看见。
 * 时间一律按 Asia/Shanghai 判，所以用带 +08:00 的 ISO 传进去，跟跑测试的机器时区无关。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEEPSEEK_FULL_BALANCE, deepseekFullBalance, deepseekPricingTier } from './deepseek-common';

const at = (iso: string) => deepseekPricingTier(new Date(iso));

describe('DeepSeek 档位基准', () => {
  it('人民币 20、美元 5，别的币种没有基准（不替它猜）', () => {
    assert.deepEqual(DEEPSEEK_FULL_BALANCE, { CNY: '20', USD: '5' });
    assert.equal(deepseekFullBalance('CNY'), '20');
    assert.equal(deepseekFullBalance('USD'), '5');
    assert.equal(deepseekFullBalance('EUR'), undefined);
  });
});

describe('DeepSeek 峰谷（北京时间）', () => {
  it('工作日两个高峰段：9:00–12:00、14:00–18:00', () => {
    assert.equal(at('2026-11-26T09:00:00+08:00'), 'peak');
    assert.equal(at('2026-11-26T11:59:00+08:00'), 'peak');
    assert.equal(at('2026-11-26T14:00:00+08:00'), 'peak');
    assert.equal(at('2026-11-26T17:59:00+08:00'), 'peak');
  });

  it('午休、傍晚与凌晨都算低谷（边界取闭开区间）', () => {
    assert.equal(at('2026-11-26T08:59:00+08:00'), 'idle');
    assert.equal(at('2026-11-26T12:00:00+08:00'), 'idle');
    assert.equal(at('2026-11-26T18:00:00+08:00'), 'idle');
    assert.equal(at('2026-11-26T03:00:00+08:00'), 'idle');
  });

  it('周末全天低谷（2026-11-28 是周六）', () => {
    assert.equal(at('2026-11-28T10:00:00+08:00'), 'idle');
    assert.equal(at('2026-11-29T15:00:00+08:00'), 'idle');
  });

  it('按北京时间判，不按机器时区：UTC 02:30 = 北京 10:30 → 高峰', () => {
    assert.equal(at('2026-11-26T02:30:00Z'), 'peak');
  });

  it('午夜用 h23 格式化，不会变成 24:00 而被误判成高峰', () => {
    assert.equal(at('2026-11-26T16:00:00Z'), 'idle');
  });
});
