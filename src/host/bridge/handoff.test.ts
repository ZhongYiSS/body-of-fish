import assert from 'node:assert/strict';
import test from 'node:test';
import { bridgeHandoff, type BridgeHandoffDeps } from './handoff.ts';
import { HANDOFF_TAIL } from '../core/bridge-handoff.ts';

function deps(over: Partial<BridgeHandoffDeps> = {}): BridgeHandoffDeps & { said: string[][] } {
  const said: string[][] = [];
  const base: BridgeHandoffDeps = {
    refresh: async () => ({ enabled: true, available: true }),
    url: () => 'http://127.0.0.1:61162/api/pet-bridge',
    wanted: () => false,
    say: async (_url, text, images) => {
      said.push([text, ...images]);
      return true;
    },
    debug: () => {},
  };
  return Object.assign(base, over, { said }) as BridgeHandoffDeps & { said: string[][] };
}

test('接入开着就把描述投过去，截图跟着走', async () => {
  const d = deps();
  assert.equal(await bridgeHandoff(d, 'look', '窗口是技术手册', 'D:/x.jpg'), true);
  assert.equal(d.said.length, 1);
  assert.match(d.said[0][0], /^（桌宠看了一眼/);
  assert.equal(d.said[0][1], 'D:/x.jpg');
});

test('合并模式没有描述时信封里留一句替身，别把这一眼吞掉', async () => {
  const d = deps();
  assert.equal(await bridgeHandoff(d, 'look', '   ', 'D:/x.jpg'), true);
  assert.match(d.said[0][0], /就看了一眼，图在下面/);
  assert.equal(d.said[0][1], 'D:/x.jpg');
});

test('接入关着就不投，调用方照旧自己说', async () => {
  const d = deps({ refresh: async () => ({ enabled: false, available: true }) });
  assert.equal(await bridgeHandoff(d, 'watch', '在刷网页'), false);
  assert.equal(d.said.length, 0);
});

test('桥刚关（读不到）时按上一次的意愿走，别把话吞了', async () => {
  const off = deps({ refresh: async () => ({ enabled: false, available: false }), wanted: () => false });
  assert.equal(await bridgeHandoff(off, 'watch', '在刷网页'), false);
  assert.equal(off.said.length, 0);
  const on = deps({ refresh: async () => ({ enabled: false, available: false }), wanted: () => true });
  assert.equal(await bridgeHandoff(on, 'watch', '在刷网页'), true);
  assert.equal(on.said.length, 1);
});

test('地址还没问到就不投', async () => {
  const d = deps({ url: () => '' });
  assert.equal(await bridgeHandoff(d, 'look', '看到报错'), false);
  assert.equal(d.said.length, 0);
});

test('投递抛异常就记一笔、回 false，不把整眼炸掉', async () => {
  const lines: string[] = [];
  const d = deps({
    say: async () => {
      throw new Error('ECONNREFUSED');
    },
    debug: (message) => lines.push(message),
  });
  assert.equal(await bridgeHandoff(d, 'look', '看到报错'), false);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /ECONNREFUSED/);
});

test('信封尾巴还在（没被替身挤掉）', async () => {
  const d = deps();
  await bridgeHandoff(d, 'look', '看到报错');
  assert.ok(d.said[0][0].includes(HANDOFF_TAIL));
});
