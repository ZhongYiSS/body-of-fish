import { join } from 'node:path';

import { findPetInstance } from '../config';
import { parseModelConfig, toConfigSection } from '../core/model-config';
import { applyVoicePick, nextVoicePick, pickOf, voicePickWord, type VoicePick } from '../core/voice-presets';
import { modeWord, nextBackendWord, type BackendWord } from '../pet-menu';

/** 这些是宿主环境的口子：配置的读/写、目录、打开小窗、日志。搬走的是"改哪一段配置"的判断。 */
export interface TweakDeps {
  readUser(): Record<string, unknown> | undefined;
  userFile(): string;
  writeText(file: string, text: string, encoding: 'utf8'): void;
  invalidate(): void;
  whisperPoolFile(): string;
  exists(file: string): boolean;
  mkdir(dir: string, opts: { recursive: true }): void;
  userRoot(): string;
  launch(target: string): void;
  tray(): { settingsUrl?: () => string } | undefined;
  readMerged(): Record<string, Record<string, unknown>>;
  debug(message: string): void;
}

/**
 * 改用户配置里的一点东西（右键菜单里"调一下"用）。
 *
 * 为什么不走 `saveUserConfig`：那是 `/config` PUT 的白名单重建，里头没有 `eventsRefreshSec`
 * 这一层，用它调间隔会被整段丢掉。这里读**用户层原对象**、只动目标字段、原样写回——
 * 未识别的键（memes / physics / 手写注释之外的字段）一个都不碰。
 * 没注释的 JSON 会被重新序列化成 2 空格缩进（与 PUT 写盘一致）。
 */
