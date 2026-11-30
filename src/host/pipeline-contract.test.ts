/**
 * 结构契约测试（待办第 6 条，文档 9.11）。
 *
 * 这一份不测行为，只钉「谁许碰哪片叶子」——因为这类规矩一旦破，表现是「偶尔两个气泡打架」
 * 或者「她说了两句」，很难从行为测试里定位。改代码时如果故意要破，得连这里一起改，
 * 那就等于被迫想一遍。
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const here = import.meta.dirname;
const indexCode = readFileSync(join(here, 'index.ts'), 'utf8').split('\r\n').join('\n');
/** 念一段话的顺序搬去 say/loop.ts（模块化第 50 步）：播放出口两边一起数 */
const loopCode = readFileSync(join(here, 'say', 'loop.ts'), 'utf8').split('\r\n').join('\n');
// 【11-26 模块化第 51 步】仲裁中心搬去 say/center.ts：开念 / 保底闸 / 打断 / 换卷都在那边
const centerCode = readFileSync(join(here, 'say', 'center.ts'), 'utf8').split('\r\n').join('\n');
/** 气泡叶子写者搬去 core/say-bubble.ts，宿主策略搬去 say/bubble.ts */
const storeCode = readFileSync(join(here, 'core', 'say-bubble.ts'), 'utf8').split('\r\n').join('\n');
const bubbleCode = readFileSync(join(here, 'say', 'bubble.ts'), 'utf8').split('\r\n').join('\n');

/** 取一个箭头函数的函数体：从签名往后找第一个 `=> {`，再配平花括号。 */
function bodyOf(code: string, signature: string): string {
  const at = code.indexOf(signature);
  assert.ok(at >= 0, `没找到 ${signature}`);
  const arrow = code.indexOf('=> {', at);
  assert.ok(arrow > 0, `${signature} 不是箭头函数？`);
  const open = arrow + 3;
  let depth = 0;
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}') {
      depth -= 1;
      if (depth === 0) return code.slice(open, i + 1);
    }
  }
  throw new Error(`${signature} 的函数体没闭合`);
}

test('主气泡：唯一写者在 core/say-bubble.ts，宿主只留策略', () => {
  const indexHits = [...indexCode.matchAll(/writePet\([^)]*'say'/gu)];
  assert.equal(indexHits.length, 0, `index.ts 不许再直接写 say 叶子，实际 ${indexHits.length}`);

  const storeHits = [...storeCode.matchAll(/deps\.writePet\([^)]*'say'/gu)];
  assert.equal(storeHits.length, 2, `core/say-bubble.ts 只许写/收两处，实际 ${storeHits.length}`);
  assert.match(storeCode, /deps\.writePet\(petId, 'say', payload\)/u);
  assert.match(storeCode, /deps\.writePet\(petId, 'say', \{ clear: true \}\)/u);

  assert.match(bubbleCode, /if \(deps\.earPhaseNow\(\) === 'listen'\) \{/u);
  assert.match(bubbleCode, /deps\.writeSay\(petId, payload as unknown as Record<string, unknown>, 'host\.chat'\)/u);
  assert.match(bubbleCode, /companionSay\(petId,/u);
  assert.match(bubbleCode, /deps\.writeSay\(petId, payload, 'host\.now'\)/u);
  assert.match(bubbleCode, /deps\.clearSay\(petId, 'host\.clear'\)/u);
  assert.match(bubbleCode, /deps\.clearSay\('main', 'host\.ear-clear'\)/u);
});

test('主气泡叶子：全 src/host 只有 core/say-bubble.ts 直写', () => {
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) out.push(full);
    }
    return out;
  };
  const storePath = join('core', 'say-bubble.ts');
  const offenders = walk(here)
    .filter((file) => !file.endsWith(storePath))
    .filter((file) => /writePet\([^)]*'say'/u.test(readFileSync(file, 'utf8')));
  assert.deepEqual(offenders, [], `这些文件还在直写 say 叶子：${offenders.join(', ')}`);
});

