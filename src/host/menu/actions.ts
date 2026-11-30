/**
 * 右键菜单点下去之后干什么（模块化第 24 步）。
 *
 * 一个 `switch (action.kind)` 五十二个分支，全是"把某一项翻一翻 / 转一档 / 开个窗"——
 * 判定与副作用都还在宿主（配置写口、陪伴、歌词、桥）。这一层只负责**分发**，
 * 所以每个分支都是一两个 deps 调用，没有自己的状态。
 *
 * 两条老口径没动：
 *   - 每个动作跑完都要 `refreshPetMenu()`：跑没跑起来、当前哪一档，全体现在菜单的 ✓ 上；
 *   - 反馈**不顶掉说话气泡**，只往提示层塞一条 3.5 秒的事件（哥哥 m21833）。
 */
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { parseModelConfig } from '../core/model-config';
import { parsePetMenuLabel, petMenuFeedback, petStatusText, type BackendWord } from '../pet-menu';
import type { VoicePick } from '../core/voice-presets';
import type { WatchMode } from '../screen-target';
import type { WatchPace } from '../watch-mode';
import type { DshBridgeState } from '../dsh-bridge';

export interface MenuActionResult {
  ok: boolean;
  message?: string;
}

export interface MenuActionDeps {
  noteCommand(source: string, text: string): void;
  lookOnce(): Promise<MenuActionResult>;
  /** 手动点「看一眼」累计次数 +1（菜单状态行「看过 N 次」） */
  bumpLook(): void;
  refreshPetMenu(): void;
  lookHoldEnabled(): boolean;
  updateUserConfig(mutate: (raw: Record<string, unknown>) => void): void;
  /** main 的宠物配置（status / 取景两处要现读） */
  mainConf(): Record<string, unknown>;
  companion(): { status(): { running: boolean } } | null;
  companionIntervalMs(): number;
  configuredCompanionMs(): number;
  lyricAgent(): unknown;
  watchRunning(): boolean;
  watchPace(): WatchPace;
  watchSpeakEnabled(): boolean;
  watchMode(): WatchMode;
  openCompanionIntervalWindow(): MenuActionResult;
  startCompanion(intervalMs?: number): MenuActionResult;
  stopCompanion(): void;
  startWatch(pace?: WatchPace): MenuActionResult;
  stopWatch(): void;
  voiceSpeakOn(): boolean;
  voiceVolume(): number;
  /** 陪伴记录目录（点「看看笔记」要打开它） */
  watchLogDir(): string;
  searchEnabled(): boolean;
  searchSource(): { kind: 'free' | 'deepseek'; apiKey: string };
  earResident(): boolean;
  startLyric(): MenuActionResult;
  stopLyric(): void;
  setLyricEnabled(enabled: boolean): void;
  cycleVoicePick(): MenuActionResult;
  cycleBackend(capability: 'tts' | 'vision'): MenuActionResult;
  setVoicePick(next: VoicePick): MenuActionResult;
  setBackend(capability: 'tts' | 'vision', next: BackendWord): MenuActionResult;
  setWhisperEnabled(enabled: boolean): void;
  setWhisperInterval(seconds: number): void;
  openWhisperPool(): MenuActionResult;
  openWhisperIntervalWindow(): MenuActionResult;
  speakOnce(): Promise<MenuActionResult>;
  refreshDshBridge(): Promise<{ available: boolean; enabled: boolean }>;
  setDshBridgeConfig(url: string, patch: { enabled: boolean }): Promise<boolean>;
  fetchDshBridgeState(url: string): Promise<DshBridgeState>;
  setDshBridge(state: DshBridgeState): void;
  /**
   * 桥的基址 —— **必须现取，不能装配时快照**。
   * 装配（host 启动）那一刻 `dshBridgeUrl` 还是空串，快照进来就永远是空串：
   * `setConfig('', …)` → `fetch('/config')` 抛 `Failed to parse URL` → 每次点「接入」
   * 都回「DSH 没响应」，而 `refreshDshBridge()` 是函数、照样答「桥在」。11-26 实机撞见。
   */
  dshBridgeUrl(): string;
  installBridgeToDsh(): Promise<MenuActionResult>;
  pushHint(id: string, text: string, kind: 'task' | 'event', ttlMs?: number): void;
  /** 可选功能菜单：返回 null 表示不是它认领的标签；没接功能宿主时省略 */
  featureAction?(label: string): Promise<MenuActionResult | null>;
  /** 菜单标签不认识时照旧无声返回 */
  debug?(message: string): void;
}

