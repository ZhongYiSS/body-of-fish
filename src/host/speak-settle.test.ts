/**
 * 「任务离队必须兑现 Promise」契约测试（11-16 体检 B1 的防复发）。
 *
 * 背景：嗓子那里每个排队任务都是一个 `new Promise`，resolve 存在收件表里。
 * 只要有一条「把任务丢掉」的路忘了 resolve，`await sayWithVoice(...)` / `await centerSay(...)` /
 * `await speakOnce()` 就永远不会回来 —— 表现出来就是桥的 `POST /say` 不回包、菜单点了没反应。
 *
 * 【11-26 模块化第二步】排队 / 排队老化 / 插队 / 打断这套状态机搬去了 `say/pump.ts`，
 * 所以规矩也跟着搬：**只有泵里的 drop() 能删收件表并兑现**，宿主之外一律不许自己管队列。
 * 这类错误编译器看不出来（删 Map 是合法操作），只能靠读源码断言。用 node:test，不引第三方依赖。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const host = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');
const pump = readFileSync(fileURLToPath(new URL('./say/pump.ts', import.meta.url)), 'utf8');
// 11-26 第六步：对话那一轮的 ear 状态搬去了 mind/chat.ts
const chat = readFileSync(fileURLToPath(new URL('./mind/chat.ts', import.meta.url)), 'utf8');
// 11-26 第 43 步：陪伴那句「等出声再写」的状态机搬去了 voice/late.ts
const late = readFileSync(fileURLToPath(new URL('./voice/late.ts', import.meta.url)), 'utf8');
// 11-26 第 46 步：陪伴那一拍的接线（记账 / 出声 / 播放）搬去了 companion/wire.ts
const wire = readFileSync(fileURLToPath(new URL('./companion/wire.ts', import.meta.url)), 'utf8');
// 11-26 第 51 步：开念 / 保底闸 / 打断 / clip 气泡搬去了 say/center.ts
const center = readFileSync(fileURLToPath(new URL('./say/center.ts', import.meta.url)), 'utf8');

/** 数一数某个串出现几次 */
const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

/** 去掉注释行（注释里照样会出现 delete 这种字样，不能算代码） */
const codeOnly = (source: string): string =>
  source
    .split('\n')
    .filter((line) => {
      const t = line.trim();
      return !(t.startsWith('*') || t.startsWith('//') || t.startsWith('/*'));
    })
    .join('\n');

const hostCode = codeOnly(host);
const pumpCode = codeOnly(pump);

describe('嗓子：任务离队都要兑现 Promise（规矩在 say/pump.ts）', () => {
  test('收件表只在 drop 里删', () => {
    assert.equal(
      count(pumpCode, 'entries.delete('),
      2,
      '除了 drop() 和「轮到它」那一处，别处不许删收件表 —— 被删的那个 await 可能永远挂着',
    );
  });

  test('drop() 删表之后真的 settle', () => {
    const start = pumpCode.indexOf('const drop = (');
    assert.ok(start >= 0, 'drop() 不见了');
    const body = pumpCode.slice(start, start + 400);
    assert.match(body, /entries\.delete\(/, 'drop 没删表');
    assert.match(body, /settle\(entry, outcome\)/, 'drop 没兑现 Promise —— 这正是 B1 那个 bug');
  });

  test('四条丢弃路径（过期 / 顶掉 / 队列满 / 打断）都会兑现', () => {
    for (const reason of ["'expired'", "'replaced'", "'queue-full'"]) {
      assert.ok(pumpCode.includes(reason), `少了 ${reason} 这个丢弃原因`);
    }
    const clearStart = pumpCode.indexOf('clear(outcome: SpeakOutcome): number {');
    assert.ok(clearStart >= 0, 'clear() 不见了');
    const body = pumpCode.slice(clearStart, clearStart + 500);
    assert.match(body, /for \(const job of pending\) drop\(/, 'clear 没兑现排队的那些');
    assert.match(body, /settle\(current, outcome\)/, 'clear 没兑现正在念的那条');
  });

  test('宿主不再自己管队列，打断走泵的 clear', () => {
    for (const gone of ['speakQueue', 'speakSpecs', 'dropSpeakJob', 'takeSpeakSpec', 'pumpSpeak']) {
      assert.ok(!hostCode.includes(gone), `${gone} 还留在 index.ts —— 队列应该已经归 say/pump.ts 了`);
    }
    assert.ok(hostCode.includes('const centerInterrupt = speakCenter.interrupt;'), '打断要接到仲裁中心');
    assert.match(center, /pump\.clear\(\{ ok: false, interrupted: true, message: `interrupted:\$\{reason\}` \}\)/, '打断时没让泵清队列（排队任务会永远挂着）');
  });
});
/**
 * 声音与气泡「同一个起点」契约（11-16 晚，哥哥报「声音和气泡配合不默契」）。
 *
 * 三个硬规矩：
 * ① 陪伴的气泡不能在合成之前就冒 —— 先记账，等音频真的开始由 runSpeakClip 写；
 * ② 陪伴合成失败 = 只会冒字，这时必须把记下的那句话写出来（改时序不能把字弄丢）；
 * ③ 合成慢的那几秒**不要**往主气泡塞「让我想想…」——等待是状态，交给副气泡【在想】（哥哥 m24756）。
 */
describe('声音与气泡：同一个起点', () => {
  test('陪伴的气泡先记账，播放开始才写', () => {
    assert.ok(
      late.includes('pending = image === undefined ? { text } : { text, image };'),
      '陪伴不再记账 —— 气泡又会在合成前冒出来',
    );
    assert.ok(
      wire.includes('deps.late().hold(text, opts?.image);'),
      '陪伴没把这句话交给 late 记账',
    );
    assert.ok(!hostCode.includes('让我想想'), '主气泡里不许再有「让我想想…」占位（等待只走副气泡【在想】）');
    assert.ok(!hostCode.includes('armSayPlaceholder'), '占位定时器整套应该已经删掉');
  });

  test('clip 在播放开始时写气泡（陪伴不再只有声音没有字）', () => {
    assert.ok(center.includes('spec.bubbleText'), 'runClip 没有用 bubbleText 写气泡');
    assert.ok(center.includes('clip-write pet='), 'clip 写气泡没有留痕，出问题查不到');
    assert.match(center, /audioMs \?\?/, 'clip 气泡时长应该优先用 audioMs，别拿 0 算');
  });

  test('陪伴合成失败要把字写出来（不能有改时序后的「连字都没了」）', () => {
    assert.ok(late.includes("reason + ' pet=' + pet + ' chars=' + text.length"), '留痕里没有理由与字数');
    assert.ok(wire.includes("deps.late().fail(deps.late().take(), 'speak-failed');"), '合成失败时没有兜底冒泡');
  });

  test('陪伴 play 把刚说的那句话带进 clip', () => {
    assert.ok(wire.includes('bubbleText: pending.text'), 'play 没把文本传给中心');
    assert.ok(wire.includes('bubbleImage: pending.image'), '表情包没跟着气泡走');
  });

  test('等待反馈只走副气泡，不占主气泡', () => {
    // 哥哥 m24756：主气泡装她说的话，副气泡装她的状态；同一个信息不许有两个出口。
    assert.ok(!hostCode.includes('让我想想'), '主气泡里不该有占位词');
    assert.match(hostCode, /pushHint\('ear', '【在想】', 'task'\)/, '等待由【在想】表达');
    assert.match(chat, /deps\.setEarPhase\('think'\)/, '进入等待时要切状态');
  });
});