test('副气泡：push 的 id 只许这五个，think 只许被 drop', () => {
  const pushed = [...indexCode.matchAll(/pushHint\('([a-z:]+)'/gu)].map((hit) => hit[1]);
  assert.ok(pushed.length > 0, '一个 pushHint 都没有？');
  const allowed = new Set(['ear', 'status', 'say', 'menu', 'watch', 'thinkScreen']);
  for (const id of pushed) assert.ok(allowed.has(id), `不许 push 这个 id：${id}`);
  assert.ok(!pushed.includes('think'), 'think 只是历史遗留的 drop 目标，不许 push');

  const dropped = [...indexCode.matchAll(/dropHint\('([a-z:]+)'/gu)].map((hit) => hit[1]);
  for (const id of dropped) assert.ok(allowed.has(id) || id === 'think', `drop 了一个不认识的 id：${id}`);
});

test('说话：播放只有一处出口（仲裁中心内部）', () => {
  const calls = [...indexCode.matchAll(/await playAudio\(/gu)];
  assert.equal(calls.length, 0, '宿主的 playAudio 只是个注入的播放器，不该再有 await 出口');
  const centerCalls = [...centerCode.matchAll(/await deps\.play\(/gu)];
  assert.equal(centerCalls.length, 1, 'clip 的播放只许在 say/center.ts 里一处');
  const loopCalls = [...loopCode.matchAll(/await deps\.play\(/gu)];
  assert.equal(loopCalls.length, 1, '念一段话只许在 say/loop.ts 里有一处播放');
});

test('pipeline/ 只依赖 types.ts，不回头依赖宿主（类型引用例外）', () => {
  const dir = join(here, 'pipeline');
  const files = readdirSync(dir).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
  for (const name of files) {
    const code = readFileSync(join(dir, name), 'utf8');
    for (const line of code.split('\n')) {
      const hit = /from '([^']+)'/u.exec(line);
      if (hit === null) continue;
      const spec = hit[1];
      if (!spec.startsWith('..')) continue;
      // `import type { … } from '../core/x'` 允许（只借个类型，不借实现）
      assert.ok(line.trimStart().startsWith('import type'), `${name} 反向依赖了宿主：${line.trim()}`);
    }
  }
});

test('每盏任务灯都有 60/90 秒兜底（11-18 自查：加了 thinkScreen 却忘了 TTL）', () => {
  const lampIds = [...indexCode.matchAll(/pushHint\('([A-Za-z]+)', '[^']*', 'task'/gu)].map((m) => m[1]);
  assert.ok(lampIds.length >= 3, '没扫到任务灯 id');
  const from = indexCode.indexOf('const LAMP_TTL_MS');
  const to = indexCode.indexOf('const lampTimer');
  assert.ok(from > 0 && to > from, '没找到 LAMP_TTL_MS 表');
  const table = indexCode.slice(from, to);
  for (const id of new Set(lampIds)) {
    if (id === 'status') continue; // 状态提示一律 event 类，靠自己的 ttlMs
    assert.match(table, new RegExp(`\\b${id}:\\s*\\d`), `灯 ${id} 没在 LAMP_TTL_MS 里，界面可能永久挂着`);
  }
});

test('上下文两边同步（11-18 m27977）：她说出口的话只在开播那一刻写一次卷', () => {
  // 以前是 chatWithPet 整段记一次，陪伴 / 一眼看一句都不记 —— 所以她会重复
  const said = indexCode.split("kind: 'said'").length - 1;
  assert.equal(said, 1, "index.ts 里 kind: 'said' 只该有一处（runSpeakTextInner 的开播回调）");
  assert.ok(indexCode.includes("?.append({ kind: 'said', text: line })"), '逐句写卷要在 show() 里');
  assert.ok(
    !indexCode.includes("sessionStore.append({ kind: 'said', text: generated.text })"),
    'chatWithPet 不许再整段双写',
  );
});

test('上下文两边同步：屏幕想也带记忆块（陪伴 / 一眼看各一处）', () => {
  assert.ok(indexCode.includes("memoryBlockFor('陪伴')"), '陪伴的 system 要带 memoryBlock');
  assert.ok(indexCode.includes("memoryBlockFor('看一眼')"), '一眼看的 system 要带 memoryBlock');
});

test('换卷检查放在仲裁中心（11-18 缺口①）：所有说话路径都要查，不只在聊天里', () => {
  // 原来只有 chatWithPet 说完才查一次 → 只走陪伴 / 一眼看时卷永远不换
  const sites = [...indexCode.matchAll(/rollIfNeeded\(/gu)].length;
  const calls = indexCode.split('sessionRef?.rollIfNeeded()').length - 1;
  assert.equal(sites, 1, `index.ts 里 rollIfNeeded 只该在注入的 roll() 里出现一次（含注释），实际 ${sites}`);
  assert.equal(calls, 1, '宿主把 sessionRef?.rollIfNeeded() 交给仲裁中心兜住所有说话路径');
  assert.ok(centerCode.includes("if (spec.kind === 'say') deps.roll();"), '仲裁中心收尾时要按 say 换卷');
  assert.ok(
    !indexCode.includes('.then(() =>\n        sessionStore.rollIfNeeded()'),
    'chatWithPet 不许再单独查一次（会漏掉陪伴/一眼看）',
  );
  const done = bodyOf(centerCode, 'const done = (outcome: SpeakOutcome)');
  assert.match(done, /if \(spec\.kind === 'say'\) deps\.roll\(\)/u, 'done() 里要按 say 收尾换卷');
});

test('换完卷抽卡片（11-18 缺口②）：转 DSH 的模型也要能攒卡，门槛 2 句', () => {
  // 第 26 步：卡库读写与「换卷记卡」搬去 memory/cards.ts，两条模型路仍在宿主（extractLongTermFacts）
  const cardsCode = readFileSync(join(here, 'memory', 'cards.ts'), 'utf8').split('\r\n').join('\n');
  const remember = bodyOf(cardsCode, 'const remember = async (');
  assert.match(remember, /if \(spoken\.length < 2\) return;/u, '门槛放宽到 2 句');
  assert.ok(
    !remember.includes('!usesOwnModel(found.conf)'),
    '不许再用 usesOwnModel 一刀切（转 DSH 时卡片永远是 0 张）',
  );
  const extract = bodyOf(indexCode, 'const extractLongTermFacts = async (');
  assert.match(extract, /if \(usesOwnModel\(found\.conf\)\)/u, '自己有模型才走网关');
  assert.match(extract, /await generateChat\(\s*ctx,/u, '转 DSH 时借宿主聊天口抽卡');
});
