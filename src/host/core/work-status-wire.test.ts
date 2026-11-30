import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createWorkStatusWatcher, type WorkStatusWatcherDeps } from './work-status-wire';
import type { HostWorkStatusState } from '../work-status';

interface Rec {
  tasks: Array<[string, string | null]>;
  states: Array<[string, HostWorkStatusState, number]>;
  cleared: string[];
  published: number;
  scheduled: string[];
  cancelled: string[];
}

function make(over: Partial<WorkStatusWatcherDeps> = {}): { deps: WorkStatusWatcherDeps; rec: Rec } {
  const rec: Rec = { tasks: [], states: [], cleared: [], published: 0, scheduled: [], cancelled: [] };
  const deps: WorkStatusWatcherDeps = {
    has: () => true,
    setTask: (id, task) => {
      rec.tasks.push([id, task]);
    },
    setState: (id, next, seq) => {
      rec.states.push([id, next, seq]);
      return true;
    },
    clear: (id) => {
      rec.cleared.push(id);
    },
    publish: () => {
      rec.published += 1;
    },
    scheduleCleanup: (id) => {
      rec.scheduled.push(id);
    },
    cancelCleanup: (id) => {
      rec.cancelled.push(id);
    },
    ...over,
  };
  return { deps, rec };
}

const session = { header: { id: 's1' } };

test('todo/write：会话有条目才写文案，没有就不动（不写幽灵文案）', () => {
  const { deps, rec } = make();
  const w = createWorkStatusWatcher(deps);
  w.handle(session, { type: 'todo/write', data: { todos: [{ status: 'completed', content: 'a' }, { status: 'in_progress', content: '写测试' }] } });
  assert.deepEqual(rec.tasks, [['s1', '写测试']]);
  assert.equal(rec.published, 1);

  const off = make({ has: () => false });
  createWorkStatusWatcher(off.deps).handle(session, { type: 'todo/write', data: { todos: [] } });
  assert.deepEqual(off.rec.tasks, []);
  assert.equal(off.rec.published, 0);
});

test('turn/start：清上一轮任务文案并写 S，同时把档位切到 thinking', () => {
  const { deps, rec } = make();
  createWorkStatusWatcher(deps).handle(session, { type: 'turn/start' });
  assert.deepEqual(rec.tasks, [['s1', null]]);
  assert.deepEqual(rec.states, [['s1', 'thinking', 0]]);
  assert.equal(rec.published, 2); // 清文案 + 切档各一次
});

test('goal 续跑轮：turn/end completed 只算本轮完成（result），不庆祝', () => {
  const { deps, rec } = make();
  const w = createWorkStatusWatcher(deps);
  w.handle(session, { type: 'turn/start' });
  w.handle(session, { type: 'user/message', data: { source: { kind: 'goal' } } });
  w.handle(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  assert.deepEqual(rec.states.at(-1), ['s1', 'result', 0]);
  assert.deepEqual(rec.scheduled, []); // result 不是终态，不排清理
});

test('收尾轮：update_goal complete 之后 completed 才算真成功', () => {
  const { deps, rec } = make();
  const w = createWorkStatusWatcher(deps);
  w.handle(session, { type: 'turn/start' });
  w.handle(session, { type: 'user/message', data: { source: { kind: 'goal' } } });
  w.handle(session, {
    type: 'tool/call',
    data: { name: 'update_goal', arguments: '{"action":"complete"}' },
  });
  w.handle(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  assert.deepEqual(rec.states.at(-1), ['s1', 'success', 0]);
  assert.deepEqual(rec.scheduled, ['s1']);
});

test('收尾轮说 blocked：completed 也按失败算（诚实表沮丧）', () => {
  const { deps, rec } = make();
  const w = createWorkStatusWatcher(deps);
  w.handle(session, { type: 'turn/start' });
  w.handle(session, { type: 'user/message', data: { source: { kind: 'goal' } } });
  w.handle(session, { type: 'tool/call', data: { name: 'update_goal', arguments: '{"action":"blocked"}' } });
  w.handle(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  assert.deepEqual(rec.states.at(-1), ['s1', 'error', 0]);
});

test('打断的回合（turn/end aborted）：清会话 + 撤定时器 + 丢标志 + 写 S', () => {
  const { deps, rec } = make();
  const w = createWorkStatusWatcher(deps);
  w.handle(session, { type: 'turn/start' });
  rec.published = 0;
  rec.cancelled = []; // turn/start 切档那一下也撤过一次清理，这里只看本篇的
  w.handle(session, { type: 'turn/end', data: { reason: { kind: 'aborted' } } });
  assert.deepEqual(rec.cleared, ['s1']);
  assert.deepEqual(rec.cancelled, ['s1']);
  assert.equal(rec.published, 1);
  // 标志丢了：再来一次 completed 应是普通成功而不是 goal 中间轮
  w.handle(session, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
  assert.deepEqual(rec.states.at(-1), ['s1', 'success', 0]);
});

test('同状态重复到达：setState 回 false 就不写 S；回到非终态要撤清理', () => {
  const { deps, rec } = make({ setState: () => false });
  const w = createWorkStatusWatcher(deps);
  w.handle(session, { type: 'tool/call', data: { name: 'read' } });
  assert.equal(rec.published, 0);
  assert.deepEqual(rec.cancelled, []);

  const ok = make();
  createWorkStatusWatcher(ok.deps).handle(session, { type: 'tool/result' });
  assert.deepEqual(ok.rec.cancelled, ['s1']);
  assert.deepEqual(ok.rec.scheduled, []);
});

test('没有 type 的事件直接忽略；seq 原样传下去', () => {
  const { deps, rec } = make();
  const w = createWorkStatusWatcher(deps);
  w.handle(session, {});
  w.handle(session, null);
  assert.deepEqual(rec.states, []);
  w.handle(session, { type: 'approval/asked', seq: 7 });
  assert.deepEqual(rec.states, [['s1', 'waiting', 7]]);
});

test('会话 id 取 header.id，退回 id，再退回 unknown', () => {
  const { deps, rec } = make();
  const w = createWorkStatusWatcher(deps);
  w.handle({ id: 'bare' }, { type: 'approval/asked' });
  w.handle({}, { type: 'approval/asked' });
  assert.deepEqual(rec.states.map((s) => s[0]), ['bare', 'unknown']);
});
