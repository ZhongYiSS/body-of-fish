import assert from 'node:assert/strict';
import test from 'node:test';
import {
  captureStats,
  DDA_TRY_TIMEOUT_MS,
  ddagrabStalled,
  isDdaStall,
  noteDdagrabStall,
  resetDdagrabStall,
  withGdiFallback,
} from './capture';

const ok = Buffer.from('img');

test('ddagrab 卡住 → 退回 gdigrab 再抓一次，并计数', async () => {
  const calls: boolean[] = [];
  const before = captureStats.gdiFallbacks;
  const out = await withGdiFallback({
    usesDda: true,
    run: async (useDda) => {
      calls.push(useDda);
      if (useDda) throw new Error('ffmpeg 超时（15000ms）');
      return ok;
    },
  });
  assert.deepEqual(calls, [true, false]);
  assert.equal(out.toString(), 'img');
  assert.equal(captureStats.gdiFallbacks, before + 1);
});

test('ddagrab 那一次只给 4 秒，gdigrab 那一次用调用方自己的超时（哥哥 m03145）', async () => {
  resetDdagrabStall();
  const timeouts: (number | undefined)[] = [];
  await withGdiFallback({
    usesDda: true,
    run: async (useDda, timeoutMs) => {
      timeouts.push(timeoutMs);
      if (useDda) throw new Error('ffmpeg 超时（4000ms）');
      return ok;
    },
  });
  assert.equal(DDA_TRY_TIMEOUT_MS, 4_000);
  assert.deepEqual(timeouts, [4_000, undefined], '第一次 ddagrab 短超时，退回那次不拦');
  resetDdagrabStall();
});

test('本来就不支持 ddagrab：不重试，原错误抛出去', async () => {
  let calls = 0;
  await assert.rejects(
    withGdiFallback({
      usesDda: false,
      run: async () => {
        calls += 1;
        throw new Error('抓屏退出 1');
      },
    }),
    /抓屏退出 1/u,
  );
  assert.equal(calls, 1);
});

test('跟 ddagrab 无关的错误（参数写错）不重试', async () => {
  let calls = 0;
  await assert.rejects(
    withGdiFallback({
      usesDda: true,
      run: async () => {
        calls += 1;
        throw new Error('Invalid argument');
      },
    }),
    /Invalid argument/u,
  );
  assert.equal(calls, 1);
  assert.equal(isDdaStall('Invalid argument'), false);
  assert.equal(isDdaStall("No such filter: 'ddagrab'"), true);
});

test('ddagrab 卡过一次之后 5 分钟内直接不走它（省掉那 15 秒死等）', () => {
  resetDdagrabStall();
  assert.equal(ddagrabStalled(1000), false);
  noteDdagrabStall(1000);
  assert.equal(ddagrabStalled(1000 + 60_000), true);
  assert.equal(ddagrabStalled(1000 + 5 * 60_000), false, '5 分钟到点要重新给它机会');
  resetDdagrabStall();
  assert.equal(ddagrabStalled(1000 + 60_000), false);
});

test('退回 gdigrab 成功那一次，也把 ddagrab 记成卡过', async () => {
  resetDdagrabStall();
  await withGdiFallback({
    usesDda: true,
    run: async (useDda) => {
      if (useDda) throw new Error('ffmpeg 超时（15000ms）');
      return ok;
    },
  });
  assert.equal(ddagrabStalled(), true);
  resetDdagrabStall();
});
