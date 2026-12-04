import assert from 'node:assert/strict';
import test from 'node:test';
import { chatWithPet, type AskInput, type ChatDeps, type ChatHeld } from './chat.ts';

interface Log {
  said: string[];
  hints: string[];
  phases: string[];
  remembered: string[];
  petRemembered: string[];
  bridge: string[];
  notes: string[];
  asked: AskInput[];
}

function deps(over: Partial<ChatDeps> = {}): { deps: ChatDeps; log: Log } {
  const log: Log = { said: [], hints: [], phases: [], remembered: [], petRemembered: [], bridge: [], notes: [], asked: [] };
  const base: ChatDeps = {
    touchUser: () => {},
    hear: () => ({ level: 2 }),
    rememberFrom: () => undefined,
    saveRemember: () => {},
    appendHeard: () => {},
    memoryBlock: async () => '（记忆）',
    setEarPhase: (phase) => log.phases.push(phase),
    findPet: () => ({ conf: {}, entry: 'main' }),
    takeHeld: async () => null,
    sendImageEnabled: () => true,
    imagePart: async () => ({ ok: true, block: { kind: 'image' } }),
    hint: (line) => log.hints.push(line),
    dropThink: () => {},
    toBridge: async (line) => {
      log.bridge.push(line);
      return false;
    },
    searchOn: () => false,
    system: async (_peer, memory, search) => 'SYS:' + memory + (search ? ':SEARCH' : ''),
    pool: () => [],
    ask: async (_peer, input) => {
      log.asked.push(input);
      return { ok: true, text: '回话了' };
    },
    warmFirst: () => {},
    toolCall: () => null,
    search: async () => null,
    followSystem: (base, note) => base + '\n' + note,
    rememberUser: async (line) => {
      log.remembered.push(line);
    },
    rememberPet: async (line) => {
      log.petRemembered.push(line);
    },
    sightNotes: async () => [],
    looksLikeEcho: () => false,
    noteBubble: (line) => log.notes.push(line),
    say: (_id, line) => log.said.push(line),
  };
  return { deps: Object.assign(base, over), log };
}

test('按住的那一眼还没截好：先等它再问模型', async () => {
  let release!: (held: ChatHeld | null) => void;
  const gate = new Promise<ChatHeld | null>((resolve) => {
    release = resolve;
  });
  const { deps: d, log } = deps({ takeHeld: () => gate });
  const run = chatWithPet(d, 'main', '看看');
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(log.asked.length, 0);
  release({ shot: 'D:/shot.jpg', description: '', attachImage: true, fallback: async () => {} });
  await run;
  assert.equal(log.asked[0].shot, 'D:/shot.jpg');
});

test('正常一轮：挂在想 → 问模型 → 撤在想 → 出声、写两条记忆', async () => {
  const { deps: d, log } = deps();
  const out = await chatWithPet(d, 'main', '在干嘛');
  assert.deepEqual(out, { ok: true, text: '回话了' });
  assert.deepEqual(log.phases, ['think', 'idle']);
  assert.deepEqual(log.said, ['回话了']);
  assert.deepEqual(log.remembered, ['在干嘛']);
  assert.deepEqual(log.petRemembered, ['回话了']);
  assert.equal(log.asked.length, 1);
  assert.match(log.asked[0].system, /（记忆）/);
});

test('桥接成功：不叫模型、不出声、不写 pet 记忆，返回占位', async () => {
  const { deps: d, log } = deps({ toBridge: async () => true });
  const out = await chatWithPet(d, 'main', '聊两句');
  assert.equal(out.ok, true);
  if (out.ok) assert.match(out.text, /已转给本鱼/);
  assert.equal(log.asked.length, 0);
  assert.deepEqual(log.said, []);
  assert.deepEqual(log.petRemembered, []);
  assert.deepEqual(log.remembered, ['聊两句']);
  assert.deepEqual(log.phases, ['think', 'idle']);
});

test('模型失败：撤在想、不写记忆、不出声', async () => {
  const { deps: d, log } = deps({
    ask: async () => ({ ok: false, reason: 'generate-error', message: '炸了' }),
  });
  const out = await chatWithPet(d, 'main', '在吗');
  assert.deepEqual(out, { ok: false, reason: 'generate-error', message: '炸了' });
  assert.deepEqual(log.phases, ['think', 'idle']);
  assert.deepEqual(log.said, []);
  assert.deepEqual(log.petRemembered, []);
});

