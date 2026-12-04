/**
 * 「【在看】」这只灯的时间线（哥哥 11-20 m31853）。
 *
 * 他看到的：按一眼看之后要等一会儿才冒【在看】，而且一闪就没了。
 * 根因：灯挂在 `thinkOnScreen`（截屏 + 识图都做完、只剩生成那 1~2 秒）上，
 * 而整轮是 4~5 秒 —— 亮得晚、灭得早。
 *
 * 这一份是结构契约（读源码）：先后关系靠行为测试抓不稳。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const code = readFileSync(join(import.meta.dirname, 'index.ts'), 'utf8').split('\r\n').join('\n');
// 【11-26 模块化第 2 步】一眼看的主体搬去 see/look.ts，顺序契约跟着它走
const lookCode = readFileSync(join(import.meta.dirname, 'see', 'look.ts'), 'utf8').split('\r\n').join('\n');
// 【11-26 模块化第 50 步】念一段话的顺序搬去 say/loop.ts：气泡/灯的先后看那边
const loopCode = readFileSync(join(import.meta.dirname, 'say', 'loop.ts'), 'utf8').split('\r\n').join('\n');

test('【在看】在「按下那一刻」亮：一眼看进门就点灯，早于截屏/识图', () => {
  const at = code.indexOf('const lookOnce = async (');
  assert.ok(at > 0, '找不到 lookOnce');
  const body = code.slice(at, code.indexOf('const sayOnce = async (', at));
  const lampAt = body.indexOf('watchOn()');
  assert.ok(lampAt > 0, 'lookOnce 里没有点【在看】');
  assert.ok(body.includes('runLook({'), '一眼看的主体要落在 see/look.ts');
  const beginAt = lookCode.indexOf('deps.onBegin();');
  const shotAt = lookCode.indexOf('await deps.capture();');
  const eyesAt = lookCode.indexOf('deps.eyesLook(');
  assert.ok(beginAt > 0 && shotAt > 0 && eyesAt > 0, '找不到点灯 / 截屏 / 识图');
  assert.ok(beginAt < shotAt, '灯要在截屏之前亮（截屏要 0.5 秒）');
  assert.ok(beginAt < eyesAt, '灯要在识图之前亮（识图 2~5 秒，这是「等太久」的主因）');
  // 所有出口都要灭灯：runLook 的 finally 调 onEnd，宿主把它接到 watchOff(自己的租约)
  assert.ok(/finally \{[\s\S]{0,200}deps\.onEnd\(\);/u.test(lookCode), 'runLook 缺 finally 收灯');
  assert.ok(body.includes('watchOff(token)'), 'onEnd 里要收自己那枚 watch 租约');
});

test('灯只由一处点亮：thinkOnScreen 不再自己点（否则同一件事亮两盏）', () => {
  const at = code.indexOf('const thinkOnScreen = async <T>(');
  assert.ok(at > 0);
  const body = code.slice(at, at + 900);
  assert.ok(!body.includes('pushHint('), 'thinkOnScreen 里不该再点灯');
  assert.ok(body.includes('mind.begin('), 'thinkOnScreen 仍要登记并发的想');
  assert.equal(code.includes('thinkScreen'), false, 'thinkScreen 这盏已并进 watch，不该再出现');
});

test('她开口只挂【在说】，【在看】归自己的租约收', () => {
  const showAt = loopCode.indexOf('const show = (): void => {');
  assert.ok(showAt > 0, 'say/loop.ts 里找不到 show()');
  const showBody = loopCode.slice(showAt, showAt + 1_400);
  const ownerAt = showBody.indexOf('deps.claimOwner(petId, source);');
  const hintAt = showBody.indexOf('deps.showHint(line);');
  assert.ok(ownerAt > 0, 'show() 里要先认领气泡');
  assert.ok(hintAt > ownerAt, '挂「在说」要在「真的开始播」之后');
  // 【在看】不再由说话链路代收：它有自己的租约，谁点谁收
  assert.ok(!code.includes("dropHint('watch');"), 'showHint 里不再替 watch 收灯');
  assert.ok(!code.includes('watchOwners'), '灯主集合已经拆成租约');
  assert.ok(code.includes("pushHint('say', '【在说】', 'task');"), 'showHint 里要挂 say');
});