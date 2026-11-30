/**
 * 网关「带图」这条路：图真的塞进 OpenAI 兼容的 content parts；
 * 后端不收图时**退成纯文本再发一次**，并把「这后端不收图」记住。
 * 不联网：redis 全用假 fetch，图用临时真文件（读盘那段要真走一遍）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createModelGateway } from './create-model-gateway.ts';
import type { ChatDelta, ModelConfig } from './model-gateway.ts';

const CFG: ModelConfig = {
  chat: { enabled: true, backend: { kind: 'remote', baseUrl: 'https://x.test/v1', model: 'm', apiKey: 'k' } },
  vision: { enabled: true, backend: { kind: 'local', endpoint: 'http://127.0.0.1:1234/v1', model: 'qwen-vl' } },
  tts: { enabled: false, backend: { kind: 'local', endpoint: 'http://127.0.0.1:9880' } },
};

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function shotFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pet-shot-'));
  const file = join(dir, 'shot.png');
  writeFileSync(file, PNG);
  return file;
}

async function collect(stream: AsyncIterable<ChatDelta>): Promise<ChatDelta[]> {
  const out: ChatDelta[] = [];
  for await (const item of stream) out.push(item);
  return out;
}

function gateway(responses: Array<{ status: number; body: string }>): { chat: ReturnType<typeof createModelGateway>['chat']; bodies: string[] } {
  const bodies: string[] = [];
  const fetchImpl = (async (_url: URL | string, init: RequestInit = {}) => {
    bodies.push(String(init.body ?? ''));
    const item = responses.shift() ?? { status: 500, body: '{}' };
    return new Response(item.body, { status: item.status });
  }) as unknown as typeof fetch;
  const model = createModelGateway({ readConfig: () => CFG, session: null, fetchImpl });
  return { chat: model.chat, bodies };
}

const ok = (text: string) => ({ status: 200, body: JSON.stringify({ choices: [{ message: { content: text } }] }) });

test('带图：最后那条 user 消息变成 text + image_url 两块', async () => {
  const g = gateway([ok('看见了')]);
  const frames = await collect(
    g.chat({ messages: [{ role: 'user', text: '你看这是什么', image: shotFile() }] }),
  );
  assert.equal(frames[0]?.type, 'text');
  const body = JSON.parse(g.bodies[0] as string) as { messages: Array<{ content: unknown }> };
  const content = body.messages[0]?.content as Array<{ type: string; image_url?: { url: string } }>;
  assert.equal(Array.isArray(content), true);
  assert.deepEqual(content.map((p) => p.type), ['text', 'image_url']);
  assert.match(content[1]?.image_url?.url ?? '', /^data:image\/png;base64,/u);
});

test('后端不收图：先带图被拒，再按纯文本发一次，且下一次不再带图', async () => {
  const g = gateway([
    { status: 400, body: 'unknown field image_url' },
    ok('那我说文字'),
    ok('第二次直接文字'),
  ]);
  const file = shotFile();
  const first = await collect(g.chat({ messages: [{ role: 'user', text: '看', image: file }] }));
  assert.equal(first[0]?.type, 'text');
  assert.equal(g.bodies.length, 2);
  const retry = JSON.parse(g.bodies[1] as string) as { messages: Array<{ content: unknown }> };
  assert.equal(typeof retry.messages[0]?.content, 'string');

  // 记住之后：同一个 baseUrl|model 下一轮只发一次，且不带图
  const second = await collect(g.chat({ messages: [{ role: 'user', text: '再看', image: file }] }));
  assert.equal(second[0]?.type, 'text');
  assert.equal(g.bodies.length, 3);
  const plain = JSON.parse(g.bodies[2] as string) as { messages: Array<{ content: unknown }> };
  assert.equal(typeof plain.messages[0]?.content, 'string');
});

test('图读不出来：这一条退回纯文本，不发出去也不报错', async () => {
  const g = gateway([ok('好吧')]);
  const frames = await collect(
    g.chat({ messages: [{ role: 'user', text: '看', image: 'D:/不存在的目录/shot.png' }] }),
  );
  assert.equal(frames[0]?.type, 'text');
  const body = JSON.parse(g.bodies[0] as string) as { messages: Array<{ content: unknown }> };
  assert.equal(typeof body.messages[0]?.content, 'string');
});
