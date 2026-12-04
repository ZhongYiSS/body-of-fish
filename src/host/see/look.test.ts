import assert from 'node:assert/strict';
import test from 'node:test';
import { runLook, type LookDeps } from './look';

interface Trap {
  steps: string[];
  bubbles: string[];
  said: string[];
  endCalls: number;
}

/** 造一套 deps：默认「合并模式 + 一切正常」，每条按需改 */
const makeDeps = (
  patch: Partial<LookDeps> = {},
  trap: Trap = { steps: [], bubbles: [], said: [], endCalls: 0 },
): { deps: LookDeps; trap: Trap } => {
  const live = { title: '记事本' };
  const deps: LookDeps = {
    note: (step) => trap.steps.push(step),
    onBegin: () => trap.steps.push('begin'),
    onEnd: () => {
      trap.endCalls += 1;
      trap.steps.push('end');
    },
    chatModelReady: () => true,
    capture: async () => undefined,
    lastShot: () => 'D:/tmp/shot.jpg',
    liveContext: async () => live,
    mergeFlag: () => true,
    modelSeesImages: async () => true,
    eyesReady: () => ({ ready: true }),
    eyesLook: async () => ({ text: '一个记事本' }),
    handoff: async () => false,
    speak: async (description) => {
      trap.said.push(description);
      return { ok: true };
    },
    bubble: async (text) => {
      trap.bubbles.push(text);
    },
    ...patch,
  };
  return { deps, trap };
};

test('合并模式：不跑识图，图随话走、允许没有描述', async () => {
  const { deps, trap } = makeDeps();
  const result = await runLook(deps);
  assert.equal(result.ok, true);
  assert.ok(trap.steps.includes('eyes-skip'), '合并模式要跳识图');
  assert.ok(!trap.steps.includes('eyes'), '不该跑识图');
  assert.deepEqual(trap.said, [''], '合并模式描述为空也要说');
  assert.deepEqual(trap.bubbles, []);
  assert.equal(trap.endCalls, 1, '灯要收');
});

test('老路：识图出描述，桥投得出去就交给 DSH，不自己说', async () => {
  const { deps, trap } = makeDeps({
    mergeFlag: () => false,
    modelSeesImages: async () => false,
    handoff: async (detail) => {
      trap.steps.push(`handoff:${detail}`);
      return true;
    },
  });
  const result = await runLook(deps);
  assert.equal(result.ok, true);
  assert.ok(trap.steps.includes('eyes'));
  assert.ok(trap.steps.includes('handoff:一个记事本'));
  assert.deepEqual(trap.said, []);
  assert.equal(trap.bubbles[0], '（看一眼交给 DSH 了，等她回话）');
});

test('桥没投出去：自己说，且合并模式把图带上', async () => {
  const seen: Array<string | undefined> = [];
  const { deps } = makeDeps({
    speak: async (_description, live, shot) => {
      seen.push(shot, live.title);
      return { ok: true };
    },
  });
  const result = await runLook(deps);
  assert.equal(result.ok, true);
  assert.deepEqual(seen, ['D:/tmp/shot.jpg', '记事本']);
});

test('没接聊天模型：一眼不给开，先冒 18 秒气泡', async () => {
  const { deps, trap } = makeDeps({ chatModelReady: () => false });
  const result = await runLook(deps);
  assert.equal(result.ok, false);
  assert.equal(result.message, '未接入聊天模型');
  assert.ok(trap.bubbles[0].includes('未接入聊天模型'));
  assert.equal(trap.endCalls, 1);
});

test('没截到图 / 识图空话：都算失败，不往下走', async () => {
  const a = makeDeps({ lastShot: () => '' });
  assert.equal((await runLook(a.deps)).message, '还没截到图');
  const b = makeDeps({ mergeFlag: () => false, eyesLook: async () => ({ text: '  ' }) });
  assert.equal((await runLook(b.deps)).message, '识图没说出画面');
});

test('被新请求顶掉：不冒失败气泡，标成 cancelled，灯照样收', async () => {
  const { deps, trap } = makeDeps({
    speak: async () => {
      throw new Error('这次调用被取消了');
    },
    isCancelled: (error) => error instanceof Error && error.message === '这次调用被取消了',
  });
  const result = await runLook(deps);
  assert.equal(result.ok, false);
  assert.equal(result.cancelled, true);
  assert.equal(result.message, '这次调用被取消了');
  assert.deepEqual(trap.bubbles, []);
  assert.equal(trap.endCalls, 1);
});

test('抛异常也走 fail，灯照样收', async () => {
  const { deps, trap } = makeDeps({
    capture: async () => {
      throw new Error('截屏炸了');
    },
  });
  const result = await runLook(deps);
  assert.equal(result.ok, false);
  assert.equal(result.message, '截屏炸了');
  assert.equal(trap.endCalls, 1);
});