/** 跑一个菜单动作。返回值恒 undefined（保留 async 只为等 speakOnce / 桥） */
export async function runMenuAction(deps: MenuActionDeps, label: string): Promise<void> {
  const {
    noteCommand,
    lookOnce,
    bumpLook,
    refreshPetMenu,
    lookHoldEnabled,
    updateUserConfig,
    mainConf,
    configuredCompanionMs,
    watchRunning,
    watchPace,
    watchSpeakEnabled,
    watchMode,
    openCompanionIntervalWindow,
    openWhisperIntervalWindow,
    startCompanion,
    stopCompanion,
    startWatch,
    stopWatch,
    voiceSpeakOn,
    voiceVolume,
    watchLogDir,
    searchEnabled,
    searchSource,
    earResident,
    startLyric,
    stopLyric,
    setLyricEnabled,
    cycleVoicePick,
    cycleBackend,
    setVoicePick,
    setBackend,
    setWhisperEnabled,
    setWhisperInterval,
    openWhisperPool,
    speakOnce,
    refreshDshBridge,
    setDshBridgeConfig,
    fetchDshBridgeState,
    setDshBridge,
    dshBridgeUrl,
    installBridgeToDsh,
    pushHint,
  } = deps;
  const watchDir = deps.watchLogDir();
  void deps.debug;
  const companion = deps.companion();
  const companionIntervalMs = deps.companionIntervalMs();
  const lyricAgent = deps.lyricAgent();

  // 菜单点击只记一次账；功能菜单和内置菜单都走这里，手动入口仍然只有一处。
  const noteMenuCommand = (): void => noteCommand('menu', label.slice(0, 24));
  // 功能菜单先认领：标签是功能宿主现生成的，内置解析器不认识它们。
  const featureResult = deps.featureAction === undefined ? undefined : await deps.featureAction(label);
  if (featureResult !== null && featureResult !== undefined) {
    noteMenuCommand();
    if (featureResult.message !== undefined && featureResult.message !== '') {
      pushHint('menu', featureResult.message, 'event', 3_500);
    }
    refreshPetMenu();
    return;
  }
  const action = parsePetMenuLabel(label);
  if (!action) return;
  // 【11-18】第 4 级：他亲手点的菜单项 → 记账 + 让屏幕想让路（打开菜单本身不算）
  noteMenuCommand();
  let result: MenuActionResult;
    switch (action.kind) {
      case 'look':
        result = await lookOnce();
        bumpLook(); // 状态行的「看过 N 次」要算上手动这一眼
        refreshPetMenu(); // 立刻把新计数写进菜单（否则要等下一次别的事件才刷新）
        return; // 「看一眼」自己会冒气泡，不再额外说一句
      case 'look-hold-toggle': {
        // 【11-25 任务 5】等语音开关：写 look.holdForSpeech，菜单立刻跟着翻面
        const next = !lookHoldEnabled();
        updateUserConfig((raw) => {
          const section = raw.look !== null && typeof raw.look === 'object' ? (raw.look as Record<string, unknown>) : {};
          raw.look = { ...section, holdForSpeech: next };
        });
        refreshPetMenu();
        result = { ok: true, message: next ? '一眼看：等他说句话再一起处理' : '一眼看：看完就自己说' };
        break;
      }
      case 'status': {
        // 哥哥 10-30：状态不只是陪伴开没开，要一口气报陪伴/歌词/看图/声音。
        // 四项里两项看运行态、两项看模型配置的 enabled + kind（off/local/remote）。
        const conf = mainConf();
        const mc = parseModelConfig(conf.model);
        const word = (cap: typeof mc.vision): 'off' | 'local' | 'remote' =>
          !cap.enabled ? 'off' : cap.backend.kind === 'local' ? 'local' : 'remote';
        result = {
          ok: true,
          message: petStatusText({
            companionRunning: companion !== null && companion.status().running,
            companionIntervalMs: companionIntervalMs > 0 ? companionIntervalMs : configuredCompanionMs(),
            lyricRunning: lyricAgent !== null,
            vision: word(mc.vision),
            voice: word(mc.tts),
            watchRunning: watchRunning(),
            watchPace: watchPace(),
            watchSpeak: watchSpeakEnabled(),
            watchMode: watchMode(),
          }),
        };
        break;
      }
      case 'companion-custom':
        result = openCompanionIntervalWindow();
        break;
      case 'companion-start': {
        // 闸门挪进 startCompanion 了：现在陪伴要「念人话」，真正的前置是**聊天模型**，
        // 识图/嗓子没接只是静默降级（不出声、不看图），不该再拦人也不该冒报错气泡。
        result = startCompanion(action.intervalMs);
        break;
      }
      case 'companion-stop':
        stopCompanion();
        result = { ok: true };
        break;
      // 状态那一层的「陪伴」：点一下 = 开/关切换（哥哥 10-31：陪伴只要开关）
      case 'companion-toggle': {
        const runningNow = companion !== null && companion.status().running;
        if (runningNow) {
          stopCompanion();
          result = { ok: true, message: '陪伴停了' };
        } else {
          const started = startCompanion();
          result = started.ok
            ? { ok: true, message: '陪伴开了：按配置里的间隔看一眼' }
            : started;
        }
        break;
      }
      // 状态那一层的「陪伴」（11-09 改名，原「看护」）：开关切换（节奏沿用上次的）
      case 'watch-toggle': {
        if (watchRunning()) {
          stopWatch();
          result = { ok: true, message: '陪伴停了' };
        } else {
          result = startWatch();
        }
        break;
      }
      case 'watch-start':
        result = startWatch(action.pace);
        break;
      // 陪伴的独立声音开关（哥哥 11-09 晚：不是所有陪伴都要出声）
      // 【11-20 哥哥 m34789】陪伴的出声项和「说」层是**同一个开关**（voice.speak）：
      //   两处各存一份的话，关了一个另一个还开着，就又回到"为什么她还在响"的老问题。
      case 'watch-voice-toggle': {
        const next = !voiceSpeakOn();
        updateUserConfig((raw) => {
          const section =
            raw.voice !== null && typeof raw.voice === 'object' ? (raw.voice as Record<string, unknown>) : {};
          raw.voice = { ...section, speak: next };
        });
        result = { ok: true, message: next ? '会出声了' : '安静了（只看不说）' };
        break;
      }
      case 'say-toggle': {
        const next = !voiceSpeakOn();
        updateUserConfig((raw) => {
          const section =
            raw.voice !== null && typeof raw.voice === 'object' ? (raw.voice as Record<string, unknown>) : {};
          raw.voice = { ...section, speak: next };
        });
        result = { ok: true, message: next ? '出声了' : '静音了（只看不说）' };
        break;
      }
      case 'say-volume': {
        const now = voiceVolume();
        const next = now <= 30 ? 100 : now - 10;
        updateUserConfig((raw) => {
          const section =
            raw.voice !== null && typeof raw.voice === 'object' ? (raw.voice as Record<string, unknown>) : {};
          raw.voice = { ...section, volume: next };
        });
        result = { ok: true, message: `音量 ${next}` };
        break;
      }
      // 哥哥 11-09 晚：「让我看看笔记和识图的记录」——直接打开 logs\陪伴
      case 'watch-open-log': {
        // 【11-25 体检】以前 mkdir 的是 logs\\陪伴（watchLogDir），打开的却是 shots\\watch（watchShots）——
        // 目录对不上，打不开还被 catch 吞掉报 ok。现在开的就是刚建的那个，失败如实报。
        try {
          await mkdir(watchDir, { recursive: true });
          spawn('cmd.exe', ['/c', 'start', '', watchDir], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }).unref();
          result = { ok: true, message: `记录在 ${watchDir}` };
        } catch (error) {
          result = { ok: false, message: `打不开记录目录：${error instanceof Error ? error.message : String(error)}` };
        }
        break;
      }
      // 哥哥 11-11 m19041：三个模式（自动检测 / 游戏 / 视频）。写进配置，下一张图就按新规则走，
      // 不用重启、也不用重开陪伴（watchSheet 里每张都现读 watchMode()）。
      // 【0.6 第 4 步 补 · 哥哥 m33124】取景收成一条：点一下 全屏 → 自动 → 窗口 → 全屏
      case 'watch-mode-cycle': {
        const nowMode = ((mainConf().watch as Record<string, unknown> | undefined)?.mode as WatchMode | undefined) ?? 'auto';
        const order: WatchMode[] = ['full', 'auto', 'window'];
        const nextMode = order[(order.indexOf(nowMode) + 1) % order.length];
        updateUserConfig((raw) => {
          const section =
            raw.watch !== null && typeof raw.watch === 'object' ? (raw.watch as Record<string, unknown>) : {};
          raw.watch = { ...section, mode: nextMode };
        });
        refreshPetMenu();
        result = {
          ok: true,
          message:
            nextMode === 'auto'
              ? '取景换成「自动」：跟着最前面的窗口截'
              : nextMode === 'full'
                ? '取景换成「全屏」：整块屏幕都算'
                : '取景换成「窗口」：只截当前那个窗口',
        };
        break;
      }
      case 'watch-mode': {
        updateUserConfig((raw) => {
          const section =
            raw.watch !== null && typeof raw.watch === 'object' ? (raw.watch as Record<string, unknown>) : {};
          raw.watch = { ...section, mode: action.mode };
        });
        refreshPetMenu();
        result = {
          ok: true,
          message:
            action.mode === 'auto'
              ? '陪伴换成「自动」：跟着最前面的窗口截'
              : action.mode === 'full'
                ? '陪伴换成「全屏」：整屏都截'
                : '陪伴换成「窗口」：只截你选的那个窗口',
        };
        break;
      }
      // 状态层第四项：联网查资料的总开关（默认开；只写 enabled，别的字段不动）
      case 'search-toggle': {
        const next = !searchEnabled();
        updateUserConfig((raw) => {
          const section =
            raw.search !== null && typeof raw.search === 'object' ? (raw.search as Record<string, unknown>) : {};
          raw.search = { ...section, enabled: next };
        });
        refreshPetMenu();
        result = { ok: true, message: next ? '联网查资料开了' : '联网查资料关了' };
        break;
      }
      // 【汐儿 · 11-22 m35769】搜索来源：免费爬虫 ↔ DeepSeek 搜索 API（写配置 search.provider）
      case 'search-source': {
        const next = searchSource().kind === 'deepseek' ? 'free' : 'deepseek';
        updateUserConfig((raw) => {
          const section =
            raw.search !== null && typeof raw.search === 'object' ? (raw.search as Record<string, unknown>) : {};
          raw.search = { ...section, provider: next };
        });
        refreshPetMenu();
        const hasKey = searchSource().apiKey !== '';
        result = {
          ok: true,
          message:
            next === 'deepseek'
              ? hasKey
                ? '搜索改用 DeepSeek（一条能带六七百字摘要）'
                : '搜索想用 DeepSeek，但还没填 key——现在仍按免费跑，去设置页「其他」填一把'
              : '搜索改回免费那条（抓搜索引擎结果页）',
        };
        break;
      }
      // 【11-20 体检 ⑦】听常驻开关（写配置 ear.resident；听.py 每次录音前读 /services/asr）
      // 【0.6 第 4 步】「听：听写模型 · medium」：本机只有一档，点了说明一句，不假装能切
      case 'asr-model':
        result = { ok: true, message: '听写模型只有 medium 一档（本机没装别的）' };
        break;
      case 'ear-resident-toggle': {
        const next = !earResident();
        updateUserConfig((raw) => {
          const section = raw.ear !== null && typeof raw.ear === 'object' ? (raw.ear as Record<string, unknown>) : {};
          raw.ear = { ...section, resident: next };
        });
        refreshPetMenu();
        result = { ok: true, message: next ? '耳朵常驻开了（下一句起 6 秒变 3 秒）' : '耳朵常驻关了' };
        break;
      }
      case 'watch-stop':
        stopWatch();
        result = { ok: true };
        break;
      // 状态那一层的「歌词」：开关切换
      case 'lyric-toggle': {
        if (lyricAgent !== null) {
          stopLyric();
          setLyricEnabled(false);
          result = { ok: true, message: '歌词气泡关了' };
        } else {
          const started = startLyric();
          if (started.ok) setLyricEnabled(true);
          result = started.ok ? { ok: true, message: '歌词气泡开了' } : started;
        }
        break;
      }
      // 状态那一层的「嗓子 / 眼睛」：点一下在 关 → 本地 → 云 → 关 之间循环
      case 'cycle-voice':
        result = cycleVoicePick();
        break;
      case 'cycle-vision':
        result = cycleBackend('vision');
        break;
      // 【0.6 第 4 步 补二】三级菜单里直接点某一档
      case 'voice-set':
        result = setVoicePick(action.pick);
        break;
      case 'vision-set':
        result = setBackend('vision', action.word);
        break;
      case 'lyric-start':
        result = startLyric();
        if (result.ok) setLyricEnabled(true);
        break;
      case 'lyric-stop':
        stopLyric();
        setLyricEnabled(false);
        result = { ok: true };
        break;
      case 'whisper-enable':
        setWhisperEnabled(true);
        result = { ok: true };
        break;
      case 'whisper-disable':
        setWhisperEnabled(false);
        result = { ok: true };
        break;
      case 'whisper-interval':
        setWhisperInterval(action.seconds);
        result = { ok: true };
        break;
      case 'whisper-pool':
        result = openWhisperPool();
        break;
      case 'whisper-custom':
        result = openWhisperIntervalWindow();
        break;
      case 'speak':
        result = await speakOnce();
        // 成功就不再补气泡：speakOnce 已经冒过那句话，再补「说完了」等于连发两条（哥哥 10-30 定）
        if (result.ok) {
          refreshPetMenu();
          return;
        }
        break;
      case 'dsh-toggle': {
        // 接入开关：开 = 桌宠的回答交给 DSH 本鱼；关 = 回到自带模型（默认关）
        const bridge = await refreshDshBridge();
        if (!bridge.available) {
          result = { ok: false, message: 'DSH 没开（桥插件连不上）：先把 DSH 打开再点这里' };
          break;
        }
        const nextEnabled = !bridge.enabled;
        const changed = await setDshBridgeConfig(dshBridgeUrl(), { enabled: nextEnabled });
        if (!changed) {
          result = { ok: false, message: 'DSH 没响应（可能刚关了）：开起来再试' };
          break;
        }
        const fresh = await fetchDshBridgeState(dshBridgeUrl());
        setDshBridge(fresh);
        result = {
          ok: true,
          message: nextEnabled
            ? `接入 DSH：开${fresh.title !== '' ? `（${fresh.title}）` : ''}`
            : '接入 DSH：关',
        };
        break;
      }
      case 'dsh-install': {
        result = await installBridgeToDsh();
        break;
      }
      case 'dsh-picker': {
        // 「选会话…」：会话太多，菜单塞不下也翻不动 → 开网页挑（哥哥 11-01 晚提的）
        const bridge = await refreshDshBridge();
        if (!bridge.available) {
          result = { ok: false, message: '没连上 DSH（桥插件没开？）' };
          break;
        }
        try {
          spawn('cmd.exe', ['/c', 'start', '', `${dshBridgeUrl()}/picker`], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
          }).unref();
          result = { ok: true, message: '选会话的页面开了：点一行就接上' };
        } catch (error) {
          result = { ok: false, message: `打不开页面：${error instanceof Error ? error.message : String(error)}` };
        }
        break;
      }
    }
  refreshPetMenu(); // 跑没跑起来、当前是哪一档：都体现在菜单的 ✓ 上
  const text = petMenuFeedback(action, result);
  // 【汐儿 · 11-16 m21833】菜单动作的反馈不再顶掉说话气泡，改成提示层里的一条事件（3.5 秒自己消失）。
  if (text !== '') pushHint('menu', text, 'event', 3_500);
}
