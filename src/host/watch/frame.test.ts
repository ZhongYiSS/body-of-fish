import test from 'node:test';
import assert from 'node:assert/strict';
import { createWatchMemo } from './memo';
import { createWatchGate } from './gate';
import { createWatchFrame, sayKeyOf, SAME_SAY_GAP_MS } from './frame';
import { emptyScene } from '../game-talk';
import type { WatchSheetMeta } from '../watch-mode';

const meta = (extra: Partial<WatchSheetMeta> = {}): WatchSheetMeta => ({
  reason: 'cut',
  kind: 'single',
  cropped: false,
  offsetsSec: [0],
  index: 1,
  score: 42,
  shotAtMs: 1_000,
  ...extra,
});

const memoOf = () =>
  createWatchMemo({
    scenePath: '/tmp/scene.json',
    sceneDir: '/tmp',
    noteTtlMs: 60 * 60 * 1000,
    readText: async () => '',
    writeText: async () => {},
    mkdirp: async () => {},
  });

interface Harness {
  prompts: string[];
  images: Buffer[];
  trace: string[];
  logs: Record<string, unknown>[];
  said: string[];
  hints: number;
  dropsHint: number;
  screens: { at: number; app: string; title: string; note: string }[];
}

const harness = (opts: {
  eyesReady?: boolean;
  prepThrows?: boolean;
  reply?: string | (() => string);
  now?: () => number;
  grid?: { image: Buffer; frames: number; ms: number } | null;
  openOutcome?: 'said' | 'gap' | 'bridge' | 'empty';
  memoScene?: ReturnType<typeof emptyScene>;
  onDelta?: (chunk: string, cb: (chunk: string) => void) => void;
  stillText?: string;
  delayLook?: Promise<void>;
} = {}) => {
  const trace: string[] = [];
  const prompts: string[] = [];
  const images: Buffer[] = [];
  const logs: Record<string, unknown>[] = [];
  const said: string[] = [];
  const screens: { at: number; app: string; title: string; note: string }[] = [];
  const memo = memoOf();
  memo.setScene(opts.memoScene ?? emptyScene());
  let hints = 0;
  let dropsHint = 0;
  const gate = createWatchGate({
    gapMs: () => 45_000,
    fallbackMs: () => 180_000,
    handoff: async () => false,
    say: (text) => { said.push(text); },
    trace: (line) => { trace.push(line); },
    now: () => (opts.now ? opts.now() : 10_000),
  });
  const frame = createWatchFrame({
    trace: (line) => { trace.push(line); },
    hint: () => { hints += 1; },
    dropHint: () => { dropsHint += 1; },
    eyes: () => ({ ready: opts.eyesReady !== false, reason: { message: '没配 key' } }),
    prepare: async () => {
      if (opts.prepThrows === true) throw new Error('读前台挂了');
      return {
        fg: { title: '记事本 - 未命名', exe: 'notepad.exe', url: '', idleMs: 3_000, rect: { x: 0, y: 0, w: 800, h: 600 }, screen: { w: 1920, h: 1080 } } as never,
        window: null,
        title: '',
        winLine: '（整屏，没读到具体窗口）',
        idleMs: 3_000,
        story: null,
      };
    },
    noteLog: (line) => { logs.push({ kind: 'note', line }); },
    memo,
    gate,
    persona: () => '你是汐儿',
    templates: () => ({ prompt: '', detail: '' }),
    rememberFrame: () => {},
    composeGrid: async () => opts.grid ?? null,
    look: async (ask) => {
      prompts.push(ask.prompt);
      images.push(ask.image);
      if (opts.delayLook) await opts.delayLook;
      const text = typeof opts.reply === 'function' ? opts.reply() : (opts.reply ?? '');
      if (opts.onDelta) opts.onDelta(text, ask.onDelta ?? (() => {}));
      return { text };
    },
    still: async () => Buffer.from('still'),
    saveScreen: (entry) => { screens.push(entry); },
    saveSheet: async () => 'sheet.jpg',
    mode: () => 'auto',
    speakEnabled: () => true,
    impNeed: () => 2,
    remember: () => {},
    digest: () => {},
    appendLog: (entry) => { logs.push(entry); },
    now: () => (opts.now ? opts.now() : 10_000),
  });
  const h: Harness = { prompts, images, trace, logs, said, get hints() { return hints; }, get dropsHint() { return dropsHint; }, screens };
  return { frame, memo, gate, h };
};

