/**
 * OpenAI 兼容适配器的纯函数（core/adapters/openai-compat.ts）：拼地址、认图格式、
 * 包 data URL、把 HTTP 失败翻成人话、从响应体里抠文本。
 * 这几处一旦错了，症状是「看一眼送错格式被拒」「key 明明对却报鉴权」——用户直接看得见。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ModelCallError,
  chatCompletionsUrl,
  extractText,
  mapHttpError,
  sniffImageMime,
  toDataUrl,
} from './openai-compat';

const bytes = (...list: number[]) => Uint8Array.from(list);

describe('拼地址：chatCompletionsUrl', () => {
  it('容忍结尾斜杠与空白', () => {
    assert.equal(chatCompletionsUrl('https://api.test/v1'), 'https://api.test/v1/chat/completions');
    assert.equal(chatCompletionsUrl('  https://api.test/v1///  '), 'https://api.test/v1/chat/completions');
  });

  it('已经带全路径就不再拼第二次', () => {
    assert.equal(
      chatCompletionsUrl('https://api.test/v1/chat/completions'),
      'https://api.test/v1/chat/completions',
    );
  });

  it('本机地址同样规则（不替用户猜要不要 /v1）', () => {
    assert.equal(chatCompletionsUrl('http://127.0.0.1:1234'), 'http://127.0.0.1:1234/chat/completions');
  });
});

describe('认图格式：sniffImageMime', () => {
  it('JPEG / PNG / GIF / WEBP 各认各的', () => {
    assert.equal(sniffImageMime(bytes(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
    assert.equal(sniffImageMime(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a)), 'image/png');
    assert.equal(sniffImageMime(bytes(0x47, 0x49, 0x46, 0x38)), 'image/gif');
    const webp = bytes(0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50);
    assert.equal(sniffImageMime(webp), 'image/webp');
  });

  it('认不出来就按 PNG（我们只会出这两样），空数组也不炸', () => {
    assert.equal(sniffImageMime(new Uint8Array(0)), 'image/png');
    assert.equal(sniffImageMime(bytes(1, 2, 3)), 'image/png');
  });
});

describe('包 data URL：toDataUrl', () => {
  it('默认 image/png，字节走 base64', () => {
    const url = toDataUrl(bytes(1, 2, 3));
    assert.equal(url, 'data:image/png;base64,' + Buffer.from(bytes(1, 2, 3)).toString('base64'));
  });

  it('认出来的 JPEG 要真的写成 image/jpeg', () => {
    const jpeg = bytes(0xff, 0xd8, 0xff, 0xe0);
    assert.ok(toDataUrl(jpeg, sniffImageMime(jpeg)).startsWith('data:image/jpeg;base64,'));
  });
});

describe('把失败翻成人话：mapHttpError', () => {
  it('401 / 403 → auth，并带上对面原话', () => {
    const err = mapHttpError(401, '{"error":"invalid key"}');
    assert.ok(err instanceof ModelCallError);
    assert.equal(err.code, 'auth');
    assert.match(err.message, /key 不被认可（HTTP 401）/);
    assert.match(err.message, /invalid key/);
  });

  it('404 点名地址或模型名，并提示要不要带 /v1', () => {
    const err = mapHttpError(404, '');
    assert.equal(err.code, 'endpoint-down');
    assert.match(err.message, /地址或模型名不对（HTTP 404）/);
    assert.match(err.message, /\/v1/);
    assert.ok(!err.message.includes('：'), '没有原始报文就不该留空冒号');
  });

  it('429 与 5xx 都算对面挂了，但话不一样', () => {
    assert.match(mapHttpError(429, '').message, /限流或没额度/);
    assert.equal(mapHttpError(429, '').code, 'endpoint-down');
    assert.match(mapHttpError(503, 'busy').message, /对面服务出错（HTTP 503）：busy/);
  });

  it('其余状态码折 bad-response，原始报文截到 200 字', () => {
    const err = mapHttpError(418, 'x'.repeat(500));
    assert.equal(err.code, 'bad-response');
    assert.match(err.message, /调用失败（HTTP 418）/);
    assert.equal(err.message.length < 260, true);
  });
});

describe('抠文本：extractText', () => {
  it('content 是字符串：trim 后返回', () => {
    assert.equal(extractText({ choices: [{ message: { content: '  你好  ' } }] }), '你好');
  });

  it('content 是分段数组：字符串段与 {text} 段拼起来', () => {
    const json = { choices: [{ message: { content: ['一', { text: '二' }, { type: 'image_url' }] } }] };
    assert.equal(extractText(json), '一二');
  });

  it('老式 completions 的 choice.text 也认', () => {
    assert.equal(extractText({ choices: [{ text: ' 补全 ' }] }), '补全');
  });

  it('什么都没有（或压根不是对象）→ 空串，不抛', () => {
    assert.equal(extractText({}), '');
    assert.equal(extractText({ choices: [] }), '');
    assert.equal(extractText(null), '');
    assert.equal(extractText('x'), '');
  });
});
