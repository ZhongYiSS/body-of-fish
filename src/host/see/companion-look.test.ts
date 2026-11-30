import assert from 'node:assert/strict';
import test from 'node:test';
import { companionLook, type CompanionLookDeps } from './companion-look';

interface Trap {
  debug: string[];
  said: string[];
  remembered: string[];
  bridged: string[];
  dropped: number;
  asks: { ask: string; images: unknown[]; shot?: string; history: unknown[]; pool: unknown[] }[];
}

const makeDeps = (
  patch: Partial<CompanionLookDeps<{ title: string; line: string }>> = {},
  trap: Trap = { debug: [], said: [], remembered: [], bridged: [], dropped: 0, asks: [] },
): { deps: CompanionLookDeps<{ title: string; line: string }>; trap: Trap } => {
  const deps: CompanionLookDeps<{ title: string; line: string }> = {
    debug: (message) => trap.debug.push(message),
    merged: async () => false,
    eyesReady: () => ({ ready: true }),
    eyesLook: async () => ({ text: '一个记事本，上面写着待办' }),
    hold: async () => false,
    handoff: async () => false,
    speak: async (description) => {
      trap.said.push(description);
    },
    system: async () => '人设 + 记忆 + 现场',
    history: async () => ['h1'],
    pool: () => ['meme'],
    images: async () => ['img'],
    think: async (input) => {
      trap.asks.push({
        ask: input.ask,
        images: input.images,
        ...(input.shot === undefined ? {} : { shot: input.shot }),
        history: input.history,
        pool: input.pool,
      });
      return { ok: true, text: '桌上的杯子还没洗' };
    },
    remember: (text) => trap.remembered.push(text),
    bridgeImage: (description) => trap.bridged.push(description),
    dropStatus: () => {
      trap.dropped += 1;
    },
    ...patch,
  };
  return { deps, trap };
};

const live = { title: '记事本', line: '它在桌前' };

test('老路：先识图，描述进提示词，说出来的话记进历史', async () => {
  const { deps, trap } = makeDeps();
  const text = await companionLook(deps, 'D:/tmp/shot.jpg', live);
  assert.equal(text, '桌上的杯子还没洗');
  assert.equal(trap.asks.length, 1);
  assert.match(trap.asks[0].ask, /一个记事本/);
  assert.deepEqual(trap.asks[0].images, []);
  assert.deepEqual(trap.asks[0].history, ['h1']);
  assert.deepEqual(trap.asks[0].pool, ['meme']);
  assert.deepEqual(trap.remembered, ['桌上的杯子还没洗']);
  assert.deepEqual(trap.bridged, ['一个记事本，上面写着待办']);
  assert.equal(trap.dropped, 1);
});

test('合并模式：跳过识图，图跟着提问走', async () => {
  let eyesCalls = 0;
  const { deps, trap } = makeDeps({
    merged: async () => true,
    eyesLook: async () => {
      eyesCalls += 1;
      return { text: '不该被调用' };
    },
  });
  const text = await companionLook(deps, 'D:/tmp/shot.jpg', live);
  assert.equal(text, '桌上的杯子还没洗');
  assert.equal(eyesCalls, 0);
  assert.match(trap.asks[0].ask, /截图就在下面/);
  assert.deepEqual(trap.asks[0].images, ['img']);
  assert.equal(trap.asks[0].shot, 'D:/tmp/shot.jpg');
  assert.equal(trap.dropped, 1);
});

test('识图没就绪：这一拍不说话，灯照样撤', async () => {
  const { deps, trap } = makeDeps({ eyesReady: () => ({ ready: false, reason: '没 key' }) });
  assert.equal(await companionLook(deps, 'D:/tmp/shot.jpg', live), '');
  assert.equal(trap.asks.length, 0);
  assert.equal(trap.dropped, 1);
  assert.ok(trap.debug.some((line) => line.includes('没 key')));
});

test('识图抛错当成这一拍不说话', async () => {
  const { deps, trap } = makeDeps({
    eyesLook: async () => {
      throw new Error('超时');
    },
  });
  assert.equal(await companionLook(deps, 'D:/tmp/shot.jpg', live), '');
  assert.ok(trap.debug.some((line) => line.includes('超时')));
  assert.equal(trap.dropped, 1);
});

test('按住了等他说话：不叫模型、不自己说', async () => {
  const held: string[] = [];
  const { deps, trap } = makeDeps({
    hold: async (shot, description) => {
      held.push(shot, description);
      return true;
    },
  });
  assert.equal(await companionLook(deps, 'D:/tmp/shot.jpg', live), '');
  assert.deepEqual(held, ['D:/tmp/shot.jpg', '一个记事本，上面写着待办']);
  assert.equal(trap.asks.length, 0);
  assert.equal(trap.dropped, 1);
});

test('接入 DSH 开着：投过去就只看不说', async () => {
  const { deps, trap } = makeDeps({ handoff: async () => true });
  assert.equal(await companionLook(deps, 'D:/tmp/shot.jpg', live), '');
  assert.equal(trap.asks.length, 0);
  assert.equal(trap.dropped, 1);
});

test('找不到 main 的配置：不说话，也不记历史', async () => {
  const { deps, trap } = makeDeps({ system: async () => null });
  assert.equal(await companionLook(deps, 'D:/tmp/shot.jpg', live), '');
  assert.equal(trap.asks.length, 0);
  assert.deepEqual(trap.remembered, []);
  assert.equal(trap.dropped, 1);
});

test('模型失败：这一拍不说话，也不记历史', async () => {
  const { deps, trap } = makeDeps({ think: async () => ({ ok: false, message: '没钱了' }) });
  assert.equal(await companionLook(deps, 'D:/tmp/shot.jpg', live), '');
  assert.deepEqual(trap.remembered, []);
  assert.ok(trap.debug.some((line) => line.includes('没钱了')));
  assert.equal(trap.dropped, 1);
});
