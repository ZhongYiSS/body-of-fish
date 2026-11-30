/**
 * GPT-SoVITS 的地址拼装（core/adapters/gpt-sovits.ts 的 sovitsTtsUrl）：
 * 端点允许写 `http://127.0.0.1:9880`、带尾斜杠、或已经带 `/tts`；参数全部走查询串。
 * 拼错的症状是「本鱼嗓子不响」——用户直接听得见。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sovitsTtsUrl } from './gpt-sovits';

const url = (endpoint: string, text: string, extra: Record<string, unknown> = {}) =>
  new URL(sovitsTtsUrl({ endpoint, ...extra }, text));

describe('GPT-SoVITS：地址归一', () => {
  it('裸地址 / 带尾斜杠 / 已经带 /tts 都拼成同一个入口', () => {
    for (const endpoint of ['http://127.0.0.1:9880', 'http://127.0.0.1:9880/', 'http://127.0.0.1:9880/tts']) {
      assert.equal(url(endpoint, '嗨').pathname, '/tts');
    }
  });

  it('/tts 大小写不敏感，不重复拼（原样保留用户写的大小写）', () => {
    const p = url('http://127.0.0.1:9880/TTS', '嗨').pathname;
    assert.equal(p.toLowerCase(), '/tts');
    assert.equal(p.toLowerCase().endsWith('/tts/tts'), false);
  });
});

describe('GPT-SoVITS：查询串', () => {
  it('默认参数齐全：中文、cut5、wav、不流式、语速 1', () => {
    const u = url('http://h:9880', '你好');
    const p = u.searchParams;
    assert.equal(p.get('text'), '你好');
    assert.equal(p.get('text_lang'), 'zh');
    assert.equal(p.get('prompt_lang'), 'zh');
    assert.equal(p.get('text_split_method'), 'cut5');
    assert.equal(p.get('media_type'), 'wav');
    assert.equal(p.get('streaming_mode'), 'false');
    assert.equal(p.get('speed_factor'), '1');
    assert.equal(p.get('ref_audio_path'), '');
    assert.equal(p.get('prompt_text'), '');
  });

  it('参考音频、提示文本、语言、语速都按给的写；文本里的特殊字符会编码', () => {
    const u = url('http://h:9880', 'a&b c', {
      refAudioPath: 'D:/音/参考.wav',
      promptText: '这是参考',
      textLang: 'ja',
      promptLang: 'en',
      speedFactor: 1.2,
    });
    assert.equal(u.searchParams.get('text'), 'a&b c');
    assert.equal(u.searchParams.get('ref_audio_path'), 'D:/音/参考.wav');
    assert.equal(u.searchParams.get('prompt_text'), '这是参考');
    assert.equal(u.searchParams.get('text_lang'), 'ja');
    assert.equal(u.searchParams.get('prompt_lang'), 'en');
    assert.equal(u.searchParams.get('speed_factor'), '1.2');
    assert.match(u.search, /text=a%26b\+c/);
  });
});
