import assert from 'node:assert/strict';
import test from 'node:test';
import { SEARCH_TOOL_HINT } from '../chat-search.ts';
import { STYLE_RULES } from '../pipeline/style.ts';
import {
  composeChatSystem,
  composeCompanionSystem,
  composeLookSystem,
  composeSaySystem,
  contextBlock,
  promptSize,
} from './context.ts';

const parts = {
  persona: 'P',
  memory: '\n\nM',
  reason: 'R',
  context: '\n\nC',
};

test('contextBlock：空串不加，非空逐字带前导换行', () => {
  assert.equal(contextBlock(''), '');
  assert.equal(
    contextBlock('写代码'),
    '\n\n【他这会儿】写代码\n（这是背景：你知道他在忙什么，别一条条念出来，也别反问他「你在干嘛」。）',
  );
});

test('说一句：legacy 顺序，记忆后不补换行', () => {
  assert.equal(
    composeSaySystem(parts),
    'P\n\n' + STYLE_RULES + '\n\n\n\nM' + 'R' + '\n\nC',
  );
});

test('陪伴：记忆 + 刚看到 + 缘由；STYLE_RULES 由模板 prompt 带', () => {
  assert.equal(
    composeCompanionSystem({ ...parts, sight: '\n\nS' }),
    'P\n\nM\n\nS\n\nR\n\nC',
  );
});

test('一眼看：不带 STYLE_RULES', () => {
  assert.equal(composeLookSystem({ persona: 'P', memory: '\n\nM', reason: 'R' }), 'P\n\nM\n\nR');
});

test('聊天：人设 + 规矩在前（稳定前缀），search 关时不多一段', () => {
  const base = 'P\n\n' + STYLE_RULES + '\n\n\n\nM' + 'R' + '\n\nC';
  assert.equal(composeChatSystem({ ...parts, search: false }), base);
  assert.equal(composeChatSystem({ ...parts, search: true }), base + '\n\n' + SEARCH_TOOL_HINT);
});

test('promptSize 只数字符和行，不冒充 token', () => {
  assert.deepEqual(promptSize(''), { chars: 0, nonSpace: 0, lines: 0 });
  assert.deepEqual(promptSize('a\n中 '), { chars: 4, nonSpace: 2, lines: 2 });
});
