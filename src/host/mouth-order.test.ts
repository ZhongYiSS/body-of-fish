/**
 * 气泡与提示的先后（哥哥 11-20 m30910）：
 * 1) 碎碎念（1 级）不许盖掉陪伴 / 一眼看刚写的那句，也不许把正在念的话掐掉；
 * 2) 【在说】要等声音真的起来才挂 —— 原来在合成前就挂，看起来像「提示先冒、声音后到」。
 *
 * 这一份是结构契约（读源码），因为这两条都靠「谁先谁后」，行为测试抓不稳。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

/** 占位权搬去 say/bubble.ts */
const bubbleCode = readFileSync(join(import.meta.dirname, 'say', 'bubble.ts'), 'utf8').split('\r\n').join('\n');
/** 碎碎念出话在 whisper/publish.ts（模块化第 28 步），让位那条要读那边 */
const whisperCode = readFileSync(join(import.meta.dirname, 'whisper', 'publish.ts'), 'utf8').split('\r\n').join('\n');
/** 念一段话的顺序搬去 say/loop.ts（模块化第 50 步）：【在说】的先后要看那边 */
const loopCode = readFileSync(join(import.meta.dirname, 'say', 'loop.ts'), 'utf8').split('\r\n').join('\n');

test('碎碎念让位：写气泡前先看占位权', () => {
  assert.ok(bubbleCode.includes('let guard'), '没有 guard');
  assert.ok(bubbleCode.includes('skip-now'), '低级别被挡时要有 skip-now 日志');
  // 判据：level < 2 且占位权没过期且对方级别更高 → 直接 return
  const at = bubbleCode.indexOf('writeSayNow(petId, payload, level = 1)');
  assert.ok(at > 0);
  const body = bubbleCode.slice(at, at + 700);
  assert.match(body, /level < 2/u);
  assert.match(body, /guard !== null/u);
  assert.match(body, /guard\.level > level/u);
  assert.match(body, /return;/u);
});

test('碎碎念不再掐话：嘴忙时整条跳过，不推 epoch', () => {
  const at = whisperCode.indexOf('export function publishWhisper(');
  assert.ok(at > 0);
  const body = whisperCode.slice(at);
  const guard = body.indexOf('if (deps.speakBusy())');
  const bump = body.indexOf('deps.bumpEpoch()');
  assert.ok(guard > 0, '碎碎念入口没有 speakBusy 守卫');
  assert.ok(bump > guard, 'bumpEpoch 必须在 speakBusy 守卫之后（否则先掐后判）');
  assert.match(body, /reason: 'mouth-busy'/u);
});

test('【在说】挂在声音起来那一刻，不在合成前', () => {
  // 旧位置（念话入口）不许再有
  const head = loopCode.indexOf('const inner = async (');
  const headBody = loopCode.slice(head, loopCode.indexOf('const show = (): void => {', head));
  assert.ok(!headBody.includes("pushHint('say'"), '念话开头还在挂【在说】');

  // 新位置：show() 里，紧跟在认领气泡之后
  const showAt = loopCode.indexOf('const show = (): void => {');
  assert.ok(showAt > 0);
  const showBody = loopCode.slice(showAt, showAt + 1_200);
  const ownerAt = showBody.indexOf('deps.claimOwner(petId, source);');
  const hintAt = showBody.indexOf('deps.showHint(line);');
  assert.ok(ownerAt > 0, 'show() 里找不到 bubbleOwner');
  assert.ok(hintAt > ownerAt, '【在说】必须在 bubbleOwner 之后（= 播起来了）');
});