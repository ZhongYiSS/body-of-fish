/**
 * 嗓子四块（core/voice-presets.ts）：菜单与设置页共用的一份口径。
 * 重点钉三件事：切块只换当前生效那套（别的块字段一个不丢）、第一次切到空块只摆协议、
 * 入参不被就地改。
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  VOICE_PICKS,
  applyVoicePick,
  nextVoicePick,
  pickByProtocol,
  pickOf,
  presetOf,
  ttsFromPreset,
  voiceFieldsOf,
  voicePickWord,
  type VoicePick,
} from './voice-presets';

const asDict = (v: unknown): Record<string, unknown> => v as Record<string, unknown>;

describe('嗓子四块：叫法与循环', () => {
  it('四块的菜单叫法', () => {
    assert.deepEqual(VOICE_PICKS.map((p) => voicePickWord(p)), ['模型直连', '本地 TTS', 'Windows', 'Edge']);
  });

  it('按 模型直连 → 本地 TTS → Windows → Edge → 模型直连 循环', () => {
    assert.deepEqual(VOICE_PICKS.map((p) => nextVoicePick(p)), ['tts', 'windows', 'edge', 'model']);
  });
});

describe('嗓子四块：读现在那套字段', () => {
  it('扁的形态直接取，空串不写', () => {
    const fields = voiceFieldsOf({ endpoint: 'http://a', model: '', protocol: 'sovits' });
    assert.deepEqual(fields, { endpoint: 'http://a', protocol: 'sovits' });
  });

  it('嵌套形态（{backend:{…}}）取里层，扁的字段被忽略', () => {
    const flat = voiceFieldsOf({ endpoint: 'outer', backend: { endpoint: 'inner', model: 'm1' } });
    assert.deepEqual(flat, { endpoint: 'inner', model: 'm1' });
  });

  it('不是对象 / 是数组 → 空对象', () => {
    assert.deepEqual(voiceFieldsOf(null), {});
    assert.deepEqual(voiceFieldsOf('x'), {});
    assert.deepEqual(voiceFieldsOf([]), {});
  });

  it('按协议反推块：system→Windows，edge→Edge，sovits→本地 TTS，其余→模型直连', () => {
    assert.equal(pickByProtocol({ protocol: 'system' }), 'windows');
    assert.equal(pickByProtocol({ protocol: 'edge' }), 'edge');
    assert.equal(pickByProtocol({ protocol: 'sovits' }), 'tts');
    assert.equal(pickByProtocol({ protocol: 'openai' }), 'model');
    assert.equal(pickByProtocol(undefined), 'model');
  });

  it('pickOf：voice.pick 合法就听它，不合法（或没配）按协议反推', () => {
    assert.equal(pickOf({ voice: { pick: 'edge' } }, { protocol: 'sovits' }), 'edge');
    assert.equal(pickOf({ voice: { pick: 'gpt' } }, { protocol: 'sovits' }), 'tts');
    assert.equal(pickOf(undefined, { protocol: 'system' }), 'windows');
  });

  it('presetOf 与 voiceFieldsOf 同口径', () => {
    const tts = { backend: { endpoint: 'http://b', protocol: 'sovits' } };
    assert.deepEqual(presetOf(tts), voiceFieldsOf(tts));
  });
});

describe('嗓子四块：写成配置形态', () => {
  it('模型直连 → remote + 地址/模型/密钥，缺的字段补空串（不丢键）', () => {
    const tts = ttsFromPreset('model', { baseUrl: ' http://x ', model: 'gpt-4o-mini' });
    assert.deepEqual(tts, { enabled: true, kind: 'remote', baseUrl: 'http://x', model: 'gpt-4o-mini', apiKey: '' });
  });

  it('本地 TTS → local + 协议强制 sovits，带参考音频与提示文本', () => {
    const tts = ttsFromPreset('tts', { endpoint: 'http://t', model: 'm', refAudioPath: 'a.wav', promptText: '嗨' });
    assert.equal(tts.kind, 'local');
    assert.equal(tts.protocol, 'sovits');
    assert.equal(tts.refAudioPath, 'a.wav');
    assert.equal(tts.promptText, '嗨');
  });

  it('Windows / Edge → local、不要地址、协议分别是 system / edge', () => {
    const win = ttsFromPreset('windows', { endpoint: 'http://ignored', model: 'Huihui' });
    assert.deepEqual(win, { enabled: true, kind: 'local', endpoint: '', model: 'Huihui', protocol: 'system' });
    assert.equal(ttsFromPreset('edge', {}).protocol, 'edge');
  });
});

describe('嗓子四块：切块 applyVoicePick', () => {
  it('切走时把当前这套快照回它自己那块，再套用目标那块；入参不被就地改', () => {
    const config = {
      model: { chatModel: 'keep', tts: { enabled: true, kind: 'remote', baseUrl: 'http://m', model: 'old' } },
      voice: { pick: 'model', presets: { tts: { endpoint: 'http://t', model: 'tts-model' } } },
    };
    const before = JSON.stringify(config);
    const next = applyVoicePick(config, 'tts');
    assert.equal(JSON.stringify(config), before);
    const nextModel = asDict(next.model);
    const tts = asDict(nextModel.tts);
    assert.equal(tts.protocol, 'sovits');
    assert.equal(tts.endpoint, 'http://t');
    const voice = asDict(next.voice);
    assert.equal(voice.pick, 'tts');
    const presets = asDict(voice.presets);
    assert.equal(asDict(presets.model).baseUrl, 'http://m');
    assert.equal(asDict(presets.model).model, 'old');
    assert.equal(nextModel.chatModel, 'keep');
  });

  it('已经存过的块优先于当前快照（快照只补缺）', () => {
    const config = {
      model: { tts: { enabled: true, kind: 'remote', baseUrl: 'http://live', model: 'live-model' } },
      voice: { pick: 'model', presets: { model: { model: 'stored-model' } } },
    };
    const presets = asDict(asDict(applyVoicePick(config, 'edge').voice).presets);
    assert.equal(asDict(presets.model).model, 'stored-model');
    assert.equal(asDict(presets.model).baseUrl, 'http://live');
  });

  it('第一次切到一个空块：只摆对协议，不带上一块的地址', () => {
    const config = { model: { tts: { enabled: true, kind: 'remote', baseUrl: 'http://old', model: 'x' } } };
    const tts = asDict(asDict(applyVoicePick(config, 'windows').model).tts);
    assert.equal(tts.protocol, 'system');
    assert.equal(tts.endpoint, '');
    assert.equal(tts.baseUrl, undefined);
    assert.equal(asDict(applyVoicePick(config, 'windows').voice).pick, 'windows');
  });

  it('配置里没有 model / voice 段也不炸', () => {
    const next = applyVoicePick({}, 'model' as VoicePick);
    const tts = asDict(asDict(next.model).tts);
    assert.equal(tts.kind, 'remote');
    assert.equal(tts.baseUrl, '');
    assert.equal(asDict(next.voice).pick, 'model');
  });
});
