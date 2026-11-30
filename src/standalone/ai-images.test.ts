import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStandaloneAi, makeVisionProbePng } from './ai-provider.ts';

const silent = { info() {}, warn() {}, error() {}, debug() {} };
const config = {
  protocol: 'openai-compatible',
  baseUrl: 'https://example.test/v1',
  model: 'test-model',
  apiKey: 'test-secret',
  enabled: true,
};
/** 1×1 PNG（和 probeVision 用的同一张） */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8AAAwAB/wH2n4YEAAAAAElFTkSuQmCC';
const collect = async (stream: AsyncIterable<{ text: string }>) => {
  const result: string[] = [];
  for await (const part of stream) result.push(part.text);
  return result.join('');
};
const sse = (chunks: unknown[]) =>
  new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });
const readBody = (init: RequestInit | undefined): { messages: Array<{ role: string; content: unknown }> } =>
  JSON.parse(String(init?.body));

test('带图请求：图片块变成 image_url + data URL，纯文字请求仍是字符串', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-img-'));
  const bodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
  const ai = createStandaloneAi(home, silent, {
    fetch: async (_url, init) => {
      bodies.push(readBody(init));
      return sse([{ choices: [{ index: 0, delta: { content: '好' } }] }]);
    },
  });
  try {
    await ai.saveSettings(config);
    const textOnly = {
      provider: 'standalone',
      model: 'test-model',
      system: 'system',
      messages: [{ role: 'user', content: [{ type: 'text', text: '在吗' }] }],
    };
    assert.equal(await collect(ai.stream(textOnly)), '好');
    const firstUser = bodies[0].messages.find((message) => message.role === 'user');
    assert.equal(typeof firstUser?.content, 'string');
    assert.equal(firstUser?.content, '在吗');

    const withImage = {
      ...textOnly,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '我刚看了一眼屏幕' },
            { type: 'image', mediaType: 'image/png', data: PNG_BASE64 },
          ],
        },
      ],
    };
    assert.equal(await collect(ai.stream(withImage)), '好');
    const parts = bodies[1].messages.find((message) => message.role === 'user')?.content as Array<
      Record<string, unknown>
    >;
    assert.equal(parts.length, 2);
    assert.deepEqual(parts[0], { type: 'text', text: '我刚看了一眼屏幕' });
    assert.deepEqual(parts[1], {
      type: 'image_url',
      image_url: { url: `data:image/png;base64,${PNG_BASE64}` },
    });
  } finally {
    ai.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});

test('图片块的格式/张数有上限：不认识的 mediaType、超过 2 张都拒', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-img-'));
  const ai = createStandaloneAi(home, silent, {
    fetch: async () => sse([{ choices: [{ index: 0, delta: { content: '好' } }] }]),
  });
  try {
    await ai.saveSettings(config);
    const build = (content: unknown[]) => ({
      provider: 'standalone',
      model: 'test-model',
      messages: [{ role: 'user', content }],
    });
    // 不认识的格式 = 丢掉这个块；只剩图、没有文字 → 整条消息被过滤，请求为空
    await assert.rejects(
      collect(ai.stream(build([{ type: 'image', mediaType: 'image/bmp', data: PNG_BASE64 }]))),
      /empty or exceeds limits/,
    );
    const three = Array.from({ length: 3 }, () => ({ type: 'image', mediaType: 'image/png', data: PNG_BASE64 }));
    await assert.rejects(collect(ai.stream(build(three))), /exceeds limits/);
  } finally {
    ai.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});

test('探针图是一张真 PNG（11-26 那张写死的坏图把能看图的模型判成不收图）', () => {
  const png = makeVisionProbePng();
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(png.readUInt32BE(16), 64, '宽 64');
  assert.equal(png.readUInt32BE(20), 64, '高 64');
  // IHDR/IDAT/IEND 三个块都在，最后一块是 IEND
  const text = png.toString('latin1');
  assert.ok(text.includes('IHDR') && text.includes('IDAT'));
  assert.equal(text.slice(-8, -4), 'IEND');
});

test('probeVision：接口收下图说能看；400 拒图说不收；结果按配置缓存', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pet-ai-probe-'));
  let calls = 0;
  let mode: 'ok' | 'reject' = 'ok';
  const ai = createStandaloneAi(home, silent, {
    fetch: async () => {
      calls += 1;
      if (mode === 'reject') {
        return new Response(JSON.stringify({ error: { message: 'this model does not support image input' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' },
        });
      }
      return sse([{ choices: [{ index: 0, delta: { content: '看到了' } }] }]);
    },
  });
  try {
    await ai.saveSettings(config);
    const ok = await ai.probeVision();
    assert.equal(ok.ok, true);
    assert.equal(ok.supportsImages, true);
    assert.match(ok.message, /收图/);
    const again = await ai.probeVision();
    assert.deepEqual(again, ok);
    assert.equal(calls, 1, '同一套配置只探一次');

    mode = 'reject';
    const no = await ai.probeVision({ apiKey: 'another-secret' });
    assert.equal(no.ok, true);
    assert.equal(no.supportsImages, false);
    assert.match(no.message, /不收图片/);
  } finally {
    ai.dispose();
    rmSync(home, { recursive: true, force: true });
  }
});
