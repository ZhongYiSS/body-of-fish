import assert from 'node:assert/strict';
import test from 'node:test';
import { VISION_ONLY_ASK, speakScreen } from './speak-screen';
import { companionLookPrompt } from './prompts';

interface Seen {
  ask: string;
  shot: string | undefined;
  system: string;
}

function deps(over: Partial<Parameters<typeof speakScreen>[0]> = {}) {
  const calls = { said: [] as string[], images: [] as unknown[], remembered: [] as string[], highlighted: [] as string[], handed: [] as string[] };
  const seen: Seen[] = [];
  const base = {
    system: async () => '人格+记忆\n',
    pool: () => [],
    think: async (ask: string, shot: string | undefined, system: string) => {
      seen.push({ ask, shot, system });
      return { ok: true, text: '  我刚瞟了一眼  ' };
    },
    say: async (text: string, image: unknown) => {
      calls.said.push(text);
      calls.images.push(image);
    },
    afterSay: () => {},
    remember: (text: string) => {
      calls.remembered.push(text);
    },
    highlight: (text: string) => {
      calls.highlighted.push(text);
    },
    handoffImage: (d: string) => {
      calls.handed.push(d);
    },
  };
  return { deps: { ...base, ...over }, seen, calls };
}

test('有描述：话头是 companionLookPrompt，说出口、记历史、投画面都走一遍', async () => {
  const { deps: d, seen, calls } = deps();
  const out = await speakScreen(d, '屏幕上是代码编辑器', '窗口：Code\n', '/tmp/shot.jpg');
  assert.equal(out.ok, true);
  assert.equal(seen[0]?.ask, companionLookPrompt('屏幕上是代码编辑器'));
  assert.equal(seen[0]?.shot, '/tmp/shot.jpg');
  assert.equal(seen[0]?.system, '人格+记忆\n窗口：Code\n', 'system 和现场那一行要拼在一起给模型');
  assert.deepEqual(calls.said, ['我刚瞟了一眼'], '说出去的是 trim 过的');
  assert.deepEqual(calls.remembered, ['我刚瞟了一眼']);
  assert.equal(calls.highlighted.length, 1);
  assert.deepEqual(calls.handed, ['屏幕上是代码编辑器']);
});

test('模型顺手挑的表情要跟着说出去（图池开着时）', async () => {
  const { deps: d, calls } = deps({ think: async () => ({ ok: true, text: '看一眼', image: '/tmp/meme.png' }) });
  await speakScreen(d, '描述', '', undefined);
  assert.deepEqual(calls.images, ['/tmp/meme.png']);
});

test('没描述（合并模式）：话头换成「看图说一句」，截图必须跟着走', async () => {
  const { deps: d, seen } = deps();
  const out = await speakScreen(d, '   ', '', '/tmp/shot.jpg');
  assert.equal(out.ok, true);
  assert.equal(seen[0]?.ask, VISION_ONLY_ASK);
  assert.equal(seen[0]?.shot, '/tmp/shot.jpg');
});

test('模型没接上：把原因交回调用方，一个字的副作用都不留', async () => {
  const { deps: d, calls } = deps({ think: async () => ({ ok: false, message: '401' }) });
  const out = await speakScreen(d, '描述', '', undefined);
  assert.deepEqual(out, { ok: false, message: '401' });
  assert.deepEqual(calls.said, []);
  assert.deepEqual(calls.remembered, []);
  assert.deepEqual(calls.handed, []);
});

test('模型没说话：算失败，别冒空气泡', async () => {
  const { deps: d, calls } = deps({ think: async () => ({ ok: true, text: '   ' }) });
  const out = await speakScreen(d, '描述', '', undefined);
  assert.deepEqual(out, { ok: false, message: '模型没说话' });
  assert.deepEqual(calls.said, []);
});