test('眼睛没就绪：不准备、不挂提示', async () => {
  const { frame, h } = harness({ eyesReady: false });
  await frame.run(Buffer.from('png'), meta());
  assert.equal(h.prompts.length, 0);
  assert.equal(h.hints, 0);
  assert.ok(h.trace.some((line) => line.includes('识图没就绪：没配 key')));
});

test('上一张没跑完就跳过这一张', async () => {
  let release: () => void = () => {};
  const { frame, h } = harness({ delayLook: new Promise<void>((resolve) => { release = resolve; }), reply: '2|1|在看文档' });
  const first = frame.run(Buffer.from('a'), meta());
  await new Promise((resolve) => setTimeout(resolve, 0));
  await frame.run(Buffer.from('b'), meta({ index: 2 }));
  assert.equal(h.prompts.length, 1, '第二张不该真的去识图');
  assert.ok(h.trace.some((line) => line.includes('上一张还没处理完，跳过 #2')));
  release();
  await first;
  assert.equal(frame.busy(), false);
});

test('准备段抛错：忙标复位 + 撤提示，下一张还能进', async () => {
  const { frame, h } = harness({ prepThrows: true });
  await frame.run(Buffer.from('png'), meta());
  assert.equal(frame.busy(), false);
  assert.equal(h.dropsHint, 1);
  assert.ok(h.trace.some((line) => line.includes('取景准备失败：读前台挂了')));
});

test('正常一拍：笔记进档案、日志带 drop=nothing、屏幕流水也写一条', async () => {
  const { frame, memo, h } = harness({ reply: '1|他在看代码\n4|现况：写测试' });
  await frame.run(Buffer.from('png'), meta());
  assert.equal(memo.notes().length, 1);
  assert.match(memo.notes()[0].note, /他在看代码/);
  const entry = h.logs.find((row) => row.said === '') as Record<string, unknown>;
  assert.equal(entry.drop, 'nothing');
  assert.equal(h.screens.length, 1);
  assert.equal(h.screens[0].app, 'notepad.exe');
  assert.equal(h.dropsHint, 1);
});

test('流式先到话就先开口，收尾按 said 记账', async () => {
  const chunks = ['1|他在关窗口', '\n3|要说的话：走啦', '\n', '2|2', '\n4|现况：关掉窗口'];
  const reply = chunks.join('');
  const { frame, h } = harness({
    reply,
    onDelta: (text, cb) => { for (const chunk of text.split(/(?<=\n)/)) cb(chunk); },
  });
  await frame.run(Buffer.from('png'), meta());
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(h.said, ['走啦']);
  const entry = h.logs.find((row) => row.said === '走啦');
  assert.ok(entry, '说出口要有 said 那一行日志');
});

test('认不出笔记（note 空）：整拍直接收工，不写日志', async () => {
  const { frame, memo, h } = harness({ reply: '随便一句没有编号的话' });
  await frame.run(Buffer.from('png'), meta());
  assert.equal(memo.notes().length, 0);
  assert.equal(h.logs.filter((row) => 't' in row).length, 0);
  assert.equal(frame.busy(), false);
});

test('她想看细节：拿单张大图再问一次，笔记里带「细看」', async () => {
  const { frame, memo, h } = harness({ reply: '1|画面里有个弹窗\n7|要看细节：弹窗写的什么' });
  await frame.run(Buffer.from('png'), meta({ cropped: true }));
  assert.equal(h.prompts.length, 2, '第二问是细节回看');
  assert.match(memo.notes()[0].note, /（细看：/);
});

test('凑够宫格：用拼图去识图，日志记帧数与耗时', async () => {
  const grid = { image: Buffer.from('grid'), frames: 6, ms: 400 };
  const { frame, h } = harness({ grid, reply: '1|在打游戏' });
  await frame.run(Buffer.from('png'), meta());
  assert.equal(h.images[0], grid.image);
  assert.match(h.prompts[0], /3×2/, '提示词要说明这是拼图');
  const entry = h.logs.find((row) => 'grid' in row) as Record<string, unknown>;
  assert.deepEqual(entry.grid, { frames: 6, ms: 400 });
});

