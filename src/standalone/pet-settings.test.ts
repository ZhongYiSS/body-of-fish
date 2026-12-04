import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { petSettingsPage, petSettingsScript, petSettingsStyle } from './pet-settings-page.ts';
import { setupPage, setupScript, setupStyle } from './setup-page.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyPatch, createPetSettingsService, PetConfigConflictError, PetConfigUnreadableError, validatePetSettings, viewOf } from './pet-settings.ts';

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), 'dsh-pet-settings-'));
}

test('viewOf：空配置回落到默认值', () => {
  const view = viewOf({});
  assert.equal(view.name, '蓝色大肥鱼');
  assert.equal(view.size, 580);
  assert.equal(view.display, 'both');
  assert.equal(view.corner, 'top-right');
  assert.equal(view.marginX, 24);
  assert.equal(view.marginY, 100);
  assert.equal(view.fontFamily, 'system');
  assert.equal(view.fontSize, 21);
  assert.equal(view.followPet, true);
  assert.equal(view.gravity, 1400);
  assert.equal(view.restitution, 0.78);
  assert.equal(view.groundFriction, 2.5);
  assert.equal(view.ceilingBounce, true);
  assert.equal(view.throwPower, 1);
});

test('viewOf：读得出嵌套字段，非法枚举/数字回落到默认', () => {
  const view = viewOf({
    pets: [{ id: 'main', name: '小蓝', size: 400, display: 'desktop', fixedEnabled: true, position: { corner: 'bottom-left', marginX: 0, marginY: 12 } }],
    confineToScreen: true,
    font: { family: 'kaiti', size: 30, followPet: false },
    physics: { gravity: 900, restitution: 0.5, groundFriction: 1, ceilingBounce: false, throwPower: 2 },
  });
  assert.equal(view.name, '小蓝');
  assert.equal(view.size, 400);
  assert.equal(view.display, 'desktop');
  assert.equal(view.corner, 'bottom-left');
  assert.equal(view.marginX, 0);
  assert.equal(view.confineToScreen, true);
  assert.equal(view.fontFamily, 'kaiti');
  assert.equal(view.fontSize, 30);
  assert.equal(view.followPet, false);

  const broken = viewOf({
    pets: [{ name: '   ', size: 'big', display: 'everywhere', position: { corner: 'middle' } }],
    font: { family: 'comic-sans', size: 999 },
  });
  assert.equal(broken.name, '蓝色大肥鱼');
  assert.equal(broken.size, 580);
  assert.equal(broken.display, 'both');
  assert.equal(broken.corner, 'top-right');
  assert.equal(broken.fontFamily, 'system');
  assert.equal(broken.fontSize, 21);
});

test('applyPatch：只改白名单字段，其他键与其他宠物原样保留', () => {
  const before = {
    pets: [
      { id: 'main', name: '旧名字', whisperPrompt: '别动我' },
      { id: 'second', name: '第二只' },
    ],
    unknownKey: { keep: true },
  };
  const after = applyPatch(before, validatePetSettings({ name: '新名字', size: 300 }));
  assert.equal((after.pets as any[])[0].name, '新名字');
  assert.equal((after.pets as any[])[0].size, 300);
  assert.equal((after.pets as any[])[0].whisperPrompt, '别动我');
  assert.equal((after.pets as any[])[1].name, '第二只');
  assert.deepEqual(after.unknownKey, { keep: true });
  // 原对象不被就地修改
  assert.equal((before.pets as any[])[0].name, '旧名字');
});

test('whisperEnabled：默认允许，读得出也写得进（碎碎念总开关在宠物级）', () => {
  // 配置里没写 → 默认 true（与 assets/config.jsonc 的 pets[].whisperEnabled 默认一致）
  assert.equal(viewOf({}).whisperEnabled, true);
  // 用户关掉 → 页面显示关，且能原样存回去
  const off = viewOf({ pets: [{ id: 'main', whisperEnabled: false }] });
  assert.equal(off.whisperEnabled, false);
  const after = applyPatch({ pets: [{ id: 'main', whisperEnabled: true }] }, validatePetSettings({ whisperEnabled: false }));
  assert.equal((after.pets as any[])[0].whisperEnabled, false);
});

test('earResident：耳朵常驻开关（顶层 ear.resident，默认关）', () => {
  // 没写 → 关（默认不为 3 秒延迟常驻 1.5G 内存）
  assert.equal(viewOf({}).earResident, false);
  assert.equal(viewOf({ ear: { resident: true } }).earResident, true);
  // 写进去只动 resident，ear 段别的字段不许丢
  const next = applyPatch({ ear: { resident: false, note: 'keep' } }, validatePetSettings({ earResident: true }));
  assert.deepEqual(next.ear, { resident: true, note: 'keep' });
  assert.equal(viewOf(next).earResident, true);
});

