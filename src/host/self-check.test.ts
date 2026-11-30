import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSelfCheck, type SelfCheckItem } from './self-check.ts';

const item = (key: string, ok: boolean | null): SelfCheckItem => ({ key, label: key, ok, detail: '' });

test('全过：数字对、话是「通了」', () => {
  const report = buildSelfCheck([item('model', true), item('see', true), item('speak', true)]);
  assert.equal(report.ok, true);
  assert.equal(report.pass, 3);
  assert.equal(report.total, 3);
  assert.equal(report.info, 0);
  assert.equal(report.message, '自检 3/3 通了');
});

test('有失败：点出是哪几项没通', () => {
  const report = buildSelfCheck([item('model', true), item('see', false), item('speak', false)]);
  assert.equal(report.ok, false);
  assert.equal(report.pass, 1);
  assert.equal(report.total, 3);
  assert.equal(report.message, '自检 1/3：see、speak没通');
});

test('判不了的项（ok=null）算信息，不算失败', () => {
  const report = buildSelfCheck([item('model', true), item('bridge', null)]);
  assert.equal(report.ok, true);
  assert.equal(report.pass, 1);
  assert.equal(report.total, 1);
  assert.equal(report.info, 1);
  assert.equal(report.message, '自检 1/1 通了（1 项没法判）');
});

test('一项都判不了不算通（免得空表报绿）', () => {
  const report = buildSelfCheck([item('hear', null)]);
  assert.equal(report.ok, false);
  assert.equal(report.pass, 0);
  assert.equal(report.total, 0);
});
