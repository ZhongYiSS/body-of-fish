import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createSpeakAbout, type SpeakAboutAsk, type SpeakAboutDeps } from './wire';

interface Log {
  asked: number;
  images: number;
  said: string[];
  afterSay: number;
  remembered: string[];
  highlighted: string[];
  handed: string[];
  history: number;
}

function makeDeps(over: Partial<SpeakAboutDeps> = {}): { deps: SpeakAboutDeps; log: Log } {
  const log: Log = { asked: 0, images: 0, said: [], afterSay: 0, remembered: [], highlighted: [], handed: [], history: 0 };
  const deps: SpeakAboutDeps = {
    findMain: () => ({ conf: {}, entry: 'pet' }),
    poolFor: () => [],
    systemFor: async () => '人格',
    imageParts: async () => {
      log.images += 1;
      return [{ kind: 'image-part' }];
    },
    history: async () => {
      log.history += 1;
      return [{ role: 'user', text: '刚才' }];
    },
    ask: async (_pet, req) => {
      log.asked += 1;
      assert.equal(req.system, '人格 现场'); // system 由 speakScreen 拼上现场那一行
      return { ok: true, text: ' 说一句 ' };
    },
    say: async (text, image) => {
      log.said.push(`${text}|${String(image)}`);
    },
    afterSay: () => {
      log.afterSay += 1;
    },
    remember: (text) => {
      log.remembered.push(text);
    },
    highlight: (text) => {
      log.highlighted.push(text);
    },
    handoffImage: (seen) => {
      log.handed.push(seen);
    },
    ...over,
  };
  return { deps, log };
}

test('找不到主宠物：直接回错，不问模型也不出声', async () => {
  const { deps, log } = makeDeps({ findMain: () => undefined });
  const out = await createSpeakAbout(deps)('描述', { line: ' 现场' }, 'look');
  assert.deepEqual(out, { ok: false, message: '找不到桌宠配置' });
  assert.equal(log.asked, 0);
  assert.deepEqual(log.said, []);
});

test('说出口：system 拼上现场、话 trim 过、四件善后各一次', async () => {
  const { deps, log } = makeDeps();
  const out = await createSpeakAbout(deps)('他开的窗口', { line: ' 现场' }, 'look');
  assert.deepEqual(out, { ok: true });
  assert.equal(log.asked, 1);
  assert.deepEqual(log.said, ['说一句|undefined']);
  assert.equal(log.afterSay, 1);
  assert.deepEqual(log.remembered, ['说一句']);
  assert.equal(log.highlighted.length, 1);
  assert.deepEqual(log.handed, ['他开的窗口']);
});

test('没有截图：不取图块，模型也不太该收到图', async () => {
  let seenImages = -1;
  const { deps } = makeDeps({
    ask: async (_pet, req) => {
      seenImages = req.images.length;
      return { ok: true, text: '嗯' };
    },
  });
  await createSpeakAbout(deps)('', { line: '' }, 'watch');
  assert.equal(seenImages, 0);
});

test('有截图：图块取一次后原样交给 ask，历史也带上', async () => {
  const seen: Array<SpeakAboutAsk & { history: unknown[] }> = [];
  const { deps, log } = makeDeps({
    ask: async (_pet, r) => {
      seen.push(r);
      return { ok: true, text: '看到了' };
    },
  });
  await createSpeakAbout(deps)('描述', { line: '' }, 'look', 'D:/shots/a.png');
  assert.equal(log.images, 1);
  assert.equal(log.history, 1);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]?.shotPath, 'D:/shots/a.png');
  assert.equal(seen[0]?.images.length, 1);
  assert.equal(seen[0]?.history.length, 1);
});

test('模型没说话：不出声，也不记历史', async () => {
  const { deps, log } = makeDeps({ ask: async () => ({ ok: true, text: '   ' }) });
  const out = await createSpeakAbout(deps)('描述', { line: '' }, 'look');
  assert.deepEqual(out, { ok: false, message: '模型没说话' });
  assert.deepEqual(log.said, []);
  assert.equal(log.afterSay, 0);
});

test('模型报错：把原因原样带回去，不自己编一句', async () => {
  const { deps } = makeDeps({ ask: async () => ({ ok: false, message: '嗓子没接上' }) });
  const out = await createSpeakAbout(deps)('描述', { line: '' }, 'look');
  assert.deepEqual(out, { ok: false, message: '嗓子没接上' });
});