export function updateUserConfig(deps: TweakDeps, mutate: (raw: Record<string, unknown>) => void): void {
  const raw = (deps.readUser() ?? {}) as Record<string, unknown>;
  mutate(raw);
  deps.writeText(deps.userFile(), `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
  // 【11-18 10.5】写完立刻作废读盘缓存：同一毫秒内写完又读，光靠 mtime 分不出来
  deps.invalidate();
};
/** 自动碎碎念的总开关：写在 `pets[].whisperEnabled`（实例级，和设置页那个勾是同一个值） */
export function setWhisperEnabled(deps: TweakDeps, enabled: boolean): void {
  updateUserConfig(deps, (raw) => {
    const pets = Array.isArray(raw.pets) ? (raw.pets as Record<string, unknown>[]) : [];
    const found =
      pets.find((item) => item !== null && typeof item === 'object' && item.id === 'main') ?? pets[0];
    const target = (found ?? { id: 'main' }) as Record<string, unknown>;
    if (!found) {
      pets.unshift(target);
      raw.pets = pets;
    }
    target.whisperEnabled = enabled;
  });
};
/** 歌词开关：写进顶层 `lyric.enabled`，重启后按哥哥最后一次的选择来（11-02 要「默认开、别自己关」） */
export function setLyricEnabled(deps: TweakDeps, enabled: boolean): void {
  updateUserConfig(deps, (raw) => {
    const section =
      raw.lyric !== null && typeof raw.lyric === 'object' ? (raw.lyric as Record<string, unknown>) : {};
    raw.lyric = { ...section, enabled };
  });
};
/** 碎碎念间隔：写在顶层 `eventsRefreshSec.whisper`（秒） */
export function setWhisperInterval(deps: TweakDeps, seconds: number): void {
  updateUserConfig(deps, (raw) => {
    const section =
      raw.eventsRefreshSec !== null && typeof raw.eventsRefreshSec === 'object'
        ? (raw.eventsRefreshSec as Record<string, unknown>)
        : {};
    raw.eventsRefreshSec = { ...section, whisper: seconds };
  });
};
/** 打开碎碎念池：文件不在就先放一份能照着改的示例，再用系统默认程序打开 */
export function openWhisperPool(deps: TweakDeps): { ok: boolean; message?: string } {
  try {
    if (!deps.exists(deps.whisperPoolFile())) {
      deps.mkdir(deps.userRoot(), { recursive: true });
      const sample = [
        { text: '冒尖的白米饭最好吃。' },
        { text: '哥哥，记得喝口水。' },
        { text: '本鱼在这儿晃尾巴。', meme: '哦鲸鲸' },
      ];
      deps.writeText(deps.whisperPoolFile(), `${JSON.stringify(sample, null, 2)}\n`, 'utf8');
    }
    // 用系统默认程序打开：记事本 / VSCode 都行，壳这边不替哥哥选编辑器
    deps.launch(deps.whisperPoolFile());
    return { ok: true, message: '池子打开了' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * 「碎碎念 → 自定义间隔…」：打开一个只有输入框的小窗（浏览器里，带令牌）。
 *
 * 右键菜单只能点 label、没法输入数字，而哥哥要"菜单里就能手填秒数"——所以菜单项负责开门，
 * 真正的输入在那页做，保存后写的是同一个 `eventsRefreshSec.whisper`。
 * 只有独立版拿得到带令牌的地址；DSH 插件模式回一句明确原因，不假装打开。
 */
export function openWhisperIntervalWindow(deps: TweakDeps): { ok: boolean; message?: string } {
  try {
    const tray = deps.tray();
    const settingsUrl = typeof tray?.settingsUrl === 'function' ? tray.settingsUrl() : '';
    if (!settingsUrl) return { ok: false, message: '只有独立版能从菜单改间隔（插件模式请在配置里改）' };
    // `…/standalone-pet/#token=…` → `…/standalone-pet/whisper#token=…`（令牌原样带过去）
    const url = settingsUrl.replace('/standalone-pet/', '/standalone-pet/whisper');
    deps.launch(url);
    return { ok: true, message: '小窗打开了：填秒数点保存' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * 「陪伴 → 自定义…」：和碎碎念共用同一个小窗，只是带 `target=companion`（哥哥 11-02 要自定义分钟数）。
 */
export function openCompanionIntervalWindow(deps: TweakDeps): { ok: boolean; message?: string } {
  try {
    const tray = deps.tray();
    const settingsUrl = typeof tray?.settingsUrl === 'function' ? tray.settingsUrl() : '';
    if (!settingsUrl) return { ok: false, message: '只有独立版能从菜单改间隔（插件模式请在配置里改）' };
    const base = settingsUrl.replace('/standalone-pet/', '/standalone-pet/whisper');
    // target 走 query（不是 hash）：cmd 的 `start` 会把未加引号的 `&` 当命令分隔符，
    // 之前拼成 `#token=…&target=companion` 会开不出窗口（哥哥 11-02 报「没弹窗」）。
    const hashAt = base.indexOf('#');
    const url = hashAt >= 0 ? `${base.slice(0, hashAt)}?target=companion${base.slice(hashAt)}` : `${base}?target=companion`;
    deps.launch(url);
    return { ok: true, message: '小窗打开了：填分钟数点保存' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
};

/**
 * 把配置里的三个热键写成 `hotkeys.json` 给桌面壳读（`ear.js` 每 5 秒重读，改完不用重启）。
 *
 * 为什么绕一层文件而不是环境变量：热键是"随时会改"的东西，环境变量只在起壳那一次有效，
 * 改一次就得重启整个桌宠；给它一个文件，ear 自己会跟上。
 * 空字符串/非法值一律不写（让 ear 用它的默认 Alt+T / Alt+G / Alt+S），免得把热键写死成按不动的键。
 */
export function writeHotkeysFile(deps: TweakDeps): void {
  try {
    const conf = (findPetInstance(deps.readMerged(), 'main')?.conf ?? {}) as Record<string, unknown>;
    const keys = (conf.hotkeys ?? {}) as Record<string, unknown>;
    const pick = (name: string): string => (typeof keys[name] === 'string' ? String(keys[name]).trim() : '');
    const out: Record<string, string> = {};
    const ear = pick('earHotkey');
    const peek = pick('peekHotkey');
    const say = pick('sayHotkey');
    if (ear !== '') out.earHotkey = ear;
    if (peek !== '') out.peekHotkey = peek;
    if (say !== '') out.sayHotkey = say;
    const file = join(deps.userRoot(), 'hotkeys.json');
    deps.mkdir(deps.userRoot(), { recursive: true });
    deps.writeText(file, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  } catch (error) {
    deps.debug(`写 hotkeys.json 失败：${error instanceof Error ? error.message : String(error)}`);
  }
};

/** 执行一次菜单点击（认不出的 label 静默忽略：可能是旧版本残留或第三方项） */
/**
 * 「嗓子 / 眼睛」点一下切一档：关 → 本地 → 云 → 关（哥哥 10-31 定的循环）。
 *
 * 为什么保留旧目标：切到「关」时只把 enabled 关掉、后端指向原样留着，
 * 再点一下回到本地/云时不用重新填地址——不然「关一下再开」就得重配一遍，太折腾。
 */
/**
 * 【汐儿 · 11-17 m26051】右鍵菜单的「状态：嗓子」按四块循环：模型直连 → 本地 TTS → Windows → Edge → 回模型直连。
 * 和设置页共用 `applyVoicePick`（同一份口径），切块时别块的地址/密钥/参考音一个不丢。
 */
// 【0.6 第 4 步 补二】菜单里直接点某一块（不再只能循环），所以把「写哪一块」抽出来
export function setVoicePick(deps: TweakDeps, next: VoicePick): { ok: boolean; message?: string } {
  updateUserConfig(deps, (raw) => {
    const applied = applyVoicePick(raw as Record<string, unknown>, next);
    raw.model = applied.model as typeof raw.model;
    raw.voice = applied.voice as typeof raw.voice;
  });
  return { ok: true, message: `嗓子换成「${voicePickWord(next)}」` };
};

export function cycleVoicePick(deps: TweakDeps): { ok: boolean; message?: string } {
  const found = findPetInstance(deps.readMerged(), 'main');
  const conf = (found?.conf ?? {}) as Record<string, unknown>;
  const modelSection = conf.model;
  const current = pickOf(
    conf,
    modelSection !== null && typeof modelSection === 'object'
      ? (modelSection as Record<string, unknown>).tts
      : undefined,
  );
  return setVoicePick(deps, nextVoicePick(current));
};

export function setBackend(
  deps: TweakDeps,
  capability: 'tts' | 'vision',
  next: BackendWord,
): { ok: boolean; message?: string } {
  updateUserConfig(deps, (raw) => {
    const base = parseModelConfig(raw.model);
    const prev = capability === 'tts' ? base.tts : base.vision;
    // 【11-25 体检】切档位不许把另一侧的云端凭据抹掉：以前 remote → local 会新建空的
    // {baseUrl:'',model:'',apiKey:''}，切回来还得重填一遍。现在原样存进 section.remote，
    // 切回云端直接复用（parseCapability 不读这个键，写盘时由下面补回去）。
    const rawModel = (raw.model !== null && typeof raw.model === 'object' ? raw.model : {}) as Record<string, unknown>;
    const prevSection = (rawModel[capability] !== null && typeof rawModel[capability] === 'object'
      ? rawModel[capability]
      : {}) as Record<string, unknown>;
    const stashed = (prevSection.remote !== null && typeof prevSection.remote === 'object'
      ? prevSection.remote
      : {}) as Record<string, unknown>;
    const text = (value: unknown): string => (typeof value === 'string' ? value : '');
    const wasRemote = prev.backend.kind === 'remote';
    const keptRemote = {
      baseUrl: text(stashed.baseUrl) || (wasRemote ? text(prevSection.baseUrl) : ''),
      model: text(stashed.model) || (wasRemote ? text(prevSection.model) : ''),
      apiKey: text(stashed.apiKey) || (wasRemote ? text(prevSection.apiKey) : ''),
    };
    const backend: typeof prev =
      next === 'local'
        ? {
            enabled: true,
            backend: { kind: 'local', endpoint: prev.backend.kind === 'local' ? prev.backend.endpoint : '' },
          }
        : next === 'remote'
          ? {
              enabled: true,
              backend: { kind: 'remote', baseUrl: keptRemote.baseUrl, model: keptRemote.model, apiKey: keptRemote.apiKey },
            }
          : { enabled: false, backend: prev.backend };
    const section = toConfigSection({
      chat: base.chat,
      vision: capability === 'vision' ? backend : base.vision,
      tts: capability === 'tts' ? backend : base.tts,
    });
    if (next !== 'remote' && (keptRemote.baseUrl !== '' || keptRemote.model !== '' || keptRemote.apiKey !== '')) {
      (section[capability] as Record<string, unknown>).remote = keptRemote;
    }
    raw.model = section;
  });
  const name = capability === 'tts' ? '嗓子' : '眼睛';
  return { ok: true, message: `${name}切换为${modeWord(next)}` };
};

export function cycleBackend(deps: TweakDeps, capability: 'tts' | 'vision'): { ok: boolean; message?: string } {
  const found = findPetInstance(deps.readMerged(), 'main');
  const conf = (found?.conf ?? {}) as Record<string, unknown>;
  const cap = capability === 'tts' ? parseModelConfig(conf.model).tts : parseModelConfig(conf.model).vision;
  const currentWord: BackendWord = !cap.enabled ? 'off' : cap.backend.kind === 'local' ? 'local' : 'remote';
  return setBackend(deps, capability, nextBackendWord(currentWord));
};