test('照念屏幕的字：不写进「她说的话」', async () => {
  const { deps: d, log } = deps({ looksLikeEcho: () => true, sightNotes: async () => ['清单'] });
  await chatWithPet(d, 'main', '念一下');
  assert.deepEqual(log.petRemembered, []);
  assert.deepEqual(log.notes, ['echo-skip memory']);
  assert.deepEqual(log.said, ['回话了']);
});

test('搜一轮：叫她查 → 查完拿资料再问一次，第二次的 system 带资料', async () => {
  const { deps: d, log } = deps({
    searchOn: () => true,
    toolCall: () => ({ query: '今天天气' }),
    search: async (query) => ({ note: '查到：' + query + ' 下雨' }),
    ask: async (_peer, input) => {
      log.asked.push(input);
      return { ok: true, text: input.system.includes('查到') ? '有雨' : '[[web_search: 今天天气]]' };
    },
  });
  const out = await chatWithPet(d, 'main', '天气咋样');
  assert.equal(out.ok, true);
  if (out.ok) assert.equal(out.text, '有雨');
  assert.equal(log.asked.length, 2);
  assert.match(log.asked[1].system, /查到：今天天气 下雨/);
  assert.deepEqual(log.said, ['有雨']);
});

test('合并模式按住的图即使「真发图」关着也跟着走；模型不认图就只发文字', async () => {
  const held: ChatHeld = { shot: 'D:/shot.jpg', description: '', attachImage: true, fallback: async () => {} };
  const { deps: d, log } = deps({ takeHeld: async () => held, sendImageEnabled: () => false });
  await chatWithPet(d, 'main', '看看这个');
  assert.equal(log.asked[0].shot, 'D:/shot.jpg');
  const denied = deps({
    takeHeld: async () => held,
    sendImageEnabled: () => false,
    imagePart: async () => ({ ok: false, message: '这个模型不支持看图，只发描述' }),
  });
  await chatWithPet(denied.deps, 'main', '看看这个');
  assert.equal(denied.log.asked[0].shot, 'D:/shot.jpg');
  assert.deepEqual(denied.log.hints, ['这个模型不支持看图，只发描述']);
});

test('没有这只桌宠：不生成、不写记忆', async () => {
  const { deps: d, log } = deps({ findPet: () => undefined });
  const out = await chatWithPet(d, 'ghost', '在吗');
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.reason, 'unknown-pet');
  assert.equal(log.asked.length, 0);
  assert.deepEqual(log.remembered, []);
});

test('生成失败时，按住的那一眼补做掉（不然图就白丢了）', async () => {
  let flushed = 0;
  const held: ChatHeld = {
    shot: 'shot-1',
    description: '看着清单',
    attachImage: true,
    fallback: async () => {
      flushed += 1;
    },
  };
  const { deps: d, log } = deps({
    takeHeld: async () => held,
    ask: async () => ({ ok: false, reason: 'generate-error', message: '炸了' }),
  });
  const out = await chatWithPet(d, 'main', '你看看');
  assert.equal(out.ok, false);
  assert.equal(flushed, 1, '这一眼该被补做');
  assert.deepEqual(log.phases, ['think', 'idle']);
});

test('没有按住的那一眼时，失败就只是失败，不去补做', async () => {
  const { deps: d } = deps({ ask: async () => ({ ok: false, reason: 'generate-error' }) });
  const out = await chatWithPet(d, 'main', '在吗');
  assert.equal(out.ok, false);
});

test('补做本身炸了也留痕，不把这一轮带崩', async () => {
  const held: ChatHeld = {
    shot: 's',
    description: 'd',
    attachImage: false,
    fallback: async () => {
      throw new Error('桥也断了');
    },
  };
  const { deps: d, log } = deps({
    takeHeld: async () => held,
    ask: async () => ({ ok: false, reason: 'generate-error' }),
  });
  const out = await chatWithPet(d, 'main', '在吗');
  assert.equal(out.ok, false);
  assert.ok(log.notes.some((line) => line.includes('held-fallback-fail')));
});