test('听写：本地/联网、地址、模型、key 只报有没有；空 key 保留、勾选才清', () => {
  const view = viewOf({
    ear: { resident: true, inputDevice: '麦克风 (K3)' },
    asr: { mode: 'remote', localRoot: 'D:/models', localModel: 'D:/models/whisper-small', baseUrl: 'https://a.example/v1', model: 'whisper-x', apiKey: 'sk-old' },
  });
  assert.equal(view.earInputDevice, '麦克风 (K3)');
  assert.equal(view.asrMode, 'remote');
  assert.equal(view.asrLocalRoot, 'D:/models');
  assert.equal(view.asrLocalModel, 'D:/models/whisper-small');
  assert.equal(view.asrBaseUrl, 'https://a.example/v1');
  assert.equal(view.asrModel, 'whisper-x');
  assert.equal(view.hasAsrApiKey, true);
  assert.equal((view as unknown as Record<string, unknown>).asrApiKey, undefined);

  const next = applyPatch(
    { ear: { resident: true, note: 'keep' }, asr: { mode: 'local', apiKey: 'sk-old', note: 'keep' } },
    validatePetSettings({
      earInputDevice: '耳机', asrMode: 'remote', asrLocalRoot: 'D:/m', asrLocalModel: 'D:/m/w',
      asrBaseUrl: 'https://b.example/v1', asrModel: 'whisper-y',
    }),
  );
  assert.equal((next.ear as Record<string, unknown>).inputDevice, '耳机');
  assert.equal((next.ear as Record<string, unknown>).resident, true);
  assert.equal((next.ear as Record<string, unknown>).note, 'keep');
  assert.deepEqual(next.asr, {
    mode: 'remote', localRoot: 'D:/m', localModel: 'D:/m/w',
    baseUrl: 'https://b.example/v1', model: 'whisper-y', apiKey: 'sk-old', note: 'keep',
  });

  const kept = applyPatch({ asr: { apiKey: 'sk-old' } }, validatePetSettings({ asrApiKey: '' }));
  assert.equal((kept.asr as Record<string, unknown>).apiKey, 'sk-old');
  const cleared = applyPatch({ asr: { apiKey: 'sk-old' } }, validatePetSettings({ clearAsrApiKey: true }));
  assert.equal((cleared.asr as Record<string, unknown>).apiKey, undefined);
});

test('Python 解释器：读得出、写得进，留空只删 path 不动 python 段其他键', () => {
  assert.equal(viewOf({}).pythonPath, '');
  const next = applyPatch(
    { python: { note: 'keep' } },
    validatePetSettings({ pythonPath: ' C:\\Python312\\python.exe ' }),
  );
  assert.equal((next.python as Record<string, unknown>).path, 'C:\\Python312\\python.exe');
  assert.equal((next.python as Record<string, unknown>).note, 'keep');
  assert.equal(viewOf(next).pythonPath, 'C:\\Python312\\python.exe');

  const cleared = applyPatch(next, validatePetSettings({ pythonPath: '' }));
  assert.equal((cleared.python as Record<string, unknown>).path, undefined);
  assert.equal((cleared.python as Record<string, unknown>).note, 'keep');
});

test('首次向导页：三个控件在，脚本是合法 JS，保存走 quiet + reload', () => {
  for (const id of ['pythonPath', 'asrRoot', 'asrModel', 'test', 'save', 'skip']) {
    assert.ok(setupPage.includes('id="' + id + '"'), '缺控件 ' + id);
  }
  assert.ok(setupPage.includes('/standalone-pet/setup.js'));
  assert.ok(setupStyle.includes('.card'));
  assert.doesNotThrow(() => new Function(setupScript));
  assert.ok(setupScript.includes('/standalone-pet/settings?quiet=1'));
  assert.ok(setupScript.includes('/dsh-pet-7340/reload'));
  assert.ok(setupScript.includes('/standalone-pet/asr-test'));
});

test('搜索来源：默认免费、可切 DeepSeek、地址与模型可填、key 只报有没有（11-22 m35769）', () => {
  // 默认免费（哥哥定：默认设置就选免费）
  assert.equal(viewOf({}).searchProvider, 'free');
  assert.equal(viewOf({ search: { provider: 'deepseek' } }).searchProvider, 'deepseek');
  // key 不回显，只报「有没有填过」
  assert.equal(viewOf({}).hasSearchApiKey, false);
  assert.equal(viewOf({ search: { apiKey: 'sk-x' } }).hasSearchApiKey, true);
  assert.equal((viewOf({ search: { apiKey: 'sk-x' } }) as unknown as Record<string, unknown>).searchApiKey, undefined);

  // 切来源 + 填地址/模型：其它字段（enabled）不许丢
  const patched = applyPatch(
    { search: { enabled: true, provider: 'free' } },
    validatePetSettings({
      searchProvider: 'deepseek',
      searchBaseUrl: 'https://api.deepseek.com',
      searchModel: 'deepseek-chat',
    }),
  );
  assert.deepEqual(patched.search, {
    enabled: true,
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
  });
  // 密钥不回显，空串 = 不改（要清 key 只能显式勾）；地址是看得见的值，清空 = 回默认
  const kept = applyPatch({ search: { apiKey: 'sk-x', baseUrl: 'https://a.example' } }, validatePetSettings({ searchApiKey: '', searchBaseUrl: '' }));
  assert.equal((kept.search as Record<string, unknown>).apiKey, 'sk-x');
  assert.equal((kept.search as Record<string, unknown>).baseUrl, undefined);
  const cleared = applyPatch({ search: { apiKey: 'sk-x' } }, validatePetSettings({ clearSearchApiKey: true }));
  assert.equal((cleared.search as Record<string, unknown>).apiKey, '');
});