test('池子里的话题说出来：账上标 consumed', async () => {
  const scene = emptyScene();
  const { frame, memo, h } = harness({ reply: '1|还在打这个 BOSS' });
  memo.setScene({ ...scene, topics: [{ key: 'game|boss', text: '这 BOSS 打了三遍了', at: 9_500, imp: 2 }] });
  await frame.run(Buffer.from('png'), meta());
  assert.deepEqual(h.said, ['这 BOSS 打了三遍了']);
  assert.equal(memo.scene().topics[0].consumed, true, '说出口要标消耗');
  assert.equal(frame.busy(), false);
});

test('闸门说太近（gap）：日志照样记一条 drop=gap', async () => {
  const { frame, gate, h } = harness({ reply: '1|他在看代码\n3|说句话' });
  // 先说过一句（同一时刻），这一拍就该被间隔闸挡掉
  assert.equal(await gate.open('早说过一句', ''), 'said');
  await frame.run(Buffer.from('png'), meta());
  await new Promise((resolve) => setTimeout(resolve, 10));
  const entry = h.logs.find((row) => 'drop' in row) as Record<string, unknown>;
  assert.equal(entry.drop, 'gap', '没说出来也要记下为什么');
  assert.equal(entry.said, '');
});


test('sayKeyOf：空屏类归成一个键，别的话去标点后按前 24 字', () => {
  assert.equal(sayKeyOf('屏幕没内容，先不打扰'), 'empty-screen');
  assert.equal(sayKeyOf('屏幕上没什么内容'), 'empty-screen');
  assert.equal(sayKeyOf('桌面一片空白'), 'empty-screen');
  assert.equal(sayKeyOf('桌面空着'), 'empty-screen');
  assert.equal(sayKeyOf('他在改配置。'), sayKeyOf('他在改配置'));
  assert.notEqual(sayKeyOf('他在改配置'), 'empty-screen');
  assert.equal(SAME_SAY_GAP_MS, 10 * 60 * 1000);
});

test('空屏同类话 10 分钟内不重说，措辞换了也认（11-27 m07979）', async () => {
  let t = 10_000;
  let say = '屏幕没内容，先不打扰';
  const { frame, h } = harness({
    reply: () => `1|桌面空着\n2|1\n3|${say}`,
    onDelta: (text, cb) => { for (const chunk of text.split(/(?<=\n)/)) cb(chunk); },
    now: () => t,
  });
  await frame.run(Buffer.from('png'), meta());
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(h.said, ['屏幕没内容，先不打扰']);

  t = 40_000;
  say = '屏幕上没什么内容，我等着';
  await frame.run(Buffer.from('png'), meta({ index: 2 }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(h.said.length, 1, '同一类空屏话 10 分钟内不该重说');
  assert.ok(h.trace.some((line) => line.includes('先不重说')), '要留一句「为什么没说」');

  t = 10_000 + SAME_SAY_GAP_MS + 1_000;
  await frame.run(Buffer.from('png'), meta({ index: 3 }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(h.said.length, 2, '过了 10 分钟可以再说');
});

test('不一样的话不受去重影响', async () => {
  let t = 10_000;
  let say = '他在改配置';
  const { frame, h } = harness({
    reply: () => `1|他在动键盘\n2|2\n3|${say}`,
    onDelta: (text, cb) => { for (const chunk of text.split(/(?<=\n)/)) cb(chunk); },
    now: () => t,
  });
  await frame.run(Buffer.from('png'), meta());
  await new Promise((resolve) => setTimeout(resolve, 10));
  t = 70_000;
  say = '他关掉了一个窗口';
  await frame.run(Buffer.from('png'), meta({ index: 2 }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(h.said, ['他在改配置', '他关掉了一个窗口']);
});
test('reset 把忙标清掉（上一轮死在半路也能重新进）', async () => {
  let release: () => void = () => {};
  const { frame } = harness({ delayLook: new Promise<void>((resolve) => { release = resolve; }), reply: '1|x' });
  const pending = frame.run(Buffer.from('png'), meta());
  assert.equal(frame.busy(), true);
  frame.reset();
  assert.equal(frame.busy(), false);
  release();
  await pending;
});