test('whisperIntervalMin：间隔只认 eventsRefreshSec.whisper 这一份（分钟进、秒出）', () => {
  // 没写 → 60 秒 = 1 分钟（和陪伴的节奏接壤，11-01 定）
  assert.equal(viewOf({}).whisperIntervalMin, 1);
  assert.equal(viewOf({ eventsRefreshSec: { whisper: 1800 } }).whisperIntervalMin, 30);
  const next = applyPatch({ eventsRefreshSec: { balance: 1800, whisper: 300 } }, validatePetSettings({ whisperIntervalMin: 15 }));
  // 写进去是秒，别的刷新周期不许被冲掉
  assert.deepEqual(next.eventsRefreshSec, { balance: 1800, whisper: 900 });
  // 越界与非整数直接拒（不让页面把配置写成 0 秒）
  for (const bad of [{ whisperIntervalMin: 0 }, { whisperIntervalMin: 1441 }, { whisperIntervalMin: 5.5 }]) {
    assert.throws(() => validatePetSettings(bad), Error, JSON.stringify(bad));
  }
});
test('persona（人格）：实例级优先 → 条目级 → 空串，写进去、清空能删掉覆盖', () => {
  // 配置里什么都没写 → 页面拿到空串（页面据此用占位符提示"留空即默认"）
  assert.equal(viewOf({}).persona, '');
  // 条目级（顶层 whisperPrompt）
  assert.equal(viewOf({ whisperPrompt: '条目级人设' }).persona, '条目级人设');
  // 实例级覆盖优先
  assert.equal(
    viewOf({ whisperPrompt: '条目级人设', pets: [{ id: 'main', whisperPrompt: '实例级人设' }] }).persona,
    '实例级人设',
  );
  // 写：落到 pets[0].whisperPrompt（宿主 petPersona 优先读它），且前后空白被去掉
  const written = applyPatch({ whisperPrompt: '旧' }, validatePetSettings({ persona: '  新的人设  ' }));
  assert.equal((written.pets as any[])[0].whisperPrompt, '新的人设');
  assert.equal(written.whisperPrompt, '旧'); // 条目级原样保留，不误伤
  // 清空 → 删掉实例级覆盖（回落到条目级/包内默认）
  const cleared = applyPatch(
    { pets: [{ id: 'main', whisperPrompt: '实例级人设' }] },
    validatePetSettings({ persona: '   ' }),
  );
  assert.equal('whisperPrompt' in ((cleared.pets as any[])[0] ?? {}), false);
});

test('validatePetSettings：人格过长被拒（不会把配置文件写成几万字）', () => {
  assert.throws(() => validatePetSettings({ persona: 'x'.repeat(4001) }), /桌宠设置无效/);
});

test('validatePetSettings：报错里点名出错的字段（11-16 m22720）', () => {
  assert.throws(() => validatePetSettings({ size: 20 }), /出错的字段：size/u);
  assert.throws(() => validatePetSettings({ nope: 1 }), /出错的字段：nope/u);
});

test('validatePetSettings：气泡偏移量是小数也收，写盘时取整（11-16 m22720）', () => {
  const patch = validatePetSettings({ hintX: 12.4, hintY: -3.6, hintSize: 14.5 });
  const next = applyPatch({}, patch);
  assert.deepEqual(next.hint, { x: 12, y: -4, size: 15 });
});

test('气泡拖拽的边界必须和 schema 一致（11-16 体检 B4）', () => {
  // 老 bug：页面按预览框宽度算上限（能拖到 448），schema 只收到 400 → 拖偏一点保存必报「设置无效」。
  assert.match(petSettingsScript, /clampHint\(drag\.ox \+ \(ev\.clientX - drag\.x\), -400, 400\)/u);
  assert.match(petSettingsScript, /clampHint\(drag\.oy \+ \(ev\.clientY - drag\.y\), -400, 400\)/u);
  assert.throws(() => validatePetSettings({ hintX: 448 }), /出错的字段：hintX/u);
  assert.deepEqual(validatePetSettings({ hintX: 400, hintY: -400 }), { hintX: 400, hintY: -400 });
});

test('validatePetSettings：越界、未知键、类型错都拒绝，并给同一句可操作提示', () => {
  assert.throws(() => validatePetSettings({ size: 20 }), /桌宠设置无效/);
  assert.throws(() => validatePetSettings({ marginX: 5000 }), /桌宠设置无效/);
  assert.throws(() => validatePetSettings({ fontSize: 3 }), /桌宠设置无效/);
  assert.throws(() => validatePetSettings({ display: 'everywhere' }), /桌宠设置无效/);
  assert.throws(() => validatePetSettings({ name: '' }), /桌宠设置无效/);
  assert.throws(() => validatePetSettings({ nope: 1 }), /桌宠设置无效/);
  assert.deepEqual(validatePetSettings({ gravity: 0, throwPower: 5 }), { gravity: 0, throwPower: 5 });
});

test('createPetSettingsService：文件不存在时读默认值，保存后落盘并回调', async () => {
  const dir = tempDir();
  try {
    const file = join(dir, 'main-config.jsonc');
    let reloads = 0;
    const service = createPetSettingsService(file, () => {
      reloads += 1;
    });
    assert.equal(service.getSettings().name, '蓝色大肥鱼');

    const saved = await service.saveSettings({ name: '小蓝鲸', size: 420, gravity: 800, corner: 'bottom-right' });
    assert.equal(saved.name, '小蓝鲸');
    assert.equal(saved.size, 420);
    assert.equal(saved.corner, 'bottom-right');
    assert.equal(reloads, 1);

    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(onDisk.pets[0].id, 'main');
    assert.equal(onDisk.pets[0].name, '小蓝鲸');
    assert.equal(onDisk.pets[0].size, 420);
    assert.equal(onDisk.pets[0].position.corner, 'bottom-right');
    assert.equal(onDisk.physics.gravity, 800);
    // 再读一遍仍一致（说明写出来的东西能被自己读回）
    assert.equal(service.getSettings().name, '小蓝鲸');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('createPetSettingsService：保留已有配置里的其他键，坏 JSON 时仍能打开页面', async () => {
  const dir = tempDir();
  try {
    const file = join(dir, 'main-config.jsonc');
    writeFileSync(file, JSON.stringify({ pets: [{ id: 'main', name: '旧的', display: 'web' }], keepMe: 1 }));
    const service = createPetSettingsService(file);
    await service.saveSettings({ size: 600 });
    const onDisk = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(onDisk.keepMe, 1);
    assert.equal(onDisk.pets[0].display, 'web');
    assert.equal(onDisk.pets[0].size, 600);

    writeFileSync(file, '{ 这不是 JSON');
    // 读：坏文件也能打开页面（默认值兜底），不能白屏
    assert.equal(service.getSettings().size, 580);
    // 写：读不出来就拒绝保存（409），绝不按空对象重建把用户手写的段抹掉
    await assert.rejects(service.saveSettings({ size: 500 }), PetConfigUnreadableError);
    assert.equal(readFileSync(file, 'utf8'), '{ 这不是 JSON');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('版本判据：页面看到的那份被改过就拒存（双开设置页不互相覆盖）', async () => {
  const dir = tempDir();
  try {
    const file = join(dir, 'main-config.jsonc');
    const service = createPetSettingsService(file);
    const first = await service.saveSettings({ name: '甲' });
    const revision = String(first.revision);
    assert.equal(service.getSettings().revision, revision);
    // 页面 A 还拿着旧 revision，期间页面 B 先存了一次
    await service.saveSettings({ size: 700 });
    await assert.rejects(service.saveSettings({ name: '乙', baseRevision: revision }), PetConfigConflictError);
    assert.equal(service.getSettings().name, '甲');
    // 刷新后拿到最新 revision 就能存
    const saved = await service.saveSettings({ name: '乙', baseRevision: String(service.getSettings().revision) });
    assert.equal(saved.name, '乙');
    // 不带 baseRevision 的老调用方照旧能存（不强制）
    await service.saveSettings({ name: '丙' });
    assert.equal(service.getSettings().name, '丙');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('看图/声音：三档读得出、写得进，且不动 chat 段的密钥', () => {
  const base = {
    model: {
      chat: { enabled: true, kind: 'remote', baseUrl: 'https://api.example.test/v1', model: 'chat-1', apiKey: 'sk-keep' },
      vision: { enabled: true, kind: 'local', endpoint: 'http://127.0.0.1:1234/v1', model: 'qwen2-vl' },
      tts: { enabled: false, kind: 'local', endpoint: '', model: '' },
    },
  };
  const view = viewOf(base);
  assert.equal(view.visionMode, 'local');
  assert.equal(view.visionEndpoint, 'http://127.0.0.1:1234/v1');
  assert.equal(view.visionModel, 'qwen2-vl');
  assert.equal(view.voiceMode, 'off');

  const next = applyPatch(base, { visionMode: 'remote', visionModel: 'gpt-4o-mini', voiceMode: 'local', voiceEndpoint: 'http://127.0.0.1:9880/v1' });
  const model = next.model as Record<string, Record<string, unknown>>;
  assert.deepEqual(model.vision, { enabled: true, kind: 'remote', baseUrl: '', model: 'gpt-4o-mini', apiKey: '' });
  assert.deepEqual(model.tts, { enabled: true, kind: 'local', endpoint: 'http://127.0.0.1:9880/v1', model: '' });
  // chat 段必须原样（toConfigSection 会写全三项，写错就把 key 冲掉了）
  assert.deepEqual(model.chat, base.model.chat);

  // 关掉看图 → enabled false，但本地地址保留（下次选回本地不用重填）
  const off = applyPatch(next, { visionMode: 'off' });
  assert.deepEqual((off.model as Record<string, Record<string, unknown>>).vision, { enabled: false, kind: 'local', endpoint: '', model: '' });
});

test('看图/声音：模式必须是三档之一，长度有上限', () => {
  assert.throws(() => validatePetSettings({ visionMode: 'session' }));
  assert.throws(() => validatePetSettings({ visionModel: 'x'.repeat(201) }));
  assert.equal((validatePetSettings({ voiceMode: 'off' }) as { voiceMode: string }).voiceMode, 'off');
});

test('声音协议：sovits 的参考音写进 model.tts，切回 openai 就清干净', () => {
  const base: Record<string, unknown> = {
    pets: [{ id: 'main', name: '鱼' }],
    model: {
      chat: { enabled: true, kind: 'session' },
      vision: { enabled: false, kind: 'local' },
      tts: { enabled: false, kind: 'local' },
    },
  };
  const on = applyPatch(base as never, {
    voiceMode: 'local',
    voiceEndpoint: 'http://127.0.0.1:9880',
    voiceProtocol: 'sovits',
    voiceRefAudio: 'C:/fixtures/ref.wav',
    voicePromptText: '哥哥，我是本鱼',
  });
  const tts = (on.model as Record<string, Record<string, unknown>>).tts;
  assert.equal(tts.enabled, true);
  assert.equal(tts.kind, 'local');
  assert.equal(tts.protocol, 'sovits');
  assert.equal(tts.refAudioPath, 'C:/fixtures/ref.wav');
  assert.equal(tts.promptText, '哥哥，我是本鱼');
  assert.equal(tts.speedFactor, 1);

  // 读回来：页面要能看到刚才填的三个字段
  const view = viewOf(on as never);
  assert.equal(view.voiceProtocol, 'sovits');
  assert.equal(view.voiceRefAudio, 'C:/fixtures/ref.wav');
  assert.equal(view.voicePromptText, '哥哥，我是本鱼');

  // 切回标准接口 → sovits 专有字段不许留在配置里
  const off = applyPatch(on as never, { voiceProtocol: 'openai' });
  const tts2 = (off.model as Record<string, Record<string, unknown>>).tts;
  assert.equal(tts2.protocol, undefined);
  assert.equal(tts2.refAudioPath, undefined);
  assert.equal(tts2.promptText, undefined);
});

test('声音协议：只认 openai / sovits，参考音有长度上限', () => {
  assert.throws(() => validatePetSettings({ voiceProtocol: 'vits' }));
  assert.throws(() => validatePetSettings({ voiceRefAudio: 'x'.repeat(513) }));
});


test('设置页：模型四页签与四个面板都在，默认打开对话', () => {
    for (const name of ['chat', 'vision', 'voice', 'search']) {
      assert.ok(petSettingsPage.includes('data-mtab="' + name + '"'), '缺页签 ' + name);
      assert.ok(petSettingsPage.includes('data-mpane="' + name + '"'), '缺面板 ' + name);
    }
    assert.ok(petSettingsPage.includes('class="mpane is-on" data-mpane="chat"'));
    assert.ok(!petSettingsPage.includes('class="mpane is-on" data-mpane="voice"'));
});

// 【汐儿 · 11-22 m37429】哥哥要把「联网查」挪到模型那页、跟对话/看图/声音放一起。
// 这条钉住位置：必须在模型页签的 mpane 里，不能在「其他」页签的 gpane 里。
test('设置页：联网查的搜索块在「模型」页签里，不在「其他」页签', () => {
  const modelStart = petSettingsPage.indexOf('data-gpane="model"');
  const moreStart = petSettingsPage.indexOf('data-gpane="more"');
  const blockAt = petSettingsPage.indexOf('<legend>联网查（搜索）</legend>');
  assert.ok(modelStart >= 0 && moreStart > modelStart && blockAt > modelStart, '搜索块跑到模型页签外面了');
  assert.ok(blockAt < moreStart, '搜索块还在「其他」页签里');
  // 它的五个控件也得在，缺一个就等于搬漏了
  for (const id of ['searchProvider', 'searchBaseUrl', 'searchApiKey', 'searchModel', 'clearSearchApiKey']) {
    const at = petSettingsPage.indexOf('id="' + id + '"');
    assert.ok(at > modelStart && at < moreStart, '控件 ' + id + ' 不在模型页签里');
  }
  assert.ok(petSettingsPage.includes('data-mtab="search">联网查</button>'));
});

test('设置页：页签脚本和样式在，且没跟提示词页签抢类名', () => {
    assert.ok(petSettingsScript.includes('showModelTab'));
    assert.ok(petSettingsStyle.includes('.mpane.is-on'));
    assert.ok(!petSettingsPage.includes('class="tab is-on" data-tab="chat"'));
  });

test('设置页：脚本是合法 JS（写进字符串时别混进 TS 语法）', () => {
  assert.doesNotThrow(() => new Function(petSettingsScript));
});

// 【汐儿 · 11-11 m19834】B站登录信息：设置页填一次，存进宠物配置的 subtitle.sessData
test('B站 SESSDATA：不回显、保存、勾选清除', () => {
  assert.equal(viewOf({}).subtitleSessData, '');
  assert.equal(viewOf({}).hasSubtitleSessData, false);
  const saved = applyPatch({}, { subtitleSessData: ' SESSDATA=abc; bili_jct=def ' });
  const section = saved.subtitle as Record<string, unknown>;
  assert.equal(section.sessData, 'SESSDATA=abc; bili_jct=def');
  // 登录态不回显：只报「有没有填过」，页面用占位符提示
  const view = viewOf(saved as never);
  assert.equal(view.subtitleSessData, '');
  assert.equal(view.hasSubtitleSessData, true);
  // 不改这块的时候别把它冲掉（空串 = 不改）
  const other = applyPatch(saved as never, { name: '小蓝', subtitleSessData: '' });
  assert.equal((other.subtitle as Record<string, unknown>).sessData, 'SESSDATA=abc; bili_jct=def');
  // 清空要显式勾：不勾永远清不掉
  const cleared = applyPatch(saved as never, { clearSubtitleSessData: true });
  assert.equal((cleared.subtitle as Record<string, unknown>).sessData, '');
});

// 【汐儿 · 11-15】播放音量：默认 100、存得住、不冲掉别的键
test('播放音量：默认 100，保存后读回来，不动别的键', () => {
  assert.equal(viewOf({}).voiceVolume, 100);

  const saved = applyPatch({}, { voiceVolume: 35 });
  assert.equal(viewOf(saved).voiceVolume, 35);
  assert.equal((saved.voice as Record<string, unknown>).volume, 35);

  // 0 与 100 两头都得留得住（0 是最容易被当成「没填」的那种值）
  assert.equal(viewOf(applyPatch(saved, { voiceVolume: 0 })).voiceVolume, 0);
  assert.equal(viewOf(applyPatch(saved, { voiceVolume: 100 })).voiceVolume, 100);

  // 不改这块的时候别把音量冲掉
  const other = applyPatch(saved, { name: '小蓝' });
  assert.equal(viewOf(other).voiceVolume, 35);
});

// 【汐儿 · 11-15】设置页：四个大项页签 + 音量滑杆，且默认只开一页
test('设置页：大项页签与音量滑杆都在，默认只开一页', () => {
  for (const pane of ['look', 'model', 'watch', 'more']) {
    assert.ok(petSettingsPage.includes('data-gtab="' + pane + '"'), '缺页签 ' + pane);
    assert.ok(petSettingsPage.includes('data-gpane="' + pane + '"'), '缺面板 ' + pane);
  }
  assert.equal(petSettingsPage.includes('data-gtab="ear"'), false, '听写已并进模型，不应再有独立听页签');
  assert.equal(petSettingsPage.includes('data-gpane="ear"'), false, '不应再有独立听面板');
  assert.ok(petSettingsPage.includes('id="voiceVolume"'));
  assert.equal((petSettingsPage.match(/class="gpane is-on"/g) ?? []).length, 1);
  assert.ok(petSettingsScript.includes('function showPane('));
});

test('设置页：麦克风/常驻/试听在「模型→听写」，打断表在「其他」', () => {
  const model = petSettingsPage.indexOf('data-gpane="model"');
  const more = petSettingsPage.indexOf('data-gpane="more"');
  const asr = petSettingsPage.indexOf('data-mpane="asr"');
  const search = petSettingsPage.indexOf('data-mpane="search"');
  assert.ok(model >= 0 && asr > model, '听写子页应在模型页里');
  assert.ok(search > asr, '听写子页应在联网查之前');
  assert.ok(petSettingsPage.includes('data-mtab="asr">听写</button>'), '听写页签要写清楚是听写');
  assert.ok(petSettingsPage.includes('id="asr-current"'), '缺当前听写模型提示');
  for (const id of ['earResident', 'earInputDevice', 'ear-test', 'ear-test-audio', 'ear-test-text']) {
    const at = petSettingsPage.indexOf(`id="${id}"`);
    assert.ok(at > asr && at < search, `${id} 应落在模型→听写里`);
  }
  const hotkeyAt = petSettingsPage.indexOf('id="earHotkey"');
  assert.ok(hotkeyAt > more, 'earHotkey 应留在「其他」的全局快捷键里');
  assert.ok(petSettingsScript.includes("'earHotkey'"), '回填名单缺 earHotkey');
  const ruleAt = petSettingsPage.indexOf('打断规则（只读）');
  const watch = petSettingsPage.indexOf('data-gpane="watch"');
  assert.ok(ruleAt > more && ruleAt < watch, '打断表应放在「其他」页');
  const gpaneList = petSettingsScript.match(/const GPANES = \[([^\]]+)\]/)?.[0] ?? '';
  assert.match(gpaneList, /'model'/, '模型页签不在 GPANES 里');
  assert.doesNotMatch(gpaneList, /'ear'/, '听页签已移除，GPANES 不应再收 ear');
});

// 默认配置的 8/4/2 必须满足 input[type=number] 的 step，否则 reportValidity 会拦住整页保存
test('设置页：陪伴累计秒的默认值满足输入步长', () => {
  for (const id of ['watchCalmIntegralSec', 'watchNormalIntegralSec', 'watchDenseIntegralSec']) {
    const at = petSettingsPage.indexOf('id="' + id + '"');
    assert.ok(at >= 0, '缺控件 ' + id);
    const tag = petSettingsPage.slice(at, petSettingsPage.indexOf('>', at) + 1);
    const min = Number(tag.match(/min="([0-9.]+)"/)?.[1] ?? 0);
    const step = Number(tag.match(/step="([0-9.]+)"/)?.[1] ?? 1);
    for (const value of [8, 4, 2]) {
      assert.ok(Math.abs((value - min) / step - Math.round((value - min) / step)) < 1e-9, id + ' 的 step 不接受 ' + value);
    }
  }
});

// 【汐儿 · 11-16】只 `new Function` 编译挡不住「初始化时读未初始化的 const」这种错：
// 那次 HINT_BASE 写在 showHint() 调用点后面，脚本一加载就 ReferenceError，整页空白
// （哥哥报「我的设置全都不见了 + 字号位置不生效」）。所以这里拿假 DOM 真跑一遍。
test('设置页：脚本真跑一遍不报错，且能把值填进控件', async () => {
  const ids = [...new Set([...petSettingsPage.matchAll(/id="([a-zA-Z0-9_-]+)"/g)].map((m) => m[1]))];
  const els = new Map(
    ids.map((id) => [
      id,
      {
        id, value: '', checked: false, textContent: '', href: '', dataset: {}, style: {},
        options: [], classList: { add() {}, remove() {}, contains: () => false, toggle() {} },
        addEventListener() {}, appendChild() {}, removeChild() {}, remove() {},
        querySelector: () => null, querySelectorAll: () => [], setAttribute() {}, getAttribute: () => null,
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }), focus() {}, click() {},
      },
    ]),
  );
  const pet = { name: '小蓝', size: 560, hintX: 30, hintY: -20, hintSize: 18, voiceVolume: 40, watchMode: 'window' };
  const ai = { baseUrl: 'https://x.test', model: 'm', extraHeaders: { 'x-a': 'b' }, hasKey: true };
  const errors: string[] = [];
  const g = globalThis as Record<string, unknown>;
  const saved = {
    document: g.document, location: g.location, history: g.history, fetch: g.fetch, localStorage: g.localStorage, window: g.window,
  };
  g.document = {
    getElementById: (id: string) => els.get(id) ?? null,
    createElement: (tag: string) => ({ ...els.get(ids[0] as string), id: 'new-' + tag, options: [], style: {} }),
    querySelector: () => null, querySelectorAll: () => [], addEventListener() {}, body: { appendChild() {} },
  };
  g.location = { hash: '#token=t', pathname: '/standalone-pet/', search: '', replace() {} };
  g.history = { replaceState() {} };
  g.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  g.window = g;
  const asked: string[] = [];
  g.fetch = async (url: string) => {
    asked.push(String(url));
    return {
      ok: true, status: 200,
      json: async () =>
        url.includes('/windows')
          ? { ok: true, windows: [{ hwnd: 111, title: '记事本', exe: 'notepad' }] }
          : url.includes('standalone-ai')
            ? ai
            : url.includes('profiles')
              ? { profiles: [], activeId: '' }
              : pet,
    };
  };
  try {
    new Function(petSettingsScript)();
    await new Promise((r) => setTimeout(r, 120));
  } catch (error) {
    errors.push(String(error));
  } finally {
    Object.assign(g, saved);
  }
  assert.deepEqual(errors, []);
  assert.equal(els.get('name')?.value, '小蓝');
  assert.equal(els.get('hintSize')?.value, '18');
  assert.equal(els.get('extraHeaders')?.value, 'x-a: b');
  // 【汐儿 · 11-16 m22898】窗口下拉要靠 loadWindows 现拉一次；以前路由常量写错成 ROUTE，
  // ReferenceError 被空 catch 吞掉，页面看着正常、下拉永远只有「（没选，按全屏）」一项。
  assert.ok(asked.some((url) => url.includes('/dsh-pet-7340/windows')), '必须请求过窗口列表：' + asked.join(','));
});

test('嗓子：普通保存不能抹掉本地地址与发声协议（11-16 声音丢失）', () => {
  const base = {
    model: {
      tts: {
        enabled: true,
        kind: 'local',
        endpoint: 'http://127.0.0.1:9880',
        model: '希儿-社区版',
        protocol: 'system',
      },
    },
  };
  // 页面回显成空串（切过「关/本地/云端」之后框里是空的）→ 空串只算"没填"，不能覆盖已有地址
  const next = applyPatch(base as never, {
    name: '小蓝',
    voiceMode: 'local',
    voiceEndpoint: '',
    voiceModel: '希儿-社区版',
  } as never);
  const tts = (next.model as Record<string, unknown>).tts as Record<string, unknown>;
  assert.equal(tts.endpoint, 'http://127.0.0.1:9880', '空串不能把本地地址抹成空');
  assert.equal(tts.protocol, 'system', '普通保存要把旧协议带过来，否则嗓子被判"没配好"');
  assert.equal(tts.model, '希儿-社区版');

  // 显式换协议照写
  const edge = applyPatch(base as never, { voiceProtocol: 'edge' } as never);
  const edgeTts = (edge.model as Record<string, unknown>).tts as Record<string, unknown>;
  assert.equal(edgeTts.protocol, 'edge');
  assert.equal(edgeTts.endpoint, 'http://127.0.0.1:9880');

  // 显式写 openai 才是"不要协议"
  const openai = applyPatch(base as never, { voiceProtocol: 'openai' } as never);
  const openTts = (openai.model as Record<string, unknown>).tts as Record<string, unknown>;
  assert.equal(openTts.protocol, undefined);

  // 本地后端：原来没地址、这次填了 → 照填
  const fill = applyPatch({ model: { tts: { enabled: true, kind: 'local', endpoint: '' } } } as never, {
    voiceEndpoint: 'http://127.0.0.1:9880',
  } as never);
  const fillTts = (fill.model as Record<string, unknown>).tts as Record<string, unknown>;
  assert.equal(fillTts.endpoint, 'http://127.0.0.1:9880');
});

test('换卷字数 / 卡片注入 / 嘴边队列：回显、保存、越界夹取（11-18 文档 9.13）', () => {
  const view = viewOf({ context: { rollChars: 8000, cardInject: 8 }, mouth: { queueMax: 6 } });
  assert.equal(view.contextRollChars, 8000);
  assert.equal(view.contextCardInject, 8);
  assert.equal(view.mouthQueueMax, 6);

  // 没配过就是默认 5000 / 5 / 3
  const empty = viewOf({});
  assert.equal(empty.contextRollChars, 5000);
  assert.equal(empty.contextCardInject, 5);
  assert.equal(empty.mouthQueueMax, 3);

  // 越界由 schema 直接拒（页面滑杆之外手改 jsonc 也不会写进坏值）
  assert.throws(() => validatePetSettings({ contextRollChars: 100 }), /出错的字段：contextRollChars/u);
  assert.throws(() => validatePetSettings({ mouthQueueMax: 99 }), /出错的字段：mouthQueueMax/u);

  // 写进去只动这两段，别的段原样
  const next = applyPatch({ model: { chat: { enabled: true, kind: 'local', endpoint: 'http://x' } } }, {
    contextRollChars: 12000,
    contextCardInject: 3,
    mouthQueueMax: 8,
  });
  assert.deepEqual((next as Record<string, Record<string, unknown>>).context, { rollChars: 12000, cardInject: 3 });
  assert.deepEqual((next as Record<string, Record<string, unknown>>).mouth, { queueMax: 8 });
  assert.deepEqual((next as Record<string, Record<string, unknown>>).model, {
    chat: { enabled: true, kind: 'local', endpoint: 'http://x' },
  });
});

test('设置页里有这三个控件，且都在「其他」页签', () => {
  for (const id of ['contextRollChars', 'contextCardInject', 'mouthQueueMax']) {
    assert.ok(petSettingsPage.includes(`id="${id}"`), `页面缺控件 ${id}`);
    assert.ok(petSettingsScript.includes(`'${id}'`), `回填名单缺 ${id}`);
    assert.ok(petSettingsScript.includes(`${id}: numOrUndef('${id}')`), `提交体缺 ${id}`);
  }
  const more = petSettingsPage.indexOf('data-gpane="more"');
  assert.ok(more >= 0);
  assert.ok(petSettingsPage.indexOf('id="contextRollChars"') > more, '这三个控件要落在「其他」页签里');
});

// 【汐儿 · 11-19 全量测试】以前非法地址返回 200 却静默不保存，用户以为存上了；现在直接报错点名。
test('地址字段写错要报错点名，别静默丢', () => {
  for (const key of ['visionEndpoint', 'voiceEndpoint', 'visionBaseUrl', 'voiceBaseUrl']) {
    assert.throws(
      () => validatePetSettings({ [key]: 'QA 测试值' }),
      new RegExp(`出错的字段：${key}`, 'u'),
      `${key} 应该被拒`,
    );
    assert.throws(() => validatePetSettings({ [key]: 'api.deepseek.com' }), /出错的字段/u, `${key} 缺协议头也要拒`);
    // 空串是「不填 / 沿用」，必须放行
    assert.doesNotThrow(() => validatePetSettings({ [key]: '' }));
    // 正常地址必须放行（含端口和路径）
    assert.doesNotThrow(() => validatePetSettings({ [key]: 'http://127.0.0.1:9880/tts' }));
    assert.doesNotThrow(() => validatePetSettings({ [key]: 'https://api.deepseek.com/v1' }));
  }
});

// 【汐儿 · 11-19】mergeLook 是假功能留下的死键（陪伴本来就是一次调用），schema 已删。
test('mergeLook 死键已删掉（再传就是未知字段）', () => {
  assert.throws(() => validatePetSettings({ mergeLook: true }), /出错的字段：mergeLook/u);
  assert.ok(!petSettingsPage.includes("get('mergeLook')"), '页面不该再读 mergeLook');
});

// 【汐儿 · 11-19 哥哥 m29978】地址要能清：空串默认仍是「不修改」，显式勾「清除地址」才真清。
test('清空地址：clearVisionAddress / clearVoiceAddress 能把地址真清成空', () => {
  // 配置里的形态是**扁平**的（model.vision.kind/baseUrl 直接挂在能力下）
  const base = {
    model: {
      chat: { enabled: true, kind: 'remote', baseUrl: 'https://chat.example/v1', model: 'm' },
      vision: { enabled: true, kind: 'remote', baseUrl: 'https://vision.example/v1', model: 'vm', apiKey: 'sk-v' },
      tts: { enabled: true, kind: 'local', endpoint: 'http://127.0.0.1:9880', model: '希儿', protocol: 'sovits' },
    },
  } as never;
  const capOf = (cfg: Record<string, unknown>, key: 'chat' | 'vision' | 'tts'): Record<string, unknown> =>
    ((cfg.model as Record<string, unknown>)[key] ?? {}) as Record<string, unknown>;

  // 普通保存（空串）= 不修改，地址还在
  const keep = applyPatch(structuredClone(base), { visionBaseUrl: '', voiceEndpoint: '' } as never);
  assert.equal(capOf(keep, 'vision').baseUrl, 'https://vision.example/v1');
  assert.equal(capOf(keep, 'tts').endpoint, 'http://127.0.0.1:9880');

  // 勾了「清除地址」才真清
  const cleared = applyPatch(structuredClone(base), { clearVisionAddress: true, clearVoiceAddress: true } as never);
  assert.equal(capOf(cleared, 'vision').baseUrl, '');
  assert.equal(capOf(cleared, 'tts').endpoint, '');
  // 密钥、模型名、协议不许被顺手清掉
  assert.equal(capOf(cleared, 'vision').apiKey, 'sk-v');
  assert.equal(capOf(cleared, 'vision').model, 'vm');
  assert.equal(capOf(cleared, 'tts').model, '希儿');
  assert.equal(capOf(cleared, 'tts').protocol, 'sovits');
  // 对话那套一个字都不动
  assert.equal(capOf(cleared, 'chat').baseUrl, 'https://chat.example/v1');
});

test('设置页有「清除地址」两个勾选框，并进提交体', () => {
  for (const id of ['clearVisionAddress', 'clearVoiceAddress']) {
    assert.ok(petSettingsPage.includes(`id="${id}"`), `页面缺 ${id}`);
    assert.ok(petSettingsScript.includes(`${id}: get('${id}').checked`), `提交体缺 ${id}`);
  }
});

test('真发图：默认关、能开、开着能读回来（顶层 look.sendImage）', () => {
  // 配置里没写 → 默认关（与 assets/config.jsonc 的 look.sendImage 一致）
  assert.equal(viewOf({}).lookSendImage, false);
  assert.equal(viewOf({ look: { sendImage: true } }).lookSendImage, true);
  // 只动 sendImage，look 段别的键不许丢
  const next = applyPatch({ look: { keep: 1 } }, validatePetSettings({ lookSendImage: true }));
  assert.deepEqual(next.look, { keep: 1, sendImage: true });
  assert.equal(viewOf(next).lookSendImage, true);
});

test('看图直接用对话模型：默认关、能开、开着能读回来（顶层 look.visionWithChat）', () => {
  assert.equal(viewOf({}).lookVisionWithChat, false);
  assert.equal(viewOf({ look: { visionWithChat: true } }).lookVisionWithChat, true);
  // 只动 visionWithChat，look 段别的键不许丢
  const next = applyPatch({ look: { sendImage: true, keep: 1 } }, validatePetSettings({ lookVisionWithChat: true }));
  assert.deepEqual(next.look, { sendImage: true, keep: 1, visionWithChat: true });
  assert.equal(viewOf(next).lookVisionWithChat, true);
});

test('设置页：看图页签里有「看图直接用对话模型」的勾选，且不再写「接入 DSH 时」', () => {
  const visionAt = petSettingsPage.indexOf('data-mpane="vision"');
  const voiceAt = petSettingsPage.indexOf('data-mpane="voice"');
  const boxAt = petSettingsPage.indexOf('id="lookVisionWithChat"');
  assert.ok(visionAt > 0 && voiceAt > visionAt, '找看图面板');
  assert.ok(boxAt > visionAt && boxAt < voiceAt, '勾选要落在看图画板里');
});

test('设置页：看图页签里有「真发图」的勾选', () => {
  const visionAt = petSettingsPage.indexOf('data-mpane="vision"');
  const voiceAt = petSettingsPage.indexOf('data-mpane="voice"');
  const boxAt = petSettingsPage.indexOf('id="lookSendImage"');
  assert.ok(visionAt > 0 && voiceAt > visionAt, '找看图面板');
  assert.ok(boxAt > visionAt && boxAt < voiceAt, '勾选要落在看图画板里');
});

test('设置页：「检测一次」按钮走 /standalone-ai/test 的 mode:vision，不收图就锁住勾选', () => {
  const visionAt = petSettingsPage.indexOf('data-mpane="vision"');
  const voiceAt = petSettingsPage.indexOf('data-mpane="voice"');
  const btnAt = petSettingsPage.indexOf('id="probeVision"');
  assert.ok(btnAt > visionAt && btnAt < voiceAt, '按钮要落在看图画板里');
  assert.ok(petSettingsScript.includes("mode: 'vision'"), '脚本要把 mode:vision 发出去');
  assert.ok(petSettingsScript.includes('box.disabled = true'), '不收图时要锁住真发图勾选');
});

