/**
 * dsh-pet 宿主半侧（host half）—— 宠物插件的"后端"部分
 *
 * 职责：提供 `/dsh-pet-7340/` 前缀的**业务能力**（handlePetRoute 纯函数，路由与桌面管道共用）。
 * 全部配置（内置默认 + 用户主配置 + 文件宠物）由 ./config 的 readAllConfig 统一读取合并，
 * 本文件只消费它的返回值（绝对正确、零校验），不再接触任何配置文件。
 *
 * 两个入口消费同一份 handlePetRoute：
 *   - HTTP 路由：注册在 DSH WebServer 上（浏览器 overlay / 设置页 / 斜杠命令用）
 *   - 桌面 Helper 管道：helper-process.ts 的 bridgeHandler（DSH_PET_BRIDGE=1 时经
 *     dsh-pet-bridge:// scheme + stdout JSON 行 + 本地回调，**不走 HTTP**——
 *     DSH Desktop 2.0.3+ 的浏览器访问闸门会拦插件子进程的裸 HTTP 请求）
 * 两端行为严格一致（硬契约：浏览器/桌面功能/文案/配置完全对齐）。
 *
 * 路由：
 *   /dsh-pet-7340/config             → 合并后的**成品配置**（{ main:{...}, test1:{...}, ... }，
 *                                每条目字段已填满；浏览器/桌面/设置页的唯一配置入口）
 *                                GET 读取成品；PUT 保存用户层（白名单重建 main-config.jsonc）、
 *                                POST 同步用户层（把内置默认 config.jsonc **原文**整份写入，
 *                                含注释与全部高级字段；合并结果与「没有用户层」等价）——
 *                                两个写接口的**响应体都是保存后的成品聚合**，设置页即时生效
 *                                直接拍平这份响应，客户端不再有第二份"补吹条目级字段"的实现
 *   /dsh-pet-7340/reload              → 桌面端「重载配置」（右键菜单，POST）：重启桌面 Helper，全部桌面
 *                                宠物窗口按最新配置重建（改配置文件后不必回设置页点保存）；与保存走
 *                                **同一条**重启路径（syncDesktop），宠物数量/display/size 变化同样生效
 *   /dsh-pet-7340/config/meta         → 配置文件与素材目录路径 + 全部存储位置清单
 *                                       （设置页「高级配置」「卸载与存储」展示用）
 *   /dsh-pet-7340/models              → 可选「服务商 + 模型」清单（设置页「AI 模型」下拉框数据源；
 *                                       与 DSH 模型选择器同源，取宿主 llm 服务的 listProviders/listModels）
 *   /dsh-pet-7340/thumb/<素材根>/<动画名>.webm|.mov  → 素材按宠物归属（.mov 为 macOS 定制，扩展名取决于
 *       客户端播放常量 ANIMATION_EXT；本路由固定双扩展名兜底）：
 *       文件宠物 = $DSH_HOME/dsh-pet/pet/<素材根>-animation/（只查自己的，绝不回落）；
 *       主宠物   = $DSH_HOME/dsh-pet/main-animation/<webm|mov>（用户目录，优先）→ 包内 assets/<webm|mov>
 *       <素材根> 是**标识符**（pet/ 下文件名前缀），含分隔符/保留字符即 400（见 ID_FORBIDDEN）
 *   /dsh-pet-7340/state               → **轮询统一状态 S**（GET，前端 1s 轮询的唯一数据源）：
 *                                       { sections: { balance, workStatus, notify }, pets: { <id>: { say } } }，
 *                                       每个叶子 = { counter, data }；counter 变了前端才渲染。
 *                                       只读、纯内存、零副作用（绝不在这里触发外部调用/模型生成）。
 *   /dsh-pet-7340/work-status          → 外部写入工作状态（POST = 设置固定外部槽的档位/文案；
 *                                       DELETE = 清空回空闲。不做多写者仲裁/租约/会话管理）
 *   /dsh-pet-7340/balance              → 余额刷新（POST 动作端点，写 S；数据从 /state 读）
 *   /dsh-pet-7340/whisper              → 让某只宠物立即说一句（POST 动作端点，写 S 的 pets.<id>.say；
 *                                       响应带生成的 text，配图时带 image）
 *   /dsh-pet-7340/broadcast            → 第三方投喂：把外部给定的文本写进气泡（POST 动作端点，写 S 的
 *                                       pets.<id>.say；不生成、只搬运，供宿主侧其他插件集成）。
 *                                       配图给 `image`（池内名）或 `url`（第三方自带的完整地址）二选一
 *   /dsh-pet-7340/anim                 → 点播动画：让桌宠播一段动画（POST 动作端点，写 S 的
 *                                       pets.<id>.anim；供其他插件调用）。`name`（池内名，效果与右键
 *                                       「动作」菜单一致）或 `url`（第三方自带的完整地址，不查池、
 *                                       不走菜单语义）二选一。
 *                                       响应带 playbackId，供 /playback 查**真实回执**
 *   /dsh-pet-7340/lock                 → **占用锁**（issue #122 第 4 项，POST 动作端点）：联动演出
 *                                       期间独占这只宠物，除持锁者外全静音。`lockId` 给了 = 续期、
 *                                       没给 = 新建；回 { lockId, expiresAt }。内存态 + TTL。
 *                                       没带 lock 时行为与改造前逐字一致；带了但查不到锁 → lock-lost
 *   /dsh-pet-7340/lock/release         → 释放占用（POST 动作端点）：`lockId` = 持锁者收工 /
 *                                       `force` = **渲染端**报告用户接管（拖拽、点击、隐藏、关闭）。
 *                                       占用期间 5 个动作端点必须带 `?lock=<lockId>`，否则
 *                                       lock-required（没带）/ lock-lost（带了不匹配，附 cause）
 *   `?surface=`（**必填**，issue #122 第 1 条）→ 声明"我要**哪一端**的宠物"：web / desktop /
 *                                       both / any。`pet` 只说明"哪一只"，不说明"哪一端"——一只
 *                                       `display: desktop` 的宠物被当成网页目标时宿主照旧受理，
 *                                       但**没有任何渲染端会消费它**（拿到 ok:true 却什么都不会
 *                                       发生，直到回执超时）。这里把那种"必然不可能"提前变成显式
 *                                       失败：pet-not-displayed + **该宠物实际的 display**。
 *                                       **只开在会产生渲染端可见效果的端点上**：/anim、/broadcast、
 *                                       /bubble/clear、/position、/throw、/lock、/whisper 与
 *                                       /chat 的 POST；/lock/release（释放必须永远能成功）与
 *                                       /chat 的 GET（读记忆与显示在哪一端无关）**不开**。见 ./surface
 *   /dsh-pet-7340/playback/<id>        → **播放回执**（GET）：返回那一次点播的真实状态
 *                                       （accepted/playing/ended/failed/cancelled）。带
 *                                       `?wait=<状态[,状态]>` + `?timeout=<ms>`（**成对必填**）时挂起等待：
 *                                       状态进入 wait 集合立刻返回（matched:true），到点返回当时状态
 *                                       （matched:false）；两者都不传则立刻返回
 *   /dsh-pet-7340/playback/<id>/report → 渲染端上报播放状态（POST，**内部通道**：浏览器/桌面
 *                                       渲染进程 → host）。这是回执的**地基**——没有它，记录永远停在
 *                                       accepted（host 只知道"受理了"，不知道播没播完）。见 ./playback
 *   /dsh-pet-7340/chat                 → 对话与记忆（GET 最近窗口 / POST 对话并写 memory.json；
 *                                       POST 回 {ok,text,image?}，回复同样写 S 的 pets.<id>.say）
 *   /dsh-pet-7340/font|pic             → 字体 / 通知图标素材
 *
 * 系统通知不属于宠物行为、不在这里的旧实现是：浏览器半侧 notify.ts 经 connection 事件流
 * （api.events.mux/host）监听 DSH 事件。但 DSH 0.1.5 已删除该事件流 API——通知改为
 * host 侧监听宿主事件（session/event + agent/error）生成帧写进 S 的 sections.notify，
 * 浏览器统一轮询 /state 后弹 toast（帧契约与 shared/notify.ts 一致；单槽，见下方 pushNotifyFrame）。
 *
 * 桌面模式（Electron 透明窗）没有独立配置文件：宠物显示在哪全部由宠物条目的 display 决定
 * （web=仅浏览器 / desktop=仅桌面 / both=两者 / none=都不显示；缺失时合并器填内置默认值）。
 *
 * 安全性：resolveAsset 做"防穿越"校验，保证路径仍在对应根目录内；
 *         PUT 保存经 saveUserConfig 白名单重建，id 过滤文件名非法字符。
 *
 * TODO(类型)：peer 依赖类型包本地暂不可解析，ctx/req/res 暂用 any；
 *             依赖可解析后替换为 DSH 官方类型。
 */
import {
  appendFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, mkdir, writeFile, appendFile, readdir, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { dataDirIn } from './data-dir';
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import { listBalanceProviders, queryBalance, registerBalanceProvider } from './balance/index';
import { automaticWhisperSchedule } from './whisper-policy';
import { generateChat, generateChatViaGateway, type ChatGenerateResult, type ChatImagePart, type ChatMemoryMessage } from './chat';
import { buildSelfCheck, type SelfCheckItem } from './self-check';
import { audioDurationMs } from './core/audio-duration';
import { createModelGateway, type SessionChat } from './core/create-model-gateway';
import { imageHandoffText } from './core/bridge-handoff';
import { bridgeHandoff as bridgeHandoffToDsh } from './bridge/handoff';
import { installBridgeToDsh as installBridgeToPlugin } from './bridge/install';
import { publishWhisper as publishWhisperToSay, type WhisperPet, type WhisperResult } from './whisper/publish';
import { createCardStore } from './memory/cards';
import { chatWithPet as mindChat, type ChatHeld, type ChatOutcome, type ChatPeer } from './mind/chat';
import { createHeldShot } from './held-shot';
import { createHintBoard } from './hint-board';
import { fillRemoteBackends, parseModelConfig, toConfigSection } from './core/model-config';
import { configuredModel } from './model-selection';
import { applyMemePool, limitPool, pickMeme, readMemePool, type MemeEntry } from './memes';
import type { Level } from './pipeline/types';
import { createWhisperPoolCache, pickFromWhisperPool, readWhisperPool } from './whisper-pool';
import { decideBubbleClear } from './broadcast';
import { decideAnim } from './anim';
import {
  EMPTY_BRIDGE_STATE,
  fetchState as fetchDshBridgeState,
  readDiscovery as readDshBridgeDiscovery,
  say as sayToDsh,
  setConfig as setDshBridgeConfig,
  type DshBridgeState,
} from './dsh-bridge';
import { LockStore } from './lock';
import { MENU_WAIT_MAX_MS, MenuRegistry } from './menu';
import {
  modeWord,
  nextBackendWord,
  parsePetMenuLabel,
  petMenuFeedback,
  petMenuLabels,
  petStatusText,
  type BackendWord,
  PET_MENU_OWNER,
} from './pet-menu';
import { decidePosition, decideThrow, positionLeafData } from './motion-cue';
import { parsePlaybackPath, parseWaitQuery, PlaybackStore } from './playback';
import { PoseStore, normalizePoseInput } from './pose';
import type { RouteResult } from './routes/types';
import { handleMotionRoutes, type MotionRouteDeps } from './routes/motion';
import { handleSayRoutes, type SayRouteDeps } from './routes/say';
import { handleVoiceRoutes, type VoiceRouteDeps } from './routes/voice';
import { handleChatRoutes, type ChatRouteDeps } from './routes/chat';
import { handlePetRoutes, type PetRouteDeps } from './routes/pet';
import { handleV1Rest, type V1RouteDeps } from './routes/v1';
import { createRouteDispatch } from './routes/dispatch';
import { createPetRouteHandler } from './routes/http';
import { handleMediaRoutes, type MediaRouteDeps } from './routes/media';
import { handlePlaybackRoutes, type PlaybackRouteDeps } from './routes/playback';
import { handleWindowRoutes, type WindowEntry, type WindowRouteDeps } from './routes/window';
import * as tweaks from './menu/tweaks';
import * as menu from './menu/actions';
import type { MenuActionDeps } from './menu/actions';
import type { TweakDeps } from './menu/tweaks';
import { handleLiveRoutes, type LiveRouteDeps } from './routes/live';
import { handleSelfCheckRoute, type SelfCheckRouteDeps } from './routes/self-check';
import { handleMenuRoutes, type MenuRouteDeps } from './routes/menu';
import { handleStatusRoutes, type StatusRouteDeps } from './routes/status';
import { handleLookRoute, type LookRouteDeps } from './routes/eyes';
import { handleServicesRoutes, type ServicesRouteDeps } from './routes/services';
import { clipForVoice, handleSummarizeRoute, type SummarizeDeps } from './summarize';
import { handleConfigRoutes, type ConfigRouteDeps } from './routes/config';
import { SURFACE_TEXT, displayCovers, normalizeSurface, type Surface } from './surface';
import {
  invalidateConfigCache,
  findPetInstance,
  flattenPetList,
  ID_FORBIDDEN,
  migrateUserConfig,
  PET_DISPLAY_SET,
  readAllConfig,
  readPetConfigEntry,
  readUserConfig,
  saveUserConfig,
  sliceMemoryRounds,
  syncUserConfigFromDefault,
  userConfigUnparsable,
  type ConfigPaths,
} from './config';
import { createMemoryStore, type MemoryStore } from './core/memory-store';
import {
  HOST_WORK_STATUS_STATES,
  TASK_TEXT_MAX,
  WorkStatusStore,
  type HostWorkStatusState,
} from './work-status';
import { createWorkStatusWatcher } from './core/work-status-wire';
import {
  agentErrorFrame,
  hasBlockingActivity,
  isCompletionTurnEnd,
  reduceNotifyFrame,
  sessionIdOf,
  shouldNotifySession,
  withSessionId,
  type HostNotifyFrame,
} from './notify-events';
import { createPetCoreRuntime, type SayOutcome } from './core/create-pet-core';
import { createTraceStore } from './core/trace';
import { createFeatureHost } from './features/registry';
import { createFeatureSettingsStore } from './features/settings-store';
import { builtinFeatures } from './features';
import { createSayBubble } from './say/bubble';
import { createChatter } from './chatter';
import { createCompanion, type CompanionHandle } from './companion';
import { createCompanionRunner, type CompanionCreateContext } from './companion/run';
import { createCompanionFactory } from './companion/wire';
import { createMenuRefresh } from './menu/refresh';
import { createMenuPoller } from './menu/poll';
import { createBootTimers } from './core/boot';
import { createWatchGate } from './watch/gate';
import { createEarlySpeak } from './watch/stream';
import { createWatchMemo } from './watch/memo';
import { createWatchFrame } from './watch/frame';
import { createHelperLauncher } from './desktop/launch';
import { createScreenCapture } from './companion-host';
import { resolvedFfmpeg, capturePng, captureStats } from './capture';
import { createSenseSensor } from './see/sensor';
import { createFfmpegSenseDriver } from './see/source';
import { createSenseWatch } from './watch/sense';
import {
  normalizeTuning,
  WATCH_FALLBACK_MS as WATCH_FALLBACK_MS_SHARED,
  WATCH_MIN_GAP_MS as WATCH_MIN_GAP_MS_SHARED,
  WATCH_NOTES_MS as WATCH_NOTES_MS_SHARED,
  grabStill,
  type WatchHandle,
  type WatchPace,
  type WatchSheetMeta,
  type WatchTuning,
} from './watch-mode';
import {
  buildDetailPrompt,
  buildWatchPrompt,
  compressScene,
  DEFAULT_DETAIL_PROMPT,
  DEFAULT_WATCH_PROMPT,
  emptyScene,
  idleAllowsSpeak,
  mergeScene,
  mergeTopics,
  parseWatchReply,
  pickTopic,
  type SceneArchive,
  type TalkTopic,
} from './game-talk';
import { listWindows, readForeground, type ForegroundInfo } from './idle';
import { composeGrid, GRID_FRAMES, removeQuietly } from './grid';
import { DETAIL_STOCK, WATCH_STOCK, freshTemplate } from './legacy-prompts';
import { companionLookPrompt } from './mind/prompts';
import { chatHandoffText, chatQuestion, chatSystem, searchFollowSystem } from './mind/chat-prompt';
import {
  composeCompanionSystem,
  composeLookSystem,
  composeSaySystem,
  contextBlock,
} from './mind/context';
import { createSpeakAbout, type SpeakAboutPet } from './see/wire';
import { contextLine, pushTimeline, readLiveContext, type TimelineEntry } from './screen-context';
import { normalizeWatchMode, pageName, pickWindow, targetLine, type WatchMode, type WindowInfo } from './screen-target';
import { searchWeb, wikiLine, type SearchProvider } from './web-search';
import { createSubtitleBook } from './bili-subtitle';
import { createStoryCache } from './bili-story';
import { createSearchRunner, failedNote, parseToolCall, SEARCH_TOOL_HINT } from './chat-search';
import { pruneDir } from './retention';
import { dataLayout, migrateLayoutSync } from './layout';
import { readTailLines } from './log-tail';
import { looksLikeEcho } from './memory-echo';
import { refreshBalance as refreshBalanceImpl, type BalanceDeps } from './balance/refresh';
import { createPlayback } from './voice/playback';
import { createLateBubble } from './voice/late';
import { createLyricAgent } from './lyric-agent';
import { playGuardMs, SYNTH_GUARD_MS, type SpeakPriority } from './core/speak-center';
import { applyVoicePick, nextVoicePick, pickOf, voicePickWord, type VoicePick } from './core/voice-presets';
import { MEMORY_USAGE_RULES } from './pipeline/style';
import { reasonBlock } from './pipeline/reason';
import { modelSeesImages, screenImageBlock, screenImageDataBlock } from './screen-image';
import { MOUTH_QUEUE_MAX, priorityFor } from './pipeline/level';
import { createRegistry } from './pipeline/registry';
import { EAR_SOURCE, earEvent, urgentEvent } from './sources/ear';
import { MANUAL_SOURCE, manualEvent } from './sources/manual';
import { VISION_SOURCE, visionEvent } from './sources/vision';
import { CHAT_MIND } from './minds/chat';
import { SCREEN_MIND } from './minds/screen';
import { MOUTH_SINK } from './sinks/mouth';
import { createSpeakCarry } from './say/carry';
import { createSpeakCenter, type SpeakSpec } from './say/center';
import { createSynthCache } from './say/synth';
import { createSpeakLoop } from './say/loop';
import { runLook } from './see/look';
import { companionLook } from './see/companion-look';
import { BUBBLE_SINK } from './sinks/bubble';
import { HINT_SINK } from './sinks/hint';
import { ANIM_SINK } from './sinks/anim';
import { HANDOFF_SINK } from './sinks/handoff';
import { createMind, MindCancelledError } from './pipeline/mind';
import { CARD_INJECT, makeCard, normalizeCardText, parseRemember, pickCards, splitOverflow, touchCards } from './pipeline/cards';
import type { Card } from './pipeline/cards';
import { createSessionStore, ROLL_CHARS, type SessionStore } from './pipeline/session';
import { appendScreen, dayOf, readScreens, screenBlock } from './pipeline/screens';
import { isDuplicateThought, recentThoughts, shouldRecordThought } from './pipeline/thought';
import { pickFallback, sayOncePrompt, tidySayOnce } from './pipeline/say-once';
import { createPetServices, ServiceError } from './core/create-pet-services';
import { PET_CALL_IDENTITY } from './llm-call';
import { parseStandaloneRuntime, probeStandalone } from './core/connection';
import type { BubbleRequest, EyeRequest, PetServices, VoiceRequest } from './core/pet-services';
import { profileNameFrom, storageEntries } from './storage-paths';
import { parseStateWaitQuery, PollStateStore } from './state';
import { composeSystemPrompt, petPersona } from './persona';
import { splitSentences } from './say-split';
import {
  HelperProcess,
  defaultElectronExe,
  electronLandingDir,
  ensureElectronDownload,
  hasGraphicalDisplay,
  resolveElectronPath,
} from './helper-process';

/** 插件行 id（与 cordis.patch.yml 一致） */
export const name = 'pet';
/** 需要注入的服务：webServer（路由）+ agentDefaultModel（当前服务商）+ credentials（凭证）+ llm（对话模型调用）+ commands（/balance 斜杠命令）+ connection（桌面 Helper「打开网站」用的已鉴权站点 URL） */
export const inject = ['webServer', 'agentDefaultModel', 'credentials', 'llm', 'commands', 'connection'];

/** 本包目录：宿主构建产物位于 lib/，其上一级即包根。 */
const PACKAGE_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** 包内 assets 根 */
const PACKAGE_ROOT_ASSETS = join(PACKAGE_ROOT, 'assets');

/** 包内表情包目录（表情包池的最后一环：assets/memes/<名称>.png） */
const PACKAGE_MEMES_DIR = join(PACKAGE_ROOT_ASSETS, 'memes');

/**
 * 从会话事件里抠出一句文本（旁听吐槽用）。
 *
 * 为什么要单独一个函数：DSH 的消息形状随版本变过（string / `{content}` / content 分段数组 /
 * `{text}`），旧 chatter 里那段 `extractText` 是踩过坑才写成的，这里保留同样的语义，
 * 免得升级宿主后旁听突然不说话了。
 */
function messageTextOf(message: unknown): string {
  if (!message) return '';
  if (typeof message === 'string') return message;
  const obj = message as { content?: unknown; text?: unknown };
  if (typeof obj.content === 'string') return obj.content;
  if (Array.isArray(obj.content)) {
    return obj.content
      .map((part) => {
        if (typeof part === 'string') return part;
        const text = (part as { text?: unknown })?.text;
        return typeof text === 'string' ? text : '';
      })
      .filter(Boolean)
      .join(' ');
  }
  if (typeof obj.text === 'string') return obj.text;
  return '';
}

/** 路由前缀 */
const ROUTE_PREFIX = '/dsh-pet-7340';

/**
 * ffplay 起进程到真的出声之间的延迟（毫秒）：气泡要等语音**开始**才冒，
 * 所以从这里起算而不是从 spawn 起算。180ms 是这台机器上的实测手感。
 */
const VOICE_START_DELAY_MS = 180;

/** 气泡在语音结束后再挂多久（哥哥 10-31 定：语音结束 + 2 秒才收）。 */
const VOICE_TAIL_MS = 2000;

/** 配了表情包时，图单独展示多久（哥哥 10-31 定：表情包展示 4 秒）。 */
const MEME_SHOW_MS = 4000;

/** 说完到出表情包之间停多久（哥哥 11-02：「念完等一秒出图」）。 */
const MEME_TAIL_DELAY_MS = 1000;

/**
 * 两句之间至少隔多久才开口（哥哥 10-31：「新的一句要延长一秒后再念」）。
 * 紧挨着叠上来会听成抢话：上一句刚开始不到 1 秒就又来一句时，先等够 1 秒。
 */
const SAY_GAP_MS = 500;

/**
 * 模型配置里那一项现在是「关 / 本地 / 云」里的哪一个。
 *
 * 三处要用它：状态气泡、右键菜单的「嗓子 / 眼睛」显示、以及点击后的循环切换。
 * 放成模块级函数是为了**只有一套判定**——之前状态气泡和菜单各写一遍，改一处忘一处。
 */
function backendWordOf(capability: { enabled: boolean; backend: { kind: string } }): BackendWord {
  if (!capability.enabled) return 'off';
  return capability.backend.kind === 'local' ? 'local' : 'remote';
}

/**
 * 排障用：设了 `DSH_PET_DEBUG_LOG` 就把关键路径（尤其"为什么这一拍不说话"）写进那个文件。
 * 不设环境变量时**一个字节都不写**——用户机器上不该凭空多出日志文件。
 * 为什么不用 console：独立版里 CLI 的 stdout 由宿主转发，只写了启动那一段，
 * 之后 console.log 不再进 launcher.log，排障等于瞎着看。
 */
function debugTrace(message: string): void {
  const file = process.env.DSH_PET_DEBUG_LOG;
  if (!file) return;
  try {
    appendFileSync(file, `${new Date().toISOString()} ${message}\n`, 'utf8');
  } catch {
    /* 排障日志绝不影响主流程 */
  }
}

/**
 * 宿主是不是 **DSH 桌面应用**（Electron 宿主）。
 *
 * 判据只用 `process.versions.electron`：桌面应用以 `ELECTRON_RUN_AS_NODE=1` 跑宿主（见 dsh.cmd），
 * 该字段照样在；而 `dsh web` / 独立模式都是纯 Node 进程，取不到它。据此把「打开网站」自动分派：
 * 桌面宿主 → 唤起桌面应用窗口（helper 走 `dsh://open`），其余 → 浏览器打开站点。
 */
const isDesktopHost = (): boolean => Boolean(process.versions.electron);

/** 不同扩展名对应的 Content-Type 映射 */
const MIME: Record<string, string> = {
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.jsonc': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/**
 * 规范化并校验请求路径，确保它在 assets 根目录内（防路径穿越）。
 * @returns 规范化后的绝对文件路径；非法（穿越）时返回 undefined
 */
function resolveAsset(root: string, rel: string): string | undefined {
  if (rel.length === 0) return undefined;
  const candidate = normalize(join(root, rel));
  const rootWithSep = root.endsWith(sep) ? root : root + sep;
  if (candidate !== root && !candidate.startsWith(rootWithSep)) return undefined;
  return candidate;
}

/** 在 root 下解析并确认实体存在；非法（穿越）或不存在时返回 undefined */
function resolveExisting(root: string, rel: string): string | undefined {
  const candidate = resolveAsset(root, rel);
  return candidate && existsSync(candidate) ? candidate : undefined;
}


// 配置的读取/校验/合并/保存全部收敛在 ./config（readAllConfig / saveUserConfig，host 自包含实现，
// 不 import src/shared —— DSH 单文件加载约束）。本文件不再保留任何配置逻辑，只消费成品返回值。

/** 该宠物是否参与桌面模式（Electron 透明窗） */
const isDesktopVisible = (display: unknown): boolean => display === 'desktop' || display === 'both';




// ---------------------------------------------------------------------------
// 额外宠物（pet pack）说明：校验/扫描已收敛到 ./config（readAllConfig 内部逐字段合并），
// 这里不再有 host 侧拷贝——文件宠物与主宠物一样，统一从 readAllConfig 的成品读取。
// ---------------------------------------------------------------------------

/** 宿主插件主体：注册 `/dsh-pet-7340` 前缀路由 + 斜杠命令（/balance /pet /chat）。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- DSH 注入的 ctx（webServer/locale 等 service 无静态类型）
export function apply(ctx: any): void {
  // 用户数据根：配置与用户素材统一收敛于此（扩展包按 <插件id> 各自建目录）
  const dshHome = resolveDshHome();
  const userRoot = dataDirIn(dshHome);
  // 【汐儿 · 11-20 m32061】数据目录换新布局：老结构（companion-shots / logs\陪伴 / 空的 陪伴\）
  // 在启动时搬一次，搬完写 layout.json 做标记。之后所有路径都从 dataLayout() 取。
  const layout = dataLayout(userRoot);
  migrateLayoutSync(userRoot, (line) => console.log(line));
  /**
   * 屏幕流水（`memory/screens/<日期>.jsonl`）：和「说了什么」分家，只做注入、不进对话历史。
   *
   * 为什么声明在这里：下面的 `ctx.effect` 一注册就**当场执行**（清理定时器那一段会 prune 它），
   * 声明要是写在使用点后面，启动就会 `Cannot access 'screensDir' before initialization`
   * ——2026-11-20 实测踩到（独立模式日志「初始化某项失败（已跳过）」），别挪回去。
   */
  const screensDir = join(userRoot, 'memory', 'screens');

  /** 装桥插件进 DSH（实现与坑都在 ./bridge/install 的文件头）：源目录、profile 补丁、junction 都由它管 */
  const installBridgeToDsh = async (): Promise<{ ok: boolean; message: string }> =>
    installBridgeToPlugin({
      resourcesPath: (process as { resourcesPath?: string }).resourcesPath,
      cwd: process.cwd(),
      dshHome,
    });

  // 用户主配置（可编辑层）与文件宠物目录；配置读取/合并统一走 readAllConfig（./config）。
  // 主配置是 **JSONC**（main-config.jsonc）——与包内默认 config.jsonc 同名同格式：
  // 「同步」写进去的就是带注释的原文，扩展名如实反映内容（旧版 main-config.json 只读回落 + 启动迁移）
  const userConfigPath = join(userRoot, 'main-config.jsonc');
  const legacyUserConfigPath = join(userRoot, 'main-config.json');
  const petConfigDir = join(userRoot, 'pet');
  // ---- 「接入 DSH」跨进程桥：发现文件 + 运行态 ------------------------------
  // 桥插件（dsh-pet-bridge）把地址写进 <userRoot>/dsh-bridge.json，这边读它反连；
  // 独立模式没有 DSH 会话（伪 ctx 不订阅事件），所以只能走文件 + HTTP。
  let dshBridgeUrl = '';
  let dshBridge: DshBridgeState = EMPTY_BRIDGE_STATE;
  /** 最后一次**连得上**时桥上的开关（DSH 关掉后 discovery 还在、状态却读不到——菜单别显示成「关」） */
  let dshBridgeWanted = false;
  /** 重读发现文件并问一次桥：返回最新运行态（桥不在就回落 EMPTY） */
  const refreshDshBridge = async (): Promise<DshBridgeState> => {
    const discovery = await readDshBridgeDiscovery(userRoot);
    if (discovery === null) {
      dshBridgeUrl = '';
      dshBridge = EMPTY_BRIDGE_STATE;
      dshBridgeWanted = false;
      return dshBridge;
    }
    dshBridgeUrl = discovery.url;
    dshBridge = await fetchDshBridgeState(discovery.url);
    if (dshBridge.available) dshBridgeWanted = dshBridge.enabled;
    return dshBridge;
  };
  /**
   * 「接入 DSH」开着时，把看到的东西交给会话，身体自己**不再生成、不再出声**。
   *
   * 哥哥 11-09 选 A：以前接入时身体先说一遍、又把描述投进会话，DSH 再答一遍——
   * 同一件事她说两遍。现在接入时「看一眼/陪伴」只负责看，说什么由会话里那只鱼决定，
   * 回复由桥（agent/turn-stopping）推回来变气泡+朗读。
   *
   * 返回 true = 已经交给会话（调用方到此为止，别自己说）；false = 没接入 / 投递失败，照旧本地处理。
   */
  const bridgeHandoff = async (
    kind: 'look' | 'watch',
    detail: string,
    shot?: string,
  ): Promise<boolean> =>
    bridgeHandoffToDsh(
      {
        refresh: refreshDshBridge,
        url: () => dshBridgeUrl,
        wanted: () => dshBridgeWanted,
        say: sayToDsh,
        debug: debugTrace,
      },
      kind,
      detail,
      shot,
    );
  /**
   * 【汐儿 · 11-25 任务 5】「真发图」开关：配置顶层 `look.sendImage`，默认关。
   * 开着也还要模型声明能看图才真发（见 screen-image.ts 的 modelSeesImages）；
   * 不声明 = 只发描述，跟老样子一样。
   */
  const lookSendImageEnabled = (): boolean => {
    const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
    const look = conf.look;
    if (look === null || typeof look !== 'object' || Array.isArray(look)) return false;
    return (look as Record<string, unknown>).sendImage === true;
  };
  /**
   * 【11-26 任务 5 合并】「看图直接用对话模型」开关：配置顶层 `look.visionWithChat`，默认关。
   * 开着 = 看一眼不再单独跑识图那一路，直接把截图交给对话模型（一次调用、一份钱）；
   * 关着 = 老的「识图出描述 → 对话模型接话」两段。
   */
  const lookVisionWithChat = (): boolean => {
    const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
    const look = conf.look;
    if (look === null || typeof look !== 'object' || Array.isArray(look)) return false;
    return (look as Record<string, unknown>).visionWithChat === true;
  };
  /**
   * 会话在右键菜单里的短名：`目录名·id 后 5 位`（例 `AI·8f326d`）。
   *
   * 为什么要带 id 尾巴：哥哥有同名/同目录的会话（群聊那次就点错过），光看标题分不清；
   * 菜单 label 上限 32 字，前缀「状态：接入 · ✓ 」已占 8 字，所以这里压到 ≤16 字。
   */
  const dshSessionLabel = (session: DshBridgeState['sessions'][number]): string => {
    const base = (session.title.trim() !== '' ? session.title : session.cwd.split(/[\\/]/).filter(Boolean).pop() ?? '').trim();
    const head = base === '' ? '会话' : base.length > 10 ? `${base.slice(0, 10)}…` : base;
    return `${head}·${session.id.slice(-5)}`;
  };
  // 配置路径集（readAllConfig 的唯一输入：内置默认 + 用户主配置 + 文件宠物目录）
  const configPaths: ConfigPaths = {
    defaultFile: join(PACKAGE_ROOT, 'assets', 'config.jsonc'),
    userFile: userConfigPath,
    legacyUserFile: legacyUserConfigPath,
    petDir: petConfigDir,
  };
  // 老用户一次性迁移：main-config.json → main-config.jsonc（重命名，内容一字不动；
  // 新文件已存在则不动旧文件）。失败不影响运行——读取侧对旧路径有回落。
  migrateUserConfig(configPaths, (msg) => console.log('[dsh-pet] ' + msg));
  // 用户动画目录（thumb 播放时优先于包内素材；webm 放 main-animation/webm/，mov（macOS 定制）放 main-animation/mov/）
  const thumbUserRoot = join(userRoot, 'main-animation');
  // 碎碎念本地池（【本鱼改造】10-28 加）：文件在就从池里取句子、不叫模型。
  // 与主配置同住数据根，所以用户改的永远是同一处（$DSH_HOME/dsh-pet/碎碎念池.json）。
  const whisperPoolFile = join(userRoot, '碎碎念池.json');
  const whisperPoolCache = createWhisperPoolCache();
  /**
   * 【本鱼改造 · 10-31】把包内自带的一份碎碎念池落盘。
   *
   * 为什么要有它：以前只在「打开池子」时才顺手生成 3 条示例，结果是**刚装好一条都没有**，
   * 碎碎念永远安静 —— 用户看到的却是「默认打开了碎碎念却不说话」。
   * 现在安装包自带 `assets/whisper-pool.json`，首次启动抄一份到数据根。
   * 只在文件不存在时写：**绝不覆盖用户改过的池子**。
   */
  const seedWhisperPool = (): void => {
    if (existsSync(whisperPoolFile)) return;
    try {
      mkdirSync(userRoot, { recursive: true });
      const bundled = join(PACKAGE_ROOT_ASSETS, 'whisper-pool.json');
      const content = existsSync(bundled)
        ? readFileSync(bundled, 'utf8')
        : `${JSON.stringify([{ text: '冒尖的白米饭最好吃。' }, { text: '用户，记得喝口水。' }], null, 2)}\n`;
      writeFileSync(whisperPoolFile, content, 'utf8');
    } catch {
      // 写不进去就安静着：碎碎念少说话，不影响启动与其它功能
    }
  };
  // 用户表情包目录（碎碎念/对话配图的图片：优先于包内 assets/memes，加图不必改包）
  const memesUserRoot = join(userRoot, 'memes');
  /**
   * 表情包目录链 —— 与动画素材（/thumb）**同一套素材归属语义**：
   *   - `pet/<素材根>-memes/` 存在（种类自带表情包）：**只查它**，池与路由都不回落——
   *     查不到即 404 / 该条目剔除（与 `pet/<素材根>-animation/` 的独占规则逐字一致）；
   *   - 否则：用户目录 `$DSH_HOME/dsh-pet/memes/` 优先，其次包内 `assets/memes/`（逐文件合并，
   *     与「main-animation/<ext> → 包内 assets/<ext>」的主素材链同构）。
   * 池（readMemePool）与路由（/pic/memes）必须走**同一个函数**：池里能选的名字，
   * 路由必须取得到，否则气泡配图会图裂。
   * 素材根一律先过 resolveAsset：它来自 URL 段，Windows 上 %5C 解出的反斜杠不会被
   * rest.split('/') 切开，直接 join 会让 `..\..\x` 逃出用户根读盘（与 /thumb 同一道防线）。
   */
  const memeDirsFor = (assetRoot: string): string[] => {
    const own = resolveAsset(petConfigDir, assetRoot + '-memes');
    if (own !== undefined && existsSync(own)) return [own];
    return [memesUserRoot, PACKAGE_MEMES_DIR];
  };
  /** 某条目**实际可抽**的表情包池 = 库（memes + 目录链）按 `memePool` 收窄。
   *  【本鱼改造 · 表情包池】碎碎念抽卡、对话选图清单、碎碎念池配图都走这一个口径，
   *  免得「设置页里删掉的图还被抽出来」。 */
  const memePoolFor = (entry: string, conf: Record<string, unknown>): ReturnType<typeof readMemePool> =>
    applyMemePool(readMemePool(conf.memes, memeDirsFor(entry)), conf.memePool);
  /**
   * 【本鱼 · 11-01】说完一句后随机抽一张表情包（返回绝对路径）。
   * 哥哥要的：「说完后挑个表情包发出来」——只抽池里真实存在的图，抽不到就安静。
   */
  const pickMemeImage = (petId: string): string | undefined => {
    // 【本鱼 · 11-02】哥哥报「说完没有表情包」：抽不到图时静默，查起来全靠猜，
    // 这里把每一次抽卡结果写进 logs/meme.log（池子大小、抽中谁、目录命不命中）。
    const note = (line: string): void => {
      try {
        const dir = join(userRoot, 'logs');
        mkdirSync(dir, { recursive: true });
        appendFileSync(join(dir, 'meme.log'), `${new Date().toISOString()} ${line}\n`);
      } catch {
        /* 日志失败不影响抽卡 */
      }
    };
    try {
      const found = findPetInstance(readAllConfig(configPaths), petId);
      if (!found) {
        note(`${petId}: instance not found`);
        return undefined;
      }
      const pool = memePoolFor(found.entry, found.conf);
      const picked = pickMeme(pool);
      if (!picked) {
        note(`${petId}: empty pool dirs=${memeDirsFor(found.entry).join('|')}`);
        return undefined;
      }
      const dir = memeDirsFor(found.entry).find((d) => existsSync(join(d, picked.name + '.png')));
      note(`${petId}: pool=${pool.length} picked=${picked.name} dir=${dir ?? 'MISSING'}`);
      return dir ? join(dir, picked.name + '.png') : undefined;
    } catch (error) {
      note(`${petId}: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }
  };
  /**
   * 【本鱼改造 · 模型网关】条目配置里 chat 后端不是「会话」时，碎碎念与对话改走网关
   * （哥哥要的「自己填 key / 接本地模型」）。session 后端仍走 dsh-llm 那条老路：
   * 不接网关就不改变现有行为，接了也只影响这一个功能。
   */
  const usesOwnModel = (conf: Record<string, unknown>): boolean => {
    const chat = parseModelConfig(conf.model).chat;
    return chat.enabled && chat.backend.kind !== 'session';
  };
  // 【本鱼 · 11-01】看一眼的第二步要调聊天模型：这里也得把云端的 baseUrl/apiKey 从 AI 设置补齐。
  // 少了这一步「看一眼」会在最后一步报「还没填服务地址（baseUrl）」（哥哥实测踩到的就是这个）。
  const gatewayFor = (conf: Record<string, unknown>) =>
    createModelGateway({ readConfig: () => fillCloudBackend(parseModelConfig(conf.model)), session: null , extraHeaders: backendHeaders });
  // 轮询统一状态（S）：前端 1s 轮询的**唯一**数据源（余额 / 工作状态 / 通知 / 宠物说话）。
  // 所有写入走 state.writeSection / writePet（由它统一更新 counter），见 ./state 的说明。
  const state = new PollStateStore();
  // 第三方右键菜单注册表（issue：第三方菜单项）：**进程内存态**，不落盘，重启即空。
  // 与 S 的关系：注册表本身写进 S 的 sections.menu（两端据此拼「更多」）；点击事件**不进 S**——
  // 它是触发不是状态，走 /menu/events 的读取即消费，只给注册它的那个 owner 看。见 ./menu 的说明。
  const menuRegistry = new MenuRegistry();
  // 对外 Cordis 服务（宿主半侧）：与页面侧的 petApi7340 同名，但分属两个容器，互不可见也互不覆盖。
  // 只暴露 register（返回注销函数，配合 ctx.effect 在卸载时自动清理）与 list（排障用）；
  // 不暴露 unregister：注销走返回值，避免任何插件都能注销别人的 provider。
  // 对外服务（气泡/嘴/眼）要等下面的 core 造出来才能提供，所以这里是**懒代理**：
  // 别的插件在加载早期就能 get 到对象，真正调用时 core 早已就绪（同类插件的常规时序）。
  let servicesProvider: ((petId: string) => PetServices) | null = null;
  const servicesOf = (petId: string): PetServices => {
    if (!servicesProvider) throw new Error('桌宠服务还没就绪（进程刚启动？稍后再试）');
    return servicesProvider(petId);
  };
  ctx.provide('petApi7340', {
    balance: {
      register: registerBalanceProvider,
      list: listBalanceProviders,
    },
    /** 【本鱼改造 · 对外服务】DSH 侧让桌宠冒话/念出声/看图；跨进程入口是 /services/*。 */
    services: {
      bubble: {
        say: (request: BubbleRequest) => servicesOf(request.petId).bubble.say(request),
        clear: (petId: string) => servicesOf(petId).bubble.clear(petId),
        current: (petId: string) => servicesOf(petId).bubble.current(petId),
      },
      voice: {
        speak: (request: VoiceRequest) => servicesOf('main').voice.speak(request),
        available: () => servicesOf('main').voice.available(),
      },
      eyes: {
        look: (request: EyeRequest) => servicesOf('main').eyes.look(request),
        available: () => servicesOf('main').eyes.available(),
      },
      snapshot: (petId = 'main') => servicesOf(petId).snapshot(),
    },
  });
  // 播放记录表（issue #122 第 3 项「播放与完成回执」）：**由渲染端上报驱动**的状态机 + 等待者。
  // 与 S 无关：播放记录是 per-caller 资源（只有发起那次点播的调用方关心、有生命周期、数量随
  // 第三方调用方增长），塞进 1s 全局广播会让每个窗口为每个功能付流量。见 ./playback 的说明。
  const playback = new PlaybackStore();
  // 工作状态联动快照（/work-status 端点响应，浏览器 1s 轮询）：state=当前活动状态（null=空闲）、
  // task=当前任务详情、ts=最近变化时间（轮询侧检测变化用）。气泡文案不在此：浏览器读配置
  // events.workStatusTexts（host 不内置文案）。
  // 聚合与展示选择都在 WorkStatusStore（host/work-status.ts，纯逻辑可单测）：**state 与 task 都按
  // 会话存**——task 曾是全局单值，写过一次就跟着此后所有会话活动一直显示（issue #59）。
  // 进程内内存态：重启回空闲；每次会话事件有实际状态变化才更新（签名比对防刷屏）。
  const workStatus = new WorkStatusStore();
  /** 外部写入槽：固定会话 id，最后写入者生效；不做多写者仲裁/租约/会话管理 */
  const EXTERNAL_WORK_SESSION = 'api';
  let externalWorkSeq = 0;
  // 工作状态快照 → 写进 S（前端 1s 轮询 /state 后按 counter 变化渲染）。
  // **只在内容真的变了时才写**：每次写都会推进 counter，前端据此重播档位动画——
  // 会话事件很密（每个 tool/call 都来），无条件写会把动画刷成幻灯片。
  // 判据用**内容**（state + task）而不是 store 的 ts：ts 是 Date.now()（毫秒分辨率），
  // 同一毫秒内连改两次会被误判成"没变化"而漏写（测试里连发事件就会踩到）。
  // data 里不再带 ts：「变了没有」已由叶子 counter 承担，少一个会漂移的第二信号。
  //
  // **忙碌档抖动抑制（滞回）**：工具秒回时 `tool/call` 报 working、`tool/result` 报 result，
  // 一次回复里能来回切十几次；每切一次前端就把 10s 的片段从第 0 帧重播，观感即"一秒一刀"
  // （实测 6 次快工具调用 → 13 次换片，working 每次只活 1~2 秒）。
  // 这里只压 **working ↔ result 这对忙碌档之间的互切**：距上次写入不足 WORK_STATE_GAP_MS
  // 就先不写，**但不丢**——挂一个 trailing 定时器，到点重新取快照补写，所以最终状态一定落地，
  // 只是最多晚 GAP。
  //
  // 刻意**不压**的对象（"写完立刻可见"是既有契约，动它会把一串宿主回归测试打翻）：
  //   - 回空闲 / 终态（success、error）：反馈不能迟到；
  //   - 任何进/出忙碌档以外的变化（thinking、waiting、…）；
  //   - 任务文案变化（todo/write 的 task）：气泡文字优先于动画平滑，而且它可能伴随
  //     "展示会话切到另一只"（同档但 task 不同），那不是抖动。
  // 为什么压在这里而不是两个前端：网页 overlay 与桌面 helper 消费的是同一个叶子，
  // 一处压住两端同时生效，也不必在前端各维护一份状态机。
  const WORK_STATE_GAP_MS = 5000;
  /** 忙碌档：只有这两个档位之间的互切算"抖动"，其余档位变化一律立即写 */
  const isBusyTier = (s: string | null): boolean => s === 'working' || s === 'result';
  let publishedWork = '\u0000';
  let publishedState: string | null = null;
  let publishedTask: string | null = null;
  let publishedWorkAt = 0;
  let workFlushTimer: ReturnType<typeof setTimeout> | null = null;
  const publishWorkStatus = (): void => {
    const snap = workStatus.snapshot();
    const key = String(snap.state) + '\u0000' + String(snap.task);
    if (key === publishedWork) return;
    // 抖动判定：文案没变、且前后都是忙碌档（同档已被上面的 key 短路掉，这里必是互切）
    const churn = snap.task === publishedTask && isBusyTier(publishedState) && isBusyTier(snap.state);
    const wait = WORK_STATE_GAP_MS - (Date.now() - publishedWorkAt);
    if (churn && wait > 0) {
      // 压住这一拍：到点再取**最新**快照补写（不要在这里缓存 snap——期间可能又变了）
      workFlushTimer ??= setTimeout(() => {
        workFlushTimer = null;
        publishWorkStatus();
      }, wait);
      return;
    }
    if (workFlushTimer !== null) {
      clearTimeout(workFlushTimer);
      workFlushTimer = null;
    }
    publishedWork = key;
    publishedState = snap.state;
    publishedTask = snap.task;
    publishedWorkAt = Date.now();
    state.writeSection('workStatus', { state: snap.state, task: snap.task });
  };
  // 占用锁（issue #122 第 4 项「独立动作/气泡占用」）：**内存态**一把锁 + TTL，第三方联动期间
  // 独占这只宠物——除持锁者外谁都动不了它（随机链、碎碎念、余额、工作状态一概让路）。
  //
  // 它自己**不带定时器**：过期是懒判的，叶子里的 `expiresAt` 是唯一真相，渲染端据此**自己**
  // 解除静止；这里只负责把状态变化同步进 S 的 `pets.<id>.lock`。见 ./lock 的四条边界
  // （无锁 = 现状零变化 / 有界 / 续期即心跳 / 无定时器）。
  const lock = new LockStore({
    onChange: (petId, data) => state.writePet(petId, 'lock', data),
  });

  // 实况快照（issue #122 第 1 条）：桌面渲染端变化时上报，第三方用 GET /pose 读。
  // 网页端不走这里——它的位置**天生每个页面一份**，走页面内的 Cordis 服务 `petApi7340`。
  const pose = new PoseStore();

  /**
   * `?surface=` 的**参数级**校验（缺省 / 非法 → `bad-request`）。放在读盘之前：必然失败的请求
   * 不碰磁盘（与 pet 空串同一处境）。通过则给出收窄后的取值。
   */
  const surfaceParam = (params: URLSearchParams): { ok: true; want: Surface } | { ok: false; res: RouteResult } => {
    const want = normalizeSurface(params.get('surface'));
    if (want !== null) return { ok: true, want };
    return {
      ok: false,
      res: { kind: 'json', status: 200, obj: { ok: false, reason: 'bad-request', message: SURFACE_TEXT } },
    };
  };

  /**
   * `?surface=` 与该宠物 `display` 的对齐校验（issue #122 第 1 条）：不满足 → `pet-not-displayed`
   * + **实际 display 原样回给调用方**（调用方据此一眼知道该怎么办），放行回 null。
   *
   * 这是**前置校验**，不是按面分发——指令照旧写进同一个叶子、两端内容照旧完全一致
   * （要"网页播 A、桌面播 B"用两只宠物表达，见 ./surface 的第 1 条边界）。
   */
  const surfaceMismatch = (pet: Record<string, unknown>, petId: string, want: Surface): RouteResult | null => {
    const display = String(pet.display ?? '');
    if (displayCovers(want, display)) return null;
    return {
      kind: 'json',
      status: 200,
      obj: {
        ok: false,
        reason: 'pet-not-displayed',
        message: petId + ' 的显示模式是 ' + display + '，不满足 surface=' + want,
        display,
      },
    };
  };

  /**
   * 决策函数**之后**的 surface 校验（`/anim`、`/broadcast`、`/bubble/clear`、`/position`、
   * `/throw` 共用）：这五条的 pet 解析住在各自的决策模块里，所以这里按 `petId` 再查一次实例取
   * `display`（配置已在手，成本可忽略）。放行回 null。
   *
   * 位置与 `lockBlocked` 一致——都在决策函数之后、任何副作用之前，所以校验顺序是
   * 「body → pet → surface → 锁」。
   */
  const surfaceBlocked = (
    cfg: Record<string, Record<string, unknown>>,
    petId: string,
    params: URLSearchParams,
    fallback?: Surface,
  ): RouteResult | null => {
    // 进程内调用（陪伴/右键菜单/碎碎念）没有 ?surface= 这回事：它们是宿主自己的功能，
    // 目标就是「哪端在显示就写哪端」，按调用方给的 fallback（一般为 any）判。
    // HTTP 路由照旧**强制必填**——那是给第三方定的契约，不能放宽。
    const raw = params.get('surface') ?? fallback ?? null;
    const want = normalizeSurface(raw);
    if (want === null) {
      return {
        kind: 'json',
        status: 200,
        obj: { ok: false, reason: 'bad-request', message: SURFACE_TEXT },
      };
    }
    return surfaceMismatch(findPetInstance(cfg, petId)?.pet ?? {}, petId, want);
  };

  /**
   * 路由层的 pet 参数解析（`/lock`、`/lock/release`、`/whisper`、`/chat` 用——这四条没有独立决策层；
   * `/anim`、`/broadcast`、`/bubble/clear`、`/position`、`/throw` 的同一套校验住在各自的决策模块里，
   * 口径与这里逐字一致）：**必填**且必须真实存在。
   *
   * 两种失败分开报（issue #122 第 1 条「绝不默认退到列表第一只」）：
   * 没给 / 空串 → `pet-required`；给了但配置里没有 → `unknown-pet`。
   *
   * 收紧前这四条是 `get('pet') || resolveActivePetId() || 'main'`：缺省会落到"当前桌宠"
   * = **有效宠物列表第一只**（`/whisper`、`/chat` 更彻底——`?? ''` 直接空串：人设按 main 条目取、
   * 生成结果写进没人消费的 `pets[""].say`，还回 ok:true——钱花了、话丢了、调用方以为成功）。
   * 落点随用户 /pet 操作而变、失败也不报，第三方无从预期，故整条缺省链已删除：
   * pet 与 `/pet-display` 的 `id` 一样是必填项。
   *
   * `cfg` 传**惰性读取**：pet 空串时不必碰磁盘（与 /broadcast 的 text/duration 同一处境，
   * routes.test.ts 里"配置不可达"那一组断言正是靠这个顺序钉住的）。
   *
   * `opts.surface` = 是否同时校验 `?surface=`。**只对会产生渲染端可见效果的端点开**：
   * `/lock`、`/whisper`、`/chat` 的 POST。`/lock/release` 与 `/chat` 的 GET 不开——
   * 释放必须永远能成功（否则宠物中途被隐藏就撤不掉锁），读记忆与显示在哪一端无关。
   */
  const requirePet = (
    params: URLSearchParams,
    cfg: () => Record<string, Record<string, unknown>>,
    opts?: { surface?: boolean },
  ):
    | { ok: true; petId: string; entry: string; conf: Record<string, unknown>; pet: Record<string, unknown> }
    | { ok: false; res: RouteResult } => {
    const fail = (reason: 'pet-required' | 'unknown-pet', message: string): { ok: false; res: RouteResult } => ({
      ok: false,
      res: { kind: 'json', status: 200, obj: { ok: false, reason, message } },
    });
    const petId = String(params.get('pet') ?? '').trim();
    if (!petId) return fail('pet-required', 'pet 必填：要指定操作哪只桌宠');
    // surface 分两步：参数级校验在读盘之前（必然失败的请求不碰磁盘），显示模式校验在找到宠物之后。
    let want: Surface | null = null;
    if (opts?.surface === true) {
      const p = surfaceParam(params);
      if (!p.ok) return { ok: false, res: p.res };
      want = p.want;
    }
    // 一次查找同时给出"存在性"与"所属条目"（entry 即素材根，/chat 读记忆分桶要用）+ 条目配置
    // （/chat 取 chatMemoryRounds 要用）——调用方拿到的就是校验时那份快照里的值，不必再查一次。
    const found = findPetInstance(cfg(), petId);
    if (!found) return fail('unknown-pet', '没有这只桌宠：' + petId);
    if (want !== null) {
      const mismatch = surfaceMismatch(found.pet, petId, want);
      if (mismatch) return { ok: false, res: mismatch };
    }
    return { ok: true, petId, entry: found.entry, conf: found.conf, pet: found.pet };
  };

  /**
   * 动作端点的占用门禁（`/anim`、`/broadcast`、`/position`、`/throw`、`/bubble/clear` 共用）：
   * 放行回 null，否则直接给出路由应答。抽成一个函数，是为了让"哪些接口受占用约束"只有一处可查。
   *
   * **无锁时按「有没有带 `lock`」分流**：没带 → 返回 null（既有调用方一个字都不用改）；
   * 带了但查不到锁 → `lock-lost`，旧租约不能继续执行迟到请求。
   * 没带这一支就是「不传 lock = 现状零变化」（issue #122 最重要的边界）的落点。
   *
   * 位置放在决策函数**之后**：`petId` 要先解析出来才知道问哪只宠物的锁，而这时还没有任何副作用
   * （没写叶子、没建播放记录、没调模型）。所以"先判锁再干活"这个意图是满足的，只是与
   * body 校验的先后为「body → pet → 锁」——两者都不合法时报的是 body 的错。
   */
  const lockBlocked = (petId: string, params: URLSearchParams): RouteResult | null => {
    const g = lock.gate(petId, String(params.get('lock') ?? ''));
    if (g.ok) return null;
    return {
      kind: 'json',
      status: 200,
      obj:
        g.reason === 'lock-lost'
          ? { ok: false, reason: g.reason, cause: g.cause, message: g.message }
          : { ok: false, reason: g.reason, message: g.message },
    };
  };
  // 业务核心（P2）：说话/槽位/快照的**唯一实现**。路由、桌面管道、独立模式、partner 直调
  // 全部走这一份，路由里只留「解析请求 + 决定状态码」。
  // 门禁（显示端过滤 / 占用锁）由 host 注入：core 不关心锁怎么实现。
  const toSayOutcome = (r: RouteResult): SayOutcome => {
    const obj = (r as { obj?: Record<string, unknown> }).obj ?? {};
    return { ok: false, reason: String(obj.reason ?? 'failed'), message: String(obj.message ?? '') };
  };
  const trace = createTraceStore();
  /** 把网关拿到的真实 usage 记一笔；会话后端没有 usage 就什么都不写。 */
  /** system 提示词只记长度，不记正文（trace 不落用户内容）。 */
  const notePrompt = (path: string, text: string): void => {
    trace.record({ kind: 'prompt', path, chars: text.length });
  };
  const noteUsage = (path: string, result: ChatGenerateResult | null): void => {
    if (result === null || !result.ok || result.usage === undefined) return;
    trace.record({
      kind: 'model.usage',
      path,
      inputTokens: result.usage.input,
      outputTokens: result.usage.output,
      totalTokens: result.usage.total,
    });
  };
  const core = createPetCoreRuntime({
    state,
    readConfig: () => readAllConfig(configPaths),
    memeDirsFor,
    gate: ({ cfg, petId, surface, params, skipLock }) => {
      // 顺序与改造前一致：显示端对齐 → 占用门禁（都早于任何副作用）
      // surface 来自 core 调用方（进程内服务传 'any'；HTTP 路由自己不传，靠 params）
      const noSurface = surfaceBlocked(cfg, petId, params, surface as Surface | undefined);
      if (noSurface) return toSayOutcome(noSurface);
      // 歌词这类旁挂叶子不受占用锁限制（见 core 里 lyric 的说明）
      if (skipLock) return null;
      const blocked = lockBlocked(petId, params);
      return blocked ? toSayOutcome(blocked) : null;
    },
    trace,
  });
  // 可选功能宿主：显式注册，启动时统一拉起，卸载时统一清理。
  const features = createFeatureHost({
    trace,
    say: (petId, text, path) => {
      core.writeSay(petId, { text }, path);
    },
    // 设置和主配置分开存：功能是旁挂叶子，卸掉功能只删这一份文件。
    settings: createFeatureSettingsStore(join(userRoot, 'features', 'settings.json')),
  });
  for (const feature of builtinFeatures) features.register(feature);
  features.startAll();
  // 【本鱼改造 · 会话后端】把 DSH 的「当前对话模型」包成网关的 session 后端。
  //
  // 为什么非有它不可：网关（core/model-gateway）只认 `session | remote | local` 三种后端，
  // 而 session 这一支必须由宿主提供 —— 它要用 ctx.llm + agentDefaultModel，core 里不许碰 DSH。
  // 独立模式（src/standalone）没有 llm 服务，这里自然是 null，设置页会显示「还没接上 DSH 会话」，
  // 而不是假装能用。
  //
  // 消息形状：dsh-llm 要它自己的消息对象，这里把网关的 ChatRequest 拍平成**一段文本**
  // （旁听吐槽/碎碎念都是一问一答，没有多轮结构化需求；真需要多轮时再换成正式的消息构造器）。
  const sessionChat: SessionChat | null = (() => {
    const llm = (ctx as { llm?: { stream?: unknown } }).llm;
    if (!llm || typeof llm.stream !== 'function') return null;
    const stream = (llm as { stream(options: unknown): AsyncIterable<unknown> }).stream.bind(llm);
    return {
      async chat(request) {
        const selection = ctx.agentDefaultModel.currentSelection();
        if (!selection?.provider || !selection?.model) throw new Error('当前对话未配置模型');
        const text = request.messages.map((m) => `${m.role}: ${m.text}`).join('\n');
        const iterable = stream({
          provider: selection.provider,
          model: selection.model,
          sessionId: PET_CALL_IDENTITY,
          messages: [{ role: 'user', content: [{ type: 'text', text }] }],
          ...(request.signal ? { signal: request.signal } : {}),
        });
        let out = '';
        for await (const chunk of iterable) {
          const piece = (chunk as { delta?: { text?: string }; text?: string }).delta?.text ??
            (chunk as { text?: string }).text ?? '';
          if (typeof piece === 'string') out += piece;
        }
        const trimmed = out.trim();
        if (!trimmed) throw new Error('模型回了空话');
        return trimmed;
      },
    };
  })();
  /** 某条目配置对应的网关：session 有就接上，这样「走会话」才是真的能走。 */
  const gatewayWithSession = (conf: Record<string, unknown>) => {
    // 【汐儿 · 11-20】留空跟随 AI 设置：这里的 chat 也可能是「空地址 + 空模型名」，
    // 不补的话这条支线会先撞「还没填服务地址」，而主聊天却好好的。
    const modelConfig = fillCloudBackend(parseModelConfig(conf.model));
    return createModelGateway({ readConfig: () => modelConfig, session: sessionChat , extraHeaders: backendHeaders });
  };
  // 【本鱼改造 · 旁听吐槽】哥哥 10-30 定的六个模块里留下的那个（chatter）：
  // 会话一轮结束时插一句，规则档免费、模型档 50%。数据与调度在 ./chatter，这里只做"接线"。
  // 独立模式下没有 agents 服务 → mountChatter 什么都不挂，不影响启动。
  const chatter = createChatter({
    config: () => {
      const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
      const raw = (conf.chatter ?? {}) as Record<string, unknown>;
      return {
        ...(typeof raw.enabled === 'boolean' ? { enabled: raw.enabled } : {}),
        ...(typeof raw.modelRatio === 'number' ? { modelRatio: raw.modelRatio } : {}),
        ...(typeof raw.cooldownSec === 'number' ? { cooldownSec: raw.cooldownSec } : {}),
        ...(typeof raw.maxChars === 'number' ? { maxChars: raw.maxChars } : {}),
      };
    },
    say: async (text) => {
      // 哥哥 11-09 晚：碎碎念是三条里最低的——有人在说话时它连气泡都不冒
      // （冒了会盖掉正在念的那句），直接丢掉，说完早就过期了。
      if (speakBusy()) {
        debugTrace('[speak] 碎碎念撞上说话，丢掉');
        return;
      }
      const outcome = core.say({ petId: 'main', text, duration: 8000 });
      if (!outcome.ok) throw new Error(outcome.message || outcome.reason);
    },
    generate: async ({ userText, replyText, maxChars }) => {
      const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
      const prompt =
        '你是用户桌面上的「蓝色大肥鱼」，正旁听用户和本鱼聊天。\n' +
        `用户说：${String(userText ?? '').slice(0, 260)}\n` +
        `本鱼答：${String(replyText ?? '').slice(0, 260)}\n\n` +
        `用一句话吐槽或接个话茬，${maxChars}字以内，软萌元气，可带「咕噜」「泡泡」。` +
        '只输出那一句话，不要解释，不要加引号，不要提自己是AI。';
      let out = '';
      for await (const frame of gatewayWithSession(conf).chat({ messages: [{ role: 'user', text: prompt }] })) {
        if (frame.type === 'text' && typeof frame.text === 'string') out += frame.text;
        if (frame.type === 'error') return null;
      }
      return out.trim() || null;
    },
  });
  /** 每个会话挂一次：抓「哥哥说的」→ 一轮结束抓「本鱼答的」→ 交给 chatter 决定说不说。 */
  const mountChatterFor = (agent: unknown): void => {
    const target = agent as {
      id?: string;
      session?: { id?: string; snapshotEvents?(): unknown[] };
      ctx?: { on?(event: string, handler: (payload: unknown) => void): void };
    };
    const sid = String(target?.session?.id ?? target?.id ?? '');
    if (!sid || chatterMounted.has(sid)) return;
    if (!target?.ctx?.on || !target.session) return;
    chatterMounted.add(sid);
    let lastUser = '';
    try {
      target.ctx.on('agent/inbox/inserted', (payload) => {
        const message = (payload as { message?: unknown })?.message ?? payload;
        const text = messageTextOf(message);
        // 跳过系统注入的（以【开头），它们不是哥哥说的话
        if (text.length > 1 && !text.startsWith('【')) lastUser = text;
      });
    } catch {
      // 事件名随 DSH 版本变，挂不上就算了：旁听是锦上添花，不该影响桌宠本体
    }
    try {
      target.ctx.on('agent/turn-stopping', () => {
        let reply = '';
        try {
          const events = target.session?.snapshotEvents?.() ?? [];
          for (let i = events.length - 1; i >= 0; i -= 1) {
            const event = events[i] as { type?: string; data?: { message?: unknown } } | undefined;
            if (event?.type === 'assistant/message') {
              reply = messageTextOf(event.data?.message);
              break;
            }
          }
        } catch {
          reply = '';
        }
        if (lastUser || reply) void chatter.onTurn(lastUser, reply);
        lastUser = '';
      });
    } catch {
      // 同上
    }
  };
  const chatterMounted = new Set<string>();
  const mountChatter = (): void => {
    try {
      const agents = (ctx as { agents?: { list?(): unknown[] } }).agents;
      for (const agent of agents?.list?.() ?? []) mountChatterFor(agent);
      for (const eventName of ['agent/created', 'agent/added', 'session/added']) {
        try {
          ctx.on(eventName, (payload: unknown) => {
            const agent = (payload as { agent?: unknown })?.agent ?? payload;
            mountChatterFor(agent);
          });
        } catch {
          // 同上的容忍
        }
      }
    } catch {
      // 没有 agents 服务（独立模式）→ 旁听不工作，其余照常
    }
  };
  mountChatter();
  // 【本鱼改造 · 对外服务】按宠物 id 现造一份服务：网关绑定该宠物所属条目的 model 段，
  // 与 /services/* 路由是同一条实现线（一份语义、两条入口）。
  // 【本鱼 · 10-30】看图/声音选「云端」时，地址与密钥沿用 AI 设置里那一份。
  //
  // 为什么不在设置页再填一遍：同一个 key 填三处，改一处忘两处是必然的；而两处密钥不一致
  // 排查起来极难受（一个能用一个 401，还看不出谁对）。所以这里做运行期补全，配置里
  // 只留"云端"和"模型名"（识图/TTS 的模型名通常和对话模型不同，必须能单独填）。
  // 只补空位：用户自己在配置文件里显式写了 baseUrl/apiKey 的，以他写的为准。
  /** 独立模式里那套「接口地址 + 自定义头」（插件模式下没有） */
  const standaloneConn = ():
    | { baseUrl: string; model?: string; apiKey: string; extraHeaders?: Record<string, string> }
    | undefined =>
    (
      ctx.standaloneAi as
        | {
            connection?: () => {
              baseUrl: string;
              model?: string;
              apiKey: string;
              extraHeaders?: Record<string, string>;
            };
          }
        | undefined
    )?.connection?.();
  /** 只有 baseUrl 与独立模式配的接口**完全一致**时才带自定义头：
   *  Go 的 x-opencode-session 发给 DeepSeek 就是多余甚至有害的东西。 */
  const backendHeaders = (baseUrl: string): Record<string, string> | undefined => {
    const conn = standaloneConn();
    if (!conn?.baseUrl) return undefined;
    const norm = (value: string): string => value.trim().replace(/\/+$/, '').toLowerCase();
    if (norm(baseUrl) !== norm(conn.baseUrl)) return undefined;
    return conn.extraHeaders;
  };
  // 【汐儿 · 11-20 m34651】补全交给 core 的唯一实现（fillRemoteBackends）：
  // 早先这里只补 vision/tts，chat 原样返回 —— 于是 model.chat 里那份历史快照
  // （DeepSeek 官方地址 + 哥哥自己的 key）永远赢过「AI 设置」，改设置像没生效。
  // 顺带补 model：识图/嗓子留空模型名时也要落到 AI 设置的模型上，否则报「还没填模型名」。
  const fillCloudBackend = (config: ReturnType<typeof parseModelConfig>): ReturnType<typeof parseModelConfig> =>
    fillRemoteBackends(config, standaloneConn());
  servicesProvider = (petId: string): PetServices => {
    const found = findPetInstance(readAllConfig(configPaths), petId);
    const conf = (found?.conf ?? {}) as Record<string, unknown>;
    const modelConfig = fillCloudBackend(parseModelConfig(conf.model));
    return createPetServices({
      core,
      gateway: createModelGateway({ readConfig: () => modelConfig, session: sessionChat , extraHeaders: backendHeaders }),
      ttsKind: () => (modelConfig.tts.backend.kind === 'local' ? 'local' : 'remote'),
    });
  };
  // ===================== 陪伴模式（默认关，从菜单/设置页开） =====================
  // 【本鱼改造 · 10-30】旧版在 extras 里靠 HTTP 回环 + 外部脚本（识图.py / 说话.py）；
  // 新版：截屏 → companion.ts 编排 → 气泡/识图/出声全走 services（一份语义两条入口）。
  // 截两次屏是**故意的**：小图算指纹（2304 字节，快且省内存），整图给识图看（能看清字）。
  // 一双眼睛：1fps 小图采样 + 按需整图。看护和陪伴都从它取画面，
  // 不再各起一条 12fps 流 / 每次两张 ffmpeg（2026-11-29 S3）。
  const senseSensor = createSenseSensor({
    driver: createFfmpegSenseDriver({ ffmpegPath: resolvedFfmpeg() }),
    dir: layout.lookShots,
    log: (line) => console.log(line),
  });
  const screenCapture = createScreenCapture({
    ffmpegPath: resolvedFfmpeg(),
    dir: layout.lookShots,
    sensor: senseSensor,
  });
  // 【12-03】ddagrab 在桌面刚起来时第一次最容易卡 4 秒；启动后先空抓一张 320 宽的小图预热，
  // 不落盘、不等待。预热若卡住，withGdiFallback 会把它标凉，第一按直接走 gdigrab。
  void capturePng({ ffmpegPath: resolvedFfmpeg(), width: 320 })
    .then(() => console.log('[capture] 首屏预热完成'))
    .catch((error: unknown) =>
      console.log(`[capture] 首屏预热跳过：${error instanceof Error ? error.message : String(error)}`),
    );
  /**
   * 陪伴的开关状态机（第 44 步搬去 ./companion/run）：开哪一档、换档重开、停下清档。
   *
   * 句柄怎么造仍是宿主的事（截屏、识图、说人话都在这边接），所以走 `create` 注入——
   * 那一层才能用假句柄测「换档 / 重复开 / 没模型 / 造失败」，不用起半个身体。
   * 菜单选的档位会被写回配置（哥哥 11-02 要「切换时间生效」），这段也住进了模块。
   */
  const companionRunner = createCompanionRunner({
    petConf: () =>
      findPetInstance(readAllConfig(configPaths), 'main')?.conf as Record<string, unknown> | undefined,
    rememberInterval: (ms) => {
      updateUserConfig((raw) => {
        const section =
          raw.companion !== null && typeof raw.companion === 'object'
            ? (raw.companion as Record<string, unknown>)
            : {};
        raw.companion = { ...section, intervalMs: ms };
      });
    },
    chatReady: () => chatModelReady(),
    voiceReady: () => servicesProvider('main').voice.available().ready,
    create: (context) => buildCompanion(context),
  });
  /**
   * 聊天模型就绪吗（陪伴/看一眼/对话都靠它把画面和想法说成人话）。
   *
   * 独立版：`llm.stream` 由 `standalone/context.ts` 提供、`currentSelection().model` 是配好的模型名；
   * DSH 版：走宿主注入的 llm。**两者任一缺失就当没接模型**——哥哥 10-30 说得很明确：
   * 没模型就别给开，否则冒出来的只会是无意义的复读。
   */
  /**
   * 「有没有可用的聊天模型」——两种模式问法不同，别只认 DSH 的那一套：
   *   · 独立版：模型配置在 AI 设置里（`standaloneAi.isReady()`），DSH 的 agentDefaultModel 恒为空串；
   *   · 插件版：走 DSH 会话（`llm.stream` + 当前选择的模型）。
   * 之前只看后者，独立版就永远"未接入聊天模型"，陪伴/看一眼根本开不起来（哥哥 10-31 报的没声音=开不了）。
   */
  const chatModelReady = (): boolean => {
    if (ctx.standaloneAi?.isReady?.() === true) return true;
    return (
      typeof (ctx as { llm?: { stream?: unknown } }).llm?.stream === 'function' &&
      Boolean(ctx.agentDefaultModel?.currentSelection?.().model)
    );
  };
  /**
   * 陪伴这一拍的接线（第 46 步搬去 ./companion/wire）：取景、让模型说话、嘴的时序都在那边。
   * 宿主只交能力——截屏、眼睛、话语气氛、气泡与喇叭；顺序由模块决定，那里有断言。
   */
  /** 陪伴这一路的【在看】租约：和手动一眼看共用一盏灯，各拿各的 token。 */
  let companionWatchToken: object | null = null;
  const buildCompanion = createCompanionFactory({
    capture: () => screenCapture.capture(),
    lastShotPath: () => screenCapture.lastShotPath(),
    // 陪伴开着才需要采样流；停止（包括连续没变自动停）时释放 owner
    onStart: () => senseSensor.acquire('companion'),
    onStop: () => senseSensor.release('companion'),
    live: () => liveContext(),
    eyes: {
      // 【11-26 任务 5 合并】开关是「全开或全不开」：手动看一眼、定时一眼看共用同一个判断。
      merged: async () => lookVisionWithChat() && (await lookModelSeesImages()),
      ready: () => {
        const eyes = servicesProvider('main').eyes.available();
        return eyes.ready
          ? { ready: true }
          : { ready: false, reason: String(eyes.reason?.message ?? eyes.reason?.code ?? '') };
      },
      look: async (shot, windowTitle) =>
        servicesProvider('main').eyes.look({ image: shot, prompt: lookPrompt(windowTitle) }),
    },
    handoff: (description, shotPath) => bridgeHandoff('look', description, shotPath),
    speakAbout: async (description, liveNow, shotPath) => {
      await speakAboutScreen(description, liveNow, 'watch', shotPath);
    },
    system: async (liveNow) => {
      const now = findPetInstance(readAllConfig(configPaths), 'main');
      if (!now) return null;
      // 哥哥 11-09：看一眼也走同一个 30 分钟上下文 +「刚看到」，别和对话隔离开。
      const system = composeCompanionSystem({
        persona: petSystemPrompt(now),
        memory: await memoryBlockFor('陪伴'),
        sight: await recentSightBlock(),
        reason: reasonBlock({ kind: 'watch', idleMs: lastIdleMs }),
        context: contextBlock(liveNow.line),
      });
      notePrompt('companion', system);
      return system;
    },
    history: () => recentMessages(),
    pool: () => {
      const now = findPetInstance(readAllConfig(configPaths), 'main');
      if (!now) return [];
      return now.conf.chatImageEnabled === true
        ? limitPool(memePoolFor(now.entry, now.conf), Number(now.conf.chatImageLimit))
        : [];
    },
    images: async (shotPath) => {
      const images: ChatImagePart[] = [];
      if (ctx.standaloneAi?.isReady?.() === true) {
        const img = screenImageDataBlock(shotPath);
        if (img.ok) images.push(img.block);
      } else {
        const img = await screenImageBlock(ctx, shotPath);
        if (img.ok) images.push(img.block);
      }
      return images;
    },
    think: async (input) =>
      thinkOnScreen(async (signal) => {
        const now = findPetInstance(readAllConfig(configPaths), 'main');
        if (!now)
          return {
            ok: false as const,
            reason: 'provider-missing' as const,
            message: '找不到 main 这只会话配置',
          };
        const result = usesOwnModel(now.conf)
          ? await generateChatViaGateway(
              gatewayFor(now.conf),
              input.system,
              input.history as ChatMemoryMessage[],
              input.ask,
              input.pool as MemeEntry[],
              undefined,
              signal,
              undefined,
              input.shot,
            )
          : await generateChat(
              ctx,
              input.system,
              input.history as ChatMemoryMessage[],
              input.ask,
              input.pool as MemeEntry[],
              configuredModel(now.conf, 'chatModel'),
              input.images as ChatImagePart[],
            );
        noteUsage('companion', result);
        return result;
      }),
    remember: (text) => {
      void memoryStore.remember({ role: 'pet', text: text.trim(), source: 'chat' }).catch(() => {});
    },
    // 【本鱼 · 11-02】陪伴看到的画面也要塞回会话：哥哥说「陪伴好像没有塞入会话」。
    bridgeImage: (description) => {
      void (async () => {
        try {
          const bridge = await refreshDshBridge();
          if (bridge.enabled && dshBridgeUrl !== '') {
            await sayToDsh(dshBridgeUrl, imageHandoffText(description));
          }
        } catch (error) {
          debugTrace('[look] 描述塞回会话失败：' + (error instanceof Error ? error.message : String(error)));
        }
      })();
    },
    // 【汐儿 · 11-27】定时一眼看也要亮【在看】：以前只有手动那一条路点灯，定时看一眼整轮静悄悄。
    hint: () => {
      companionWatchToken = watchOn();
    },
    // 这一拍收尾：撤「正在看」的状态，也撤【在看】那盏灯（两处一起收，界面才不会残留）
    dropStatus: () => {
      dropHint('status');
      const token = companionWatchToken;
      companionWatchToken = null;
      if (token !== null) watchOff(token);
    },
    late: () => companionLate,
    bubbleSay: (input) => servicesProvider('main').bubble.say(input),
    speak: async (text) => (await servicesProvider('main').voice.speak({ text })).audio,
    play: async (clip) => {
      await centerPlayClip(clip);
    },
    pickMeme: () => {
      const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
      return pickMeme(memePoolFor('main', conf))?.name;
    },
    emit: (text, image) =>
      registry.emitSense(visionEvent({ text, ...(image === undefined ? {} : { imageName: image }) })),
    trace: (line) => debugTrace(line),
    // 【汐儿 · 11-27】陪伴自己停下来的原因以前只进 stdout（独立启动是后台进程，等于丢掉）。
    // 4.15 那两条自停（「连续 N 次没变」「识图连失 3 次」）查起来全靠猜，所以并进 watch.log。
    log: (line) => noteLog('watch.log', 'watch', '陪伴：' + line),
  });

  // 调用点一个字没改：开关状态机搬去 ./companion/run 了，这里只留三个别名
  const startCompanion = companionRunner.start;
  const stopCompanion = companionRunner.stop;
  const configuredCompanionMs = companionRunner.configuredMs;
  // ===================== 看护模式（本鱼 · 11-09） =====================
  // 和陪伴的分工：陪伴答「现在是什么」（每 N 分钟一整张图），
  // 看护答「这段时间**从什么变成了什么**」——12fps 常驻看一条流，
  // 只在画面真换了 / 一直在动攒够了 / 太久没看过 时拼 4 帧成一张问一句。
  // 选帧引擎在 ./watch-mode，这里只管「拼图 → 识图 → 冒泡」。
  //
  // **故意不往 DSH 会话里贴图**：一张 798×462 拼图约 173KB base64，
  // 攒到 DSH 的 20MiB 上限就会把历史里的老图永久换成路径占位，
  // 前缀缓存从那一张往后全废（社区实测每省略一张后面十几万 token 重算）。
  // 【汐儿 · 11-19 m30590】以前这里写死过一份**没有 ddagrab** 的 ffmpeg，
  // 陪伴抓屏连着三次 `No such filter: 'ddagrab'` 后自动停（用户：打开陪伴过一会儿它自己关了）。
  // 现在交给 `capture.ts` 的 `resolvedFfmpeg()`：按候选顺序挑第一份真带 ddagrab 的。
  const watchFfmpeg = (): string | undefined => resolvedFfmpeg();
  // —— v2（本鱼 · 11-09 晚）：**出图 ≠ 说话** ——
  // 哥哥的原话：「画面并不是一变化一看完图他就开始发言，而是需要等一个契机」。
  // 所以拆成两步：
  //   ① 每张图只记一行笔记（「变了什么 + 有多重要」），攒够 20 分钟；
  //   ② 够格开口时才把笔记 + 上次说过什么一起给模型，让它自己判断「现在值不值得说一句」，
  //      不值得就回 `-` 闭嘴。代码只管两条硬边界：不到 10 秒不许说、超过 3 分钟必须兜底说一句。
  // 笔记同时写进当天记忆（source='watch'），跨重启还能接上「上午在写代码、下午在剪视频」。
  const WATCH_NOTES_MS = WATCH_NOTES_MS_SHARED;
  const WATCH_MIN_GAP_MS = WATCH_MIN_GAP_MS_SHARED;
  const WATCH_FALLBACK_MS = WATCH_FALLBACK_MS_SHARED;
  /**
   * 看护的开口闸门（第 45 步搬去 ./watch/gate）：两次开口的间隔、三分钟兜底、交给 DSH 时闭嘴。
   * 上次说了什么、什么时候说的都在里面，宿主只留「这一段已经说过没有」。
   */
  const watchGate = createWatchGate({
    gapMs: () => watchTalkGapMs(),
    fallbackMs: () => watchFallbackMs(),
    handoff: (note) => bridgeHandoff('watch', note),
    say: (text) => {
      // 走同一个喇叭：陪伴的优先级最高，上一句没说完就排队等
      void centerSay({ priority: 'high', text, voice: watchSpeakEnabled(), source: 'look', fallbackMs: 12_000 });
    },
    trace: (line) => debugTrace(line),
  });

  const hhmm = (at: number): string => {
    const d = new Date(at);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  /**
   * 陪伴要不要出声。
   * 【汐儿 · 11-25 筛查】11-20 哥哥 m34789 把「陪伴出声」和「说」层统一成同一个开关
   * （voice.speak；菜单 watch-voice-toggle 也只写这一处），但这里漏改，还在读
   * conf.watch.speak —— 那个键默认 false、全仓已无人写它。结果菜单显示「✓ 会出声」，
   * 陪伴实际永远只冒气泡。这里改成和 voiceSpeakOn() 同一份判断（写法内联，避免提前调用）。
   */
  const watchSpeakEnabled = (): boolean => {
    const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
    const section = conf.voice;
    const raw = section !== null && typeof section === 'object' ? (section as Record<string, unknown>).speak : undefined;
    return raw !== false;
  };
  /** 陪伴那一整段配置（现读，改完不用重启） */
  const watchSection = (): Record<string, unknown> => {
    const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
    const section = conf.watch;
    return section !== null && typeof section === 'object' && !Array.isArray(section)
      ? (section as Record<string, unknown>)
      : {};
  };
  /** 调参（设置页写 watch.tuning；缺项/非法由 normalizeTuning 夹回默认） */
  const watchTuning = (): WatchTuning => normalizeTuning(watchSection().tuning as Partial<WatchTuning> | null);
  /**
   * 陪伴模式：自动检测 / 游戏 / 视频（哥哥 11-11 m19041「这样不容易错」）。
   * 现读配置 —— 菜单里点一下就换，不用重启。
   */
  const watchMode = (): WatchMode => normalizeWatchMode(watchSection().mode);
  /** 手动模式认死哪个窗口（hwnd，0 = 没选）。 */
  const manualHwnd = (): number => {
    const value = watchSection().windowHwnd;
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
  };
  /** B站登录信息（看视频抓字幕用）；没填就是空串。 */
  const subtitleSessData = (): string => {
    const section = (readAllConfig(configPaths)[0] as Record<string, unknown> | undefined)?.subtitle;
    if (section === null || typeof section !== 'object') return '';
    const value = (section as Record<string, unknown>).sessData;
    return typeof value === 'string' ? value : '';
  };
  /**
   * 提示词模板：空串 = 用内置默认。
   * 【汐儿 · 11-16 m21304】只剩一套：哥哥说「只需要一套，不用再去切换提示词增加消耗」。
   */
  /**
   * 【11-20 体检】配置里存着的模板，等于出厂默认（含历史版本）的一律当「没设过」。
   * 不然代码改提示词只是自娱自乐：老配置里那份副本会一直盖在上面（实测陪伴到 0.6
   * 还在用 0.5.0 的模板，看不到 {{window}} / {{context}}）。
   */
  const watchTemplates = (): { prompt: string; detail: string } => {
    const section = watchSection();
    return {
      prompt: freshTemplate(section.prompt, WATCH_STOCK),
      detail: freshTemplate(section.detailPrompt, DETAIL_STOCK),
    };
  };
  /** 两次开口至少隔多久（秒 → 毫秒），默认 45 秒 */
  const watchTalkGapMs = (): number => {
    const value = watchSection().talkGapSec;
    const sec = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 45;
    return Math.max(2, sec) * 1000;
  };
  /** 超过这么久没开口就必须说一句（毫秒），默认 3 分钟 */
  const watchFallbackMs = (): number => {
    const value = watchSection().fallbackSec;
    const sec = typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 180;
    return Math.max(10, sec) * 1000;
  };
  /** 剥掉旧的日记前缀，只留一句重点 */
  const digestHighlight = (text: string): void => {
    const line = text.replace(/\s+/g, ' ').trim();
    if (line === '') return;
    void memoryStore.digest(line).catch(() => {});
  };
  /**
   * 【汐儿 · 11-10 m17986 第一刀】识图和说话合成**一次**模型调用。
   *
   * 旧链路是两次往返：先看图问「他身上发生了什么」，再问一次「现在该说什么」——
   * 实测识图 3.4~4.8 秒、第二次 1~3 秒，从屏幕有事到听见声音要 6~10 秒。
   * 现在一次拿回「关键点 / 重要性 / 要说的话 / 现况」，第二次往返直接没了。
   *
   * 顺手把场景档案（第 5 刀）也接上：一份 ≤200 字的滚动现况，下次识图时带进 prompt，
   * 她才有「接着上一眼往下看」的连续性，而不是每张图都从零认。
   */
  /** 上一次量到的键鼠空闲时长（毫秒）；-1 = 还没量过 */
  let lastIdleMs = -1;
  /**
   * 「他这会儿」的公共时间线（哥哥 m31134：窗口名/网址/空闲不只给陪伴）。
   * 聊天、一眼看、回看、说一句都往这一份里记；谁的模型调用前谁拿一次。
   */
  let liveTimeline: TimelineEntry[] = [];
  /**
   * 现读一次前台 → 一行上下文（读不到就空串）。
   * 读一次 PowerShell 要 0.45 秒（冷启 0.8 秒），聊天本来就只等一两秒，不能每次都白等 ——
   * 5 秒内复用同一份（时间线/空闲都是慢变量，5 秒的偏差看不出来）。
   */
  let liveCacheAt = 0;
  let liveCacheLine = '';
  let liveCacheTitle = '';
  const liveContext = async (): Promise<{ line: string; title: string }> => {
    const now = Date.now();
    if (liveCacheAt !== 0 && now - liveCacheAt < 5_000) {
      return { line: liveCacheLine, title: liveCacheTitle };
    }
    const got = await readLiveContext({
      readForeground,
      tidy: pageName,
      timeline: () => liveTimeline,
      remember: (label, at) => {
        liveTimeline = pushTimeline(liveTimeline, { at, label });
      },
    });
    if (got.idleMs >= 0) lastIdleMs = got.idleMs;
    if (got.line !== '') {
      liveCacheAt = now;
      liveCacheLine = got.line;
      liveCacheTitle = got.title;
    }
    return { line: got.line, title: got.title };
  };
  /**
   * 查资料的账本（本鱼 · 11-10 m18596）。
   * 按名字缓存 6 小时、每天最多查 12 个不同的名字——同一款游戏只烧一次配额，
   * 突变那几张只吃缓存，不会因为「刚切窗口」额外多一次网络请求。
   */
  // 【汐儿 · 11-16 m21257】取景改成三档（全屏 / 自动 / 窗口）：仍然整屏抓、内存里裁。
  // 上次（11-10）拿窗口矩形直接喂 gdigrab 是错的——逻辑像素 vs 物理像素差 1.5 倍，
  // 只会截到屏幕左上角，而且坏得看不出来。现在只让 gdigrab 抓整屏，裁剪在内存里做。
  let lastFg: ForegroundInfo | null = null;
  let cropCache: { rect: { x: number; y: number; w: number; h: number }; screenW: number; screenH: number } | null = null;
  let lastTargetLabel = '（整屏）';
  let lastTargetWin: WindowInfo | null = null;
  /** 现读一次前台/目标窗口，算出这一眼该裁哪块（全屏模式直接 null）。 */
  const refreshTarget = async (): Promise<void> => {
    const mode = watchMode();
    if (mode === 'full') {
      cropCache = null;
      lastTargetLabel = '（整屏）';
      lastTargetWin = null;
      return;
    }
    if (mode === 'window') {
      const wanted = manualHwnd();
      if (wanted <= 0) {
        cropCache = null;
        lastTargetLabel = '（整屏）';
        return;
      }
      const list = await listWindows(4_000);
      const hit = list.find((entry) => entry.hwnd === wanted);
      const win = hit === undefined ? null : (pickWindow([hit], wanted) ?? null);
      if (win === null) {
        cropCache = null;
        lastTargetLabel = '（那个窗口找不着了，先看整屏）';
        lastTargetWin = null;
        return;
      }
      lastTargetWin = win;
      lastTargetLabel = targetLine(win, 'window', '');
      cropCache = { rect: win.rect, screenW: lastFg?.screen.w ?? 0, screenH: lastFg?.screen.h ?? 0 };
      if (cropCache.screenW <= 0) cropCache = null;
      return;
    }
    const info = await readForeground(1_200);
    lastFg = info;
    const win = pickWindow([{ hwnd: info.hwnd, title: info.title, exe: info.exe, rect: info.rect }]) ?? null;
    if (win === null) {
      cropCache = null;
      lastTargetLabel = '（整屏）';
      lastTargetWin = null;
      return;
    }
    lastTargetWin = win;
    lastTargetLabel = targetLine(win, 'auto', info.url);
    cropCache = info.screen.w > 0 ? { rect: win.rect, screenW: info.screen.w, screenH: info.screen.h } : null;
  };
  // 【汐儿 · 11-11 m19834】视频字幕：登录信息填在宠物配置的 subtitle.sessData，
  // 同一个 BV 号两分钟内只抓一次；没填 cookie 就直接跳过，不报错。
  // 【汐儿 · 12-03】B站字幕暂未完工：实现和数据都保留，只把入口关死，不单独抓 B站。
  const BILI_SUBTITLE_DISABLED = true;
  const subtitleBook = createSubtitleBook({
    cookie: () => (BILI_SUBTITLE_DISABLED ? '' : subtitleSessData()),
  });
  /**
   * 聊天/语音里的「上网查」（本鱼 · 11-11 m20130 + m20199）。
   * 哥哥定：上网找、不做本地文件搜索、**她自己判断**（所以他后来说「直接把工具给模型」）、
   * 开关放状态子菜单、默认开、不设次数上限。
   * 这里只管两头：**耗时有封顶**（搜索 2 秒到点放弃）、**搜不到就明说没查到**；
   * 搜索预算与缓存在 chat-search 里，同一个查询 10 分钟内只搜一次。
   */
  const logChatSearch = (line: string): void => {
    try {
      const dir = join(userRoot, 'logs');
      mkdirSync(dir, { recursive: true });
      noteLog('mind.log', 'search', line);
    } catch {
      /* 日志写不进去不能影响回话 */
    }
  };
  /** 联网查资料的总开关：只有显式写 `search.enabled = false` 才算关（默认开） */
  /** 耳朵常驻（配置 ear.resident；没设 = 关。菜单与设置页改的是同一个字段） */
  const earResident = (): boolean => {
    const found = findPetInstance(readAllConfig(configPaths), 'main');
    const section = (found?.conf.ear ?? null) as Record<string, unknown> | null;
    return section?.resident === true;
  };
  const searchEnabled = (): boolean => {
    const found = findPetInstance(readAllConfig(configPaths), 'main');
    const section = (found?.conf.search ?? null) as Record<string, unknown> | null;
    return section?.enabled !== false;
  };
  /**
   * 搜索来源（【汐儿 · 11-22 m35769】哥哥：「现在的联网查效果太差了……不过免费接口也要保留」）。
   * `free` = 抓搜索引擎结果页；`deepseek` = DeepSeek 搜索 API（每条带 600~800 字长摘要）。
   * 选了 deepseek 但没填 key 时按 free 跑——不然她这轮会白等一个 2 秒的失败。
   */
  const searchSource = (): SearchProvider => {
    const found = findPetInstance(readAllConfig(configPaths), 'main');
    const section = (found?.conf.search ?? null) as Record<string, unknown> | null;
    const apiKey = typeof section?.apiKey === 'string' ? section.apiKey.trim() : '';
    const wanted = section?.provider === 'deepseek' ? 'deepseek' : 'free';
    const baseUrl =
      typeof section?.baseUrl === 'string' && section.baseUrl.trim() !== ''
        ? section.baseUrl.trim()
        : 'https://api.deepseek.com';
    const model = typeof section?.model === 'string' ? section.model.trim() : '';
    return { kind: apiKey === '' ? 'free' : wanted, baseUrl, apiKey, model };
  };
  const searchRunner = createSearchRunner({ provider: searchSource });
  const watchSceneDir = layout.watchNotes;
  const watchScenePath = join(watchSceneDir, 'scene.json');
  // 【汐儿 · 11-11 m20008】视频模式改成「单张图 + 整片剧情梗概」：
  // 字幕落 `陪伴\字幕`，压好的梗概落 `陪伴\剧情`（哥哥要求分好类、定时删）。
  const storySubtitleDir = layout.watchSubtitles;
  const storyTextDir = layout.watchStory;
  /** 视频、网页模式只要单张（宫格太慢）；游戏维持单帧 + 六宫格 */
  const storyCache = createStoryCache({
    subtitleDir: storySubtitleDir,
    storyDir: storyTextDir,
    fetchLines: (url) => subtitleBook.allFor(url),
    ask: async (prompt, system) => {
      const found = findPetInstance(readAllConfig(configPaths), 'main');
      if (found === undefined) return '';
      try {
        const gateway = createModelGateway({
          readConfig: () => fillCloudBackend(parseModelConfig(found.conf.model)),
          session: null,
          extraHeaders: backendHeaders,
        });
        const result = await generateChatViaGateway(gateway, system, [], prompt, [], 60_000);
        return result.ok ? result.text : '';
      } catch {
        return '';
      }
    },
    keepDays: 30,
    log: (message) => console.log('[剧情] ' + message),
  });
  /**
   * 看护的备忘录（第 48 步搬去 ./watch/memo）：场景档案、最近几条识图笔记、窗口时间线。
   * 以前这三份散在上面，谁都能改；现在读盘 / 夹取 / 节流 / 过期 / 重置都在模块里。
   */
  const watchMemo = createWatchMemo({
    scenePath: watchScenePath,
    sceneDir: watchSceneDir,
    noteTtlMs: WATCH_NOTES_MS,
    readText: (path) => readFile(path, 'utf8'),
    writeText: async (path, text) => {
      await writeFile(path, text, 'utf8');
    },
    mkdirp: async (path) => {
      await mkdir(path, { recursive: true });
    },
  });
  // 【11-26 第 48 步】`loadWatchScene` 在旧代码里写了却从没被调用（scene.json 只写不读），接上
  void watchMemo.load();

  /** 哥哥 11-09 晚 m16399：「我得看看笔记和上下文的记录，还有识图到底看了些什么」。
   *  所以每次陪伴出图都留档：${userRoot}/logs/陪伴/YYYY-MM-DD.jsonl 一行 + sheets/ 里一张 PNG。
   *  写失败只丢记录，绝不影响看护本身。 */
  const watchLogDir = layout.watchNotes;
  const watchSheetDir = layout.watchShots;
  /* 【汐儿 · 11-19 m30766/m30770】陪伴攒宫格：环形缓冲留最近 6 帧（每张 ~150KB），
   * 攒够 3 张、且离上次拼图超过 20 秒才拼一张 3×2 —— 拼一次 ~0.4 秒，别每张都拼。
   * 手动「看一眼」走 lookOnce，不走这里，保持单张（哥哥定的）。 */
  const gridDir = join(watchSheetDir, 'grid');
  const gridRing: { at: number; image: Buffer }[] = [];
  let gridLastAt = 0;
  /** 新一轮陪伴开始/结束都清一遍：旧帧拼进新宫格 = 她描述的是十几分钟前的屏幕（11-20 哥哥问「拼图做了吗」时查出来的） */
  const resetGridRing = (): void => {
    gridRing.length = 0;
    gridLastAt = 0;
    watchMemo.resetWindow();
  };
  const rememberGridFrame = (image: Buffer, at: number): void => {
    gridRing.push({ at, image });
    while (gridRing.length > GRID_FRAMES) gridRing.shift();
  };
  // 【11-20 体检】这里出的是 JPEG，字段还叫 png 会误导后来人（也误导我自己一次）
  const maybeComposeGrid = async (): Promise<{ image: Buffer; frames: number; ms: number } | null> => {
    const now = Date.now();
    if (gridRing.length < 3 || now - gridLastAt < 20_000) return null;
    const bin = resolvedFfmpeg();
    if (bin === undefined) return null;
    const picked = gridRing.slice(-GRID_FRAMES);
    const files: string[] = [];
    try {
      await mkdir(gridDir, { recursive: true });
      for (let i = 0; i < picked.length; i += 1) {
        const frame = picked[i] as { at: number; image: Buffer };
        const file = join(gridDir, `f${i}-${frame.at}.jpg`);
        await writeFile(file, frame.image);
        files.push(file);
      }
      const out = join(gridDir, `grid-${now}.jpg`);
      const result = await composeGrid({
        frames: files.map((file, i) => ({ file, at: (picked[i] as { at: number }).at })),
        out,
        ffmpegPath: bin,
      });
      if (!result.ok) {
        debugTrace('[watch] 拼宫格失败：' + String(result.message ?? ''));
        return null;
      }
      const image = await readFile(result.out);
      gridLastAt = now;
      noteLog('mind.log', 'grid', `frames=${result.frames} ms=${result.ms} bytes=${image.length}`);
      return { image, frames: result.frames, ms: result.ms };
    } catch (error) {
      debugTrace('[watch] 拼宫格出错：' + (error instanceof Error ? error.message : String(error)));
      return null;
    } finally {
      removeQuietly(files);
      removeQuietly([join(gridDir, `grid-${now}.jpg`)]);
    }
  };
  const appendWatchLog = (entry: Record<string, unknown>): void => {
    void (async () => {
      try {
        await mkdir(watchSheetDir, { recursive: true });
        const day = new Date().toISOString().slice(0, 10);
        await appendFile(join(watchLogDir, `${day}.jsonl`), `${JSON.stringify(entry)}\n`, 'utf8');
      } catch {
        /* 记录写不进去就算了 */
      }
    })();
  };
  const saveWatchSheet = async (png: Buffer, meta: WatchSheetMeta): Promise<string> => {
    try {
      await mkdir(watchSheetDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      // 【11-20 体检】内容是 JPEG（encodeJpeg 出的），扩展名别再说谎；
      // 老的 .png 清理时一并收（见 pruneWatchSheets）。
      const name = `${stamp}_${meta.reason}.jpg`;
      await writeFile(join(watchSheetDir, name), png);
      await pruneWatchSheets();
      return name;
    } catch {
      return '';
    }
  };
  /** 哥哥 11-09 晚 m16721 说留一天；11-20 m32088 改成「别留太多」→ 3 天 / 150MB（原来是 1 天 / 200MB）。
   *  规则在 ./retention（先按 24 小时、再按 200MB，从最老的删，永远留最新 20 张）。 */
  const pruneWatchSheets = async (): Promise<void> => {
    const now = Date.now();
    const log = (line: string): void => console.log(line);
    // 【汐儿 · 11-27】以前按扩展名各收一遍（.jpg 一遍、.png 一遍），而 pruneDir 每次都会
    // 「至少留最新 20 张」+「≤150MB」各算一次 → 两批各自守线，老 png 一辈子删不掉，
    // 总占用能到 ~170MB（实测 11-27 是 327 个文件 / 141MB，其中 20 张 11-19 的 png 清不掉）。
    // 现在一次收全目录（不传 ext）：150MB 与 3 天是**整个目录**的线，留最新 20 张也不分批算。
    // 目录里的 grid 子目录不受影响——pruneDir 只动普通文件。
    await pruneDir(watchSheetDir, { now, keepDays: 3, maxBytes: 150 * 1024 * 1024, log });
  };
  /** 一张图的整条流水（忙标 / 提前开口 / 攒话题 / 记账）在 ./watch/frame */
  let watchFrameToken: object | null = null;
  const watchFrame = createWatchFrame({
    trace: (line) => debugTrace(line),
    hint: () => {
      watchFrameToken = watchOn();
    },
    dropHint: () => {
      const token = watchFrameToken;
      watchFrameToken = null;
      if (token !== null) watchOff(token);
    },
    eyes: () => servicesProvider('main').eyes.available(),
    prepare: async () => {
      const fg = await readForeground();
      if (fg.idleMs >= 0) lastIdleMs = fg.idleMs;
      lastFg = fg;
      await refreshTarget();
      const targetWin = lastTargetWin;
      const title = targetWin === null ? pageName(fg.title) : pageName(targetWin.title);
      const story = fg.url.includes('bilibili.com/video/') ? await storyCache.get(fg.url, title) : null;
      return {
        fg,
        window: targetWin,
        title,
        winLine: targetWin === null ? '（整屏，没读到具体窗口）' : lastTargetLabel,
        idleMs: lastIdleMs,
        story,
      };
    },
    noteLog: (line) => noteLog('mind.log', 'watch', line),
    memo: watchMemo,
    gate: watchGate,
    persona: () => {
      const found = findPetInstance(readAllConfig(configPaths), 'main');
      return found ? petSystemPrompt(found) : '';
    },
    templates: watchTemplates,
    rememberFrame: rememberGridFrame,
    composeGrid: maybeComposeGrid,
    look: (ask) => servicesProvider('main').eyes.look(ask),
    still: () => grabStill(watchFfmpeg()),
    saveScreen: (entry) => {
      void appendScreen(screensDir, entry).catch(() => {});
    },
    saveSheet: saveWatchSheet,
    mode: () => watchMode(),
    speakEnabled: () => watchSpeakEnabled(),
    impNeed: () => watchImpNeed(),
    remember: (text) => {
      void memoryStore.remember({ role: 'pet', text, source: 'chat' }).catch(() => {});
    },
    digest: (line) => digestHighlight(line),
    appendLog: (entry) => appendWatchLog(entry),
  });
  const watchSheet = watchFrame.run;

  // 【汐儿 · 11-16 m21257】自动/窗口模式每 5 秒看一眼前台是谁，窗口换了跟着换。
  // 全屏模式不巡检（没必要每 5 秒开一个 PowerShell）。
  let targetTimer: ReturnType<typeof setInterval> | null = null;
  const startTargetPoll = (): void => {
    if (targetTimer !== null) return;
    targetTimer = setInterval(() => {
      // 陪伴没在跑（停了 / 抓屏连着起不来）就别再每 5 秒起一次 PowerShell（11-16 体检 B3）。
      if (watch === null || watchMode() === 'full' || !watch.status().running) return;
      void refreshTarget().catch(() => {});
    }, 5_000);
    targetTimer.unref?.();
  };
  const stopTargetPoll = (): void => {
    if (targetTimer === null) return;
    clearInterval(targetTimer);
    targetTimer = null;
  };
  let watch: WatchHandle | null = null;
  /**
   * 最近一次「有人找她」的时刻（对话、看一眼、外部 /say、/say-loud 都算）。
   * 静止收工前拿它判「人还在不在」——画面十分钟不动，可能只是在看文档。
   */
  let lastUserTouchAt = 0;
  const touchUser = (): void => { lastUserTouchAt = Date.now(); };
  let watchPace: WatchPace = 'normal';
  /** 按节奏给「够不够格开口」的重要性门槛：密档 1、正常/轻 2（哥哥 11-09 晚：「密档也几乎不说话」）。 */
  const watchImpNeed = (): number => (watchPace === 'dense' ? 1 : 2);
  /**
   * 菜单要显示的档位：跑着时用内存里的，关着时读存档。
   *
   * 【11-20 哥哥 m34789「陪伴开关状态不会正常切换」】原来 `watchPace` 开机写死 'normal'，
   * 关着的时候标题永远显示「正常」，换过档位也看不出来——现在关着也照实显示上次的档。
   */
  const watchPaceNow = (): WatchPace => {
    if (watchRunning()) return watchPace;
    const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
    const saved = ((conf.watch ?? {}) as Record<string, unknown>).pace;
    if (saved === 'calm' || saved === 'normal' || saved === 'dense') return saved;
    return watchPace;
  };
  // 【汐儿 · 11-10 m17532】原来这里有个 20 秒「过期就不说」的预算（m16589 定的），
  // 结果那 20 秒会把整条消息吞掉。哥哥说：延迟该想办法，不是把话丢了。已撤销。
  const startWatch = (pace?: WatchPace): { ok: true } | { ok: false; message: string } => {
    // 闸门是**眼睛**：看护的产出全靠识图，眼睛没接上就别让人白等 CPU
    const eyes = servicesProvider('main').eyes.available();
    noteLog('watch.log', 'watch', `start 请求 pace=${pace ?? '(按配置)'} eyes.ready=${eyes.ready} 已有=${watch !== null} 在跑=${watchRunning()}`);
    if (!eyes.ready) {
      noteLog('watch.log', 'watch', 'start 拒绝：眼睛没接上');
      return { ok: false, message: '眼睛没接上，陪伴开不了' };
    }
    if (pace) {
      watchPace = pace;
      // 菜单选的节奏写回配置：下次点「看护」按这个来（和陪伴改间隔同一个做法）
      updateUserConfig((raw) => {
        const section =
          raw.watch !== null && typeof raw.watch === 'object' ? (raw.watch as Record<string, unknown>) : {};
        raw.watch = { ...section, pace };
      });
    } else {
      const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
      const saved = ((conf.watch ?? {}) as Record<string, unknown>).pace;
      if (saved === 'calm' || saved === 'normal' || saved === 'dense') watchPace = saved;
    }
    // 开机自恢复（哥哥 11-09 晚：「我重启后明明开着」）：菜单一开就记下 autoStart
    updateUserConfig((raw) => {
      const section =
        raw.watch !== null && typeof raw.watch === 'object' ? (raw.watch as Record<string, unknown>) : {};
      raw.watch = { ...section, autoStart: true };
    });
    resetGridRing();
    if (!watch) {
      watch = createSenseWatch({
        sensor: senseSensor,
        tuning: watchTuning(),
        onSheet: watchSheet,
        // 【汐儿 · 11-16 m21257】宫格整套删掉，永远单张；这里只交出「该裁哪块」
        cropTarget: () => cropCache,
        // 【汐儿 · 11-26】看护的每一句自述原来只落 console（进程一关就没了），
        // 出「开了没截图 / 过一会儿自己关」时无从下手。现在同一句既打 console 也落 logs/watch.log。
        log: (message) => {
          console.log(message);
          noteLog('watch.log', 'watch', message.replace(/^\[watch\]\s*/, ''));
        },
        // 哥哥 11-09 晚改：连续 15 分钟画面没变化才收工（6 分钟会误伤读文档/看视频的人）；
        // 这段时间里只要有人找过她，就当人还在，重新计 15 分钟。收工前吭一声，别悄无声息消失。
        stillStopSec: 15 * 60,
        shouldStillStop: () => Date.now() - lastUserTouchAt < 15 * 60 * 1000,
        onStillStop: () => {
          void servicesProvider('main')
            .bubble.say({ petId: 'main', text: '我先眯会儿，有事叫我', source: 'companion', duration: 10_000 })
            .catch(() => {});
        },
        // 抓屏连着三次没起来：菜单的 ✓ 要跟着变回「关」，取景轮询也停掉（11-16 体检 B3）。
        onCaptureLost: () => {
          stopTargetPoll();
          refreshPetMenu();
        },
      });
    }
    if (watch.status().running) return watch.setPace(watchPace);
    // 新一轮看护：笔记和「上次说过什么」清零（跨轮的记忆靠 memory 里的 watch 条目，不靠内存）
    watchMemo.clearNotes();
    watchGate.reset();
    watchFrame.reset();
    const started = watch.start(watchPace);
    noteLog('watch.log', 'watch', `start 结果 ok=${started.ok}${started.ok ? '' : ` reason=${started.message}`}`);
    // 自动/窗口模式：每 5 秒看一眼前台是谁（11-16 m21257）
    if (started.ok) startTargetPoll();
    return started;
  };
  const stopWatch = (): void => {
    noteLog('watch.log', 'watch', `stop 请求（外部/菜单）在跑=${watchRunning()}`);
    watch?.stop();
    stopTargetPoll();
    cropCache = null;
    // 手动关掉 = 下次开机不要自己开（哥哥 11-09 晚：autoStart）
    updateUserConfig((raw) => {
      const section =
        raw.watch !== null && typeof raw.watch === 'object' ? (raw.watch as Record<string, unknown>) : {};
      raw.watch = { ...section, autoStart: false };
    });
  };
  const watchRunning = (): boolean => watch !== null && watch.status().running;
  // ===================== 歌词气泡（默认关） =====================
  // 【本鱼改造 · 10-30】旧版在 extras 里自己 HTTP 回环写 /lyric；新版唯一出口是 state 的 lyric 叶子，
  // 壳侧渲染（sprite.js 的 setLyric）早就有了，这里只负责"算出此刻该显示哪一行"。
  const lyricCacheDir = join(userRoot, 'lyric-cache');
  let lyricAgent: ReturnType<typeof createLyricAgent> | null = null;
  const startLyric = (): { ok: true } | { ok: false; message: string } => {
    if (lyricAgent) return { ok: true };
    try {
      const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
      const raw = (conf.lyric ?? {}) as Record<string, unknown>;
      lyricAgent = createLyricAgent({
        setLyric: (text, instrumental) => {
          state.writePet('main', 'lyric', { text, instrumental });
        },
        cacheDir: lyricCacheDir,
        config: {
          ...(typeof raw.cacheTtlDays === 'number' ? { cacheTtlDays: raw.cacheTtlDays } : {}),
          ...(typeof raw.cacheSweepHours === 'number' ? { cacheSweepHours: raw.cacheSweepHours } : {}),
          ...(typeof raw.maxDriftMs === 'number' ? { maxDriftMs: raw.maxDriftMs } : {}),
        },
        log: (message) => console.log(message),
      });
      lyricAgent.start();
      return { ok: true };
    } catch (error) {
      lyricAgent = null;
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  };
  const stopLyric = (): void => {
    lyricAgent?.stop();
    lyricAgent = null;
  };

  // ===================== 「本鱼陪伴」右键菜单（宿主自持） =====================
  // 【本鱼改造 · 11-01】这两层菜单原本由**附属插件** dsh-pet-extras 注册（它 POST /menu/item 到
  // 自己的 owner `本鱼陪伴`，再长轮询 /menu/events）。独立版不加载任何 Cordis 插件 → 没人注册 →
  // 壳侧 buildCompanionBranch 拿到空数组返回 null，「陪伴」整层从右键菜单里消失。
  // 现在改由宿主自己注册、自己消费：一份代码在 DSH 内与独立模式都生效，且不再依赖 extras。
  //
  // 壳侧的拼法是按 label 前缀来的（shared-core.js buildCompanionBranch）：owner 必须是
  // `本鱼陪伴`，`陪伴：xxx` 平铺成一级，其他前缀（`歌词：`）各自套一层子菜单
  // —— label 文案是壳的输入，拼法见 ./pet-menu。
  //
  // 注册语义是**整体覆盖**，所以每次刷新都要给全量：菜单项 = 此刻真实能力清单，
  // 不留下已停掉却还挂着的僵尸项（也顺带给当前档位打 ✓）。
  let refreshPetMenu: () => void = () => {};
  /** 气泡状态提示：看一眼/识图这类要等几秒的活，先冒「正在做」、失败也要说清楚（哥哥 11-01 要的反馈）。 */
  const statusBubble = async (text: string, duration = 15_000): Promise<void> => {
    // 【汐儿 · 11-15】状态提示走「提示层」：不进说话队列；正在说话时不盖人家的气泡。
    await centerHint(text, duration);
  };
  /** 拍一张全屏给识图看（「看一眼」与陪伴共用同一套截屏 + 识图服务，不各写一套） */
  // 【本鱼 · 11-01】识图提示词：哥哥要「看图的要求写清楚，回到 DSH 里才好用」——默认那套
  // 「一句话、20 字」只够气泡念；投进会话的描述要能看出程序、标题、关键文字和异常。
  // 【汐儿 · 11-17 m26171】哥哥要「别念文件名」——问句里就不许问窗口标题的原文，
  //   只让它判断「他在用什么软件、在干什么」，描述里自然就不会出现 xxx.ts。
  const LOOK_DETAIL_PROMPT =
    '看一眼这张图，只回答三点，每点一行：1) 他在用什么软件、在干什么（说人话，例如「在改设置页」「在打游戏」）；'
    + '2) 画面里能核对的具体东西：数字、按钮、报错的大意（不要念文件名和路径）；'
    + '3) 有没有卡住、出错、在等。看不清就写「看不清」。200 字以内。';
  /** 识图提示词带上「这是哪个窗口」，省得它猜（哥哥 m31134）。 */
  const lookPrompt = (windowName: string): string =>
    windowName === '' ? LOOK_DETAIL_PROMPT : `${LOOK_DETAIL_PROMPT}\n（这应该是「${windowName}」窗口的截图。）`;
  /**
   * 【11-26 任务 5 合并】聊天模型到底收不收图：决定「看一眼直接交给对话模型」能不能走。
   * 跟 DSH 自己的图片准入同一个口径（inputModalities 含 "image"）；问不出来（null）就照走，
   * 真不收时 generateChat 会退成纯文字重跑一遍（见 chat.ts 的 looksLikeImageRejection）。
   * 独立模式问不出来，一律照走。
   */
  const lookModelSeesImages = async (): Promise<boolean> => {
    if (ctx.standaloneAi?.isReady?.() === true) return true;
    const found = findPetInstance(readAllConfig(configPaths), 'main');
    const sel = (found ? configuredModel(found.conf, 'chatModel') : null) ?? ctx.agentDefaultModel.currentSelection();
    return (await modelSeesImages(ctx, sel.provider, sel.model)) !== false;
  };
  /** 把「看到什么」交给聊天模型、用她的语气说一句：一眼看与定时一眼看共用。
   *  【11-26 模块化】主体搬去 mind/speak-screen.ts（提示词组装属于【想】），这里只把宿主的本事接进去。
   *  返回失败原因（调用方决定冒不冒气泡），成功就说出口并进对话历史。 */
  /** 看一眼之后说一句：接线搬去 ./see/wire（第 54 步），这里只交宿主的本事 */
  const speakAboutScreen = createSpeakAbout({
    findMain: () =>
      findPetInstance(readAllConfig(configPaths), 'main') as unknown as SpeakAboutPet | undefined,
    poolFor: (pet) =>
      pet.conf.chatImageEnabled === true
        ? limitPool(memePoolFor(pet.entry, pet.conf), Number(pet.conf.chatImageLimit))
        : [],
    systemFor: async (pet) => {
      const system = composeLookSystem({
        persona: petSystemPrompt(pet as never),
        memory: await memoryBlockFor('看一眼'),
        // 【11-27 m09040】这里**不再拼最近 10 分钟的屏幕笔记**：一眼看说的是"现在这一张"，
        // 拼上旧笔记，模型就会照十分钟前的画面说事，听起来像"她拿的是老图"。笔记留给陪伴——
        // 它是连着看、要记得刚才发生了什么的那一路（见 buildCompanion 那套 system）。
        reason: reasonBlock({ kind: 'look', idleMs: lastIdleMs }),
      });
      notePrompt('look', system);
      return system;
    },
    imageParts: async (shotPath) => {
      if (ctx.standaloneAi?.isReady?.() === true) {
        // 独立模式（自己填 key）没有宿主附件服务：把图本身（base64）捎过去
        const img = screenImageDataBlock(shotPath);
        return img.ok ? [img.block] : [];
      }
      const img = await screenImageBlock(ctx, shotPath);
      return img.ok ? [img.block] : [];
    },
    // 【11-26 哥哥重申】不接 DSH 时，看一眼 / 定时一眼看 / 对话必须是**同一个上下文**
    history: () => recentMessages(),
    ask: (pet, req) =>
      thinkOnScreen(async (signal) => {
        const result = usesOwnModel(pet.conf)
          ? await generateChatViaGateway(
              gatewayFor(pet.conf),
              req.system,
              req.history as Parameters<typeof generateChatViaGateway>[2],
              req.question,
              req.pool as Parameters<typeof generateChatViaGateway>[4],
              undefined,
              signal,
              undefined,
              req.shotPath,
            )
          : await generateChat(
              ctx,
              req.system,
              req.history as Parameters<typeof generateChat>[2],
              req.question,
              req.pool as Parameters<typeof generateChat>[4],
              configuredModel(pet.conf, 'chatModel'),
              req.images as Parameters<typeof generateChat>[6],
            );
        noteUsage('look', result);
        return result;
      }, req.session ?? 'screen'),
    // 看一眼和语音一样是最高优先级（哥哥 12-03：截图、语音都按最高级）
    say: async (text, image) => {
      await sayWithVoice('main', text, image, 'urgent');
    },
    afterSay: () => dropHint('status'),
    // 「看一眼」说出口的话也进对话历史（和陪伴、语音同一个池）
    remember: (text) => {
      void memoryStore.remember({ role: 'pet', text, source: 'chat' }).catch(() => {});
    },
    highlight: (text) => digestHighlight(`${hhmm(Date.now())} ${text}`),
    // 【本鱼 · 11-01】菜单/语音触发的「看一眼」是本鱼自己在看：画面也得投进 DSH 会话，
    // 否则会话里只有本鱼说了一句话、没有任何依据（哥哥报「看完图没发给会话」）。
    handoffImage: (seen) => {
      void (async () => {
        try {
          const bridge = await refreshDshBridge();
          if (bridge.enabled && dshBridgeUrl !== '') {
            await sayToDsh(dshBridgeUrl, imageHandoffText(seen));
          }
        } catch {
          /* 投递失败不影响本鱼已经说出口的那句 */
        }
      })();
    },
  });

  /**
   * Alt+G 按下去那一张：状态机在 held-shot.ts；这里只接截屏、日志和灯。
   *
   * 为什么在 keydown 截：哥哥要的是「按下去那一下」的画面；等长按说完再截，画面早变了。
   */
  /** 按住截图这一路的租约；watchOn 每次返回新 token，旧 timer 不会误删新灯。 */
  let heldWatchToken: object | null = null;
  const heldShot = createHeldShot({
    capture: () => screenCapture.captureStill(),
    now: () => Date.now(),
    note: (line) => noteLog('mind.log', 'look', line),
    pushLamp: (ttlMs) => {
      heldWatchToken = watchOn(ttlMs);
    },
    dropLamp: () => {
      const token = heldWatchToken;
      heldWatchToken = null;
      if (token !== null) watchOff(token);
    },
  });
  /** 按下 Alt+G 立刻截一张；失败返回 ok:false，让短按退回「松手再截」那条老路 */
  const captureHeld = (): Promise<{ ok: boolean; shot?: string; message?: string }> => heldShot.begin();
  /** 取走那一张：截图还没回来就等它；超过 TTL 当没有，免得拿旧画面去回话 */
  const takeHeld = (): Promise<ChatHeld | null> => heldShot.take();

  /**
   * 看一眼：主体在 see/look.ts（顺序与分支那套），这里只把宿主的本事接进去。
   * 搬出去的理由：这段以前住在 7300 行的 index.ts 里，和截屏、识图、桥、气泡全缠在一起。
   */
  const lookOnce = async (useHeld = false): Promise<{ ok: boolean; message?: string }> => {
    // 【11-27】这一眼自己的那张：不再回头问 screenCapture.lastShotPath()——那个"最近一张"是
    // 陪伴和一眼看共用的，两路撞上时谁后截谁赢，先截的那一路就会抱着对方那张图去识图/说话。
    // captureStill() 直接把这回截的路径还回来，谁也别猜。
    let shotPath: string | undefined;
    /** 这一眼自己的租约：并发时旧的收灯不能把新点亮的【在看】一起收掉。 */
    let watchToken: object | null = null;
    return runLook({
      // 窗口名那行老日志就是 `[look] win=xxx`（不带耗时），其余步骤带 +Nms
      note: (step, elapsedMs) => {
        noteLog('mind.log', 'look', step.startsWith('win=') ? step : `${step} +${elapsedMs}ms`);
      },
      onBegin: () => {
        // 【汐儿 · 11-15 23:16】一眼看**不再打断**正在说的话（哥哥定：陪伴、一眼看不该掐语音）
        touchUser();
        // 【汐儿 · 11-16 晚 m24151】这是哥哥手按的动作：先把「在听 / 在想」撤掉
        setEarPhase('idle');
        dropHint('think');
        // 【11-20 m31853】灯要跟着他按下去那一刻亮：截屏 + 识图 + 生成要好几秒
        watchToken = watchOn();
      },
      onEnd: () => {
        // 只收自己这枚租约；旧的一眼看在并发时收不掉后来点亮的灯。
        const token = watchToken;
        watchToken = null;
        if (token !== null) watchOff(token);
      },
      chatModelReady,
      capture: async () => {
        // 短按：用 keydown 那一下存好的图；没有（截图失败/超时）才退回松手再截
        if (useHeld) {
          const held = await takeHeld();
          if (held !== null) {
            shotPath = held.shot;
            noteLog('mind.log', 'look', 'held-reuse');
            return;
          }
        }
        const fallbackBefore = captureStats.gdiFallbacks;
        shotPath = await screenCapture.captureStill();
        // ddagrab 卡住时 capture.ts 自己退回 gdigrab 再抓；这里记一笔，事后看得出「这次慢在哪」
        if (captureStats.gdiFallbacks > fallbackBefore) {
          noteLog('mind.log', 'look', `fallback=gdigrab (ddagrab 等了 ${captureStats.lastDdaMs}ms)`);
        }
      },
      lastShot: () => shotPath,
      liveContext,
      mergeFlag: lookVisionWithChat,
      modelSeesImages: lookModelSeesImages,
      eyesReady: () => servicesProvider('main').eyes.available(),
      eyesLook: ({ image, windowTitle }) =>
        servicesProvider('main').eyes.look({ image, prompt: lookPrompt(windowTitle) }),
      handoff: (detail, shot) => bridgeHandoff('look', detail, shot),
      speak: (description, live, shot) => speakAboutScreen(description, live, 'look', shot),
      bubble: statusBubble,
      isCancelled: (error) => error instanceof MindCancelledError,
    });
  };
  /**
   * 放一段音频（点「声音：说一句」时用）。
   *
   * 为什么要显式定 ffplay 路径：家里真正带 ffplay 的是 RVC 那套，它不在 PATH 里；
   * 依赖 PATH 会得到「配置都没错、就是没声音」这种最难查的失败。放完删临时文件。
   */
  /** /say-loud 的诊断流水：每次收/念各一行，出现「同句两遍」时先看这里。 */
  const logSayLoud = (line: string): void => {
    try {
      const dir = join(userRoot, 'logs');
      mkdirSync(dir, { recursive: true });
      noteLog('mouth.log', 'say-loud', line);
    } catch {
      /* 日志写不进去不能影响出声 */
    }
  };
  /** 独占那条嘴：/say-loud 的播放器。同一时间只允许一个 ffplay，新的先掐掉旧的。 */
  let loudChild: { kill: () => void } | null = null;
  let loudFile = '';
  /**
   * 出声这一段搬去 voice/playback.ts（第 29 步）：常驻嗓子、三级退路、看门狗都在那边。
   * 这里只给「怎么取配置 / 怎么留痕 / 现在第几代」三个口子，语义一字不动。
   */
  const voicePlayback = createPlayback({
    userRoot,
    speakOn: () => voiceSpeakOn(),
    volume: () => voiceVolume(),
    epochNo: () => epoch,
    log: (line) => noteVoiceIssue(line),
  });
  // 开机就预热常驻嗓子：不然第一句话要等 PowerShell 起来（1.5 秒），字和声就错开了
  ctx.effect(() => {
    voicePlayback.warm();
    return () => {
      voicePlayback.dispose();
    };
  });
  /** 现在挂在屏幕上的那句气泡是谁写的（打断时要跟着收掉，别「没声音了字还挂着」）。 */
  let bubbleOwner: { petId: string; source: 'chat' | 'companion' } | null = null;
  /** 陪伴那句「等出声再写」在 voice/late.ts。 */
  /** 立刻闭嘴：kill 正在播的那条 + 收掉它写的气泡（队列由 centerInterrupt 清）。 */
  const stopLoud = (bump = true): void => {
    if (bump) epoch += 1;
    // 停旗标淡出 + 0.9 秒硬杀都在 playback 里（第 29 步）
    voicePlayback.stopActive();
    if (bubbleOwner !== null) {
      const owner = bubbleOwner;
      bubbleOwner = null;
      clearSayBubble(owner.petId, owner.source);
    }
  };
  /** 播放卡死自愈：真身在 voice/playback.ts。 */
  const healStuckPlay = voicePlayback.healStuck;
  /** 播放留痕：ffplay 的退出码与 stderr 以前被 stdio:'ignore' 吞掉，
   *  「有气泡没声音」在外面看不出任何痕迹。失败（或秒退）时写一行到 logs\mouth.log（tag=play）。
   *  【汐儿 · 11-10 m17532】哥哥同意加，只为定位，不改行为。 */
  const noteVoiceIssue = (line: string): void => {
    try {
      const dir = join(userRoot, 'logs');
      mkdirSync(dir, { recursive: true });
      noteLog('mouth.log', 'play', line);
    } catch {
      /* 记不了日志不能影响出声 */
    }
  };
  /**
   * 气泡留痕（【汐儿 · 11-10 01:12】哥哥：「气泡也监控一下，避免出现bug」）。
   *
   * 为什么单开一份：气泡「有没有写出去」和「声音有没有放出来」是两条独立的路，
   * 混在一个文件里分不清是谁没成。只记写没写、写的什么长度、为什么没写，不改行为。
   */
  const noteBubble = (line: string): void => {
    try {
      const dir = join(userRoot, 'logs');
      mkdirSync(dir, { recursive: true });
      noteLog('mouth.log', 'bubble', line);
    } catch {
      /* 记不了日志不能影响冒泡 */
    }
  };
  /**
   * 账本只留三本（哥哥 11-19 同意合并）：`mouth.log` 嘴 / `sense.log` 耳眼 / `mind.log` 想。
   *
   * 为什么并：原来 8 本（speak / voice-play / bubble / say-loud / chat-search / summarize / sense / mind），
   * 查一次「怎么没声音」要开四五个文件对时间，还常常对不上（时间戳只到毫秒、文件名各写各的）。
   * 现在按「嘴 / 耳眼 / 想」三路分，每行带 `[tag]` 分清来源，一个 `rg` 就能顺着一条时间线看完。
   *
   * 什么时候别用：陪伴的逐张笔记仍走 `logs/陪伴/<日期>.jsonl`（那是数据不是日志，要能被程序读回来）。
   */
  const noteLog = (file: 'mouth.log' | 'sense.log' | 'mind.log' | 'watch.log', tag: string, line: string): void => {
    try {
      const dir = join(userRoot, 'logs');
      mkdirSync(dir, { recursive: true });
      void appendFile(join(dir, file), `${new Date().toISOString()} [${tag}] ${line}\n`).catch(() => {});
    } catch {
      /* 记不了日志不能影响正事 */
    }
  };

  /**
   * 「听和看」的账本（【汐儿 · 11-17】第 2 批）：每条事件进来时记一行，
   * 出问题时能一眼看出「谁产的、几级、走的哪条路」。等级由事件自带，想和嘴不许改。
   */
  const noteSense = (line: string): void => {
    try {
      const dir = join(userRoot, 'logs');
      mkdirSync(dir, { recursive: true });
      noteLog('sense.log', 'sense', line);
    } catch {
      /* 记不了日志不能影响说话 */
    }
  };
  /**
   * 接线表（11-19 薄版注册表）：输入 / 想 / 输出三张表在这里登记一次。
   *
   * 以后加一条输入，只要写进 `sources/`、在这里多一行；加一种输出同理写 `sinks/`。
   * `emitSense` 只做「记账 + 扇出」，谁去想仍由上面的流程决定（接管调用顺序是后面的活）。
   */
  const registry = createRegistry({
    log: (line) => {
      noteSense(line);
    },
  });
  registry.registerSource(EAR_SOURCE);
  registry.registerSource(MANUAL_SOURCE);
  registry.registerSource(VISION_SOURCE);
  registry.registerMind(CHAT_MIND);
  registry.registerMind(SCREEN_MIND);
  registry.registerSink(MOUTH_SINK);
  registry.registerSink(BUBBLE_SINK);
  registry.registerSink(HINT_SINK);
  registry.registerSink(ANIM_SINK);
  registry.registerSink(HANDOFF_SINK);
  /**
   * 嘴的账本（【汐儿 · 11-17】9.16 ⑦ 定过、今天补上）：每次说话一行，`start / finish / drop / interrupt`。
   *
   * 为什么单开：`mouth.log` 里 `[bubble]` 记的是「字出没出」、`[play]` 记的是「声放没放」，
   * 但「这句话是根本没进嘴、还是进了被顶掉、还是说了被掐」只有嘴自己知道。
   * 查「她怎么不说话」时先看这份，再顺着 key 去另外两份对时间。
   */
  const noteSpeak = (line: string): void => {
    try {
      const dir = join(userRoot, 'logs');
      mkdirSync(dir, { recursive: true });
      noteLog('mouth.log', 'speak', line);
    } catch {
      /* 记不了日志不能影响说话 */
    }
  };
  /**
   * 专项账本（11-18 待办第 7 条）：`mind.log`（两个想谁掐了谁、换卷与摘要，tag 分开）。
   *
   * 为什么分家：sense.log 是所有事件的时间线，一长就淹；查「刚才那句为什么被取消」
   * 只需要看想的那几行。分出来不影响 sense.log 仍然全记一份。
   */
  const noteTo = (name: string, line: string): void => {
    // 【11-19】原来按 name 分文件（mind.log / roll.log / …），现在统一进 mind.log，name 变 tag。
    noteLog('mind.log', name, line);
  };

  /** 两个「想」的并发表：同会话新顶旧，4/5 级掐别的会话（11-17 第 3 批） */
  const mind = createMind({
    log: (line) => {
      noteSense(line);
      noteTo('mind', line);
    },
  });
  /**
   * 第 4 级「手动」（11-18 补）：他亲手点的、按的，比屏幕上正在跑的「想」要紧。
   *
   * 只做两件事：记一条 command 事件进账本；把正在跑的**屏幕想 / 一眼看**掐掉（不动主聊天——
   * 他点菜单不代表不想听完她正在回的那句话）。
   */
  const noteCommand = (source: 'menu' | 'hotkey' | 'bridge', text: string): void => {
    registry.emitSense(manualEvent(source, text));
    const stoppedScreen = mind.cancel('screen', `manual-${source}`);
    const stoppedLook = mind.cancel('look', `manual-${source}`);
    if (stoppedScreen > 0 || stoppedLook > 0) {
      noteTo('mind', `preempt screen=${stoppedScreen} look=${stoppedLook} by=${source}`);
    }
  };

  /**
   * 「屏幕想」：陪伴/一眼看的生成也登记进并发表（session='screen'，2 级）。
   * 4/5 级的手动动作来了会把它掐掉；底层支持 AbortSignal 的那条（网关）真掐，DSH 那条只登记。
   */
  const thinkOnScreen = async <T>(
    fn: (signal: AbortSignal) => Promise<T>,
    session: 'screen' | 'look' = 'screen',
  ): Promise<T> => {
    const run = mind.begin(session, 2);
    // 【11-20 m31853】这盏灯不再由这里点：它在「截屏 + 识图」都做完之后才轮到，
    // 亮得晚、灭得快（哥哥看到的就是「话快出来了才冒【在看】」）。
    // 「在看」统一挂在调用方开始那一刻（lookOnce / 陪伴取帧前），这里只登记并发的想。
    // 手动一眼看走独立 session=look：陪伴 tick 的 screen 不能再把它顶掉。
    try {
      const result = await fn(run.signal);
      if (session === 'look' && run.cancelled()) throw new MindCancelledError();
      return result;
    } catch (error) {
      if (session === 'look' && run.cancelled()) throw new MindCancelledError();
      throw error;
    } finally {
      run.end();
    }
  };
  /**
   * 放一段音频（仲裁中心内部专用；外面一律走 centerSay / centerPlayClip）。
   * 看门狗按音频时长算，卡住就掐；ffplay 起不来换 Windows 自带播放器。
   */
  /** 播一段音频：真身搬去 voice/playback.ts（第 29 步），这里只留别名给仲裁中心两处 await。 */
  const playAudio = voicePlayback.play;
  /**
   * 念一句（气泡链路的「出声」版）：嗓子没配好就静默返回 false，绝不弹报错——
   * 哥哥 10-30 定：「不要出现因为没有接嗓子而出现的报错」。
   */
  /**
   * 这段音频大概多长（毫秒）——气泡要**跟着声音走**：哥哥 10-31 说"气泡需要等语音播报"，
   * 所以固定 10 秒是错的：话短了气泡还在发呆，话长了声音没完气泡先消。
   * 【本鱼 · 11-03】真身搬到 `core/audio-duration.ts`：以前只解 wav，Edge / OpenAI 兼容回的
   * mp3 一律按 4 秒兜底 —— 结果「念 16 秒、气泡 6 秒就收起来」，哥哥报的「长对话气泡中途消失」
   * 就是这个。现在 wav / mp3（含 Xing 帧数、CBR 折算）都真算。
   */

  /**
   * 写入气泡并出声（对话/陪伴/看一眼共用）：**一句话一个气泡，按句依次冒**
   * （哥哥 11-01：「一个一个冒，并设置好语音间隔」）。
   *
   * 规矩：
   * - 每句独立合成、独立播放、独立气泡；气泡时长 = 该句音频 + 2 秒尾巴。
   * - 句与句之间至少隔 `SAY_GAP_MS`：`waitSpeakGap()` 在每句**起念前**统一补。
   * - 一次回复只占一个号（`saySeq`）：中途有新的一句进来，剩下的句子直接不念，
   *   免得旧回复在人家新话后面还接着巴拉巴拉。
   * - 配图挂最后一句：说完最后一句再出表情，不会抢在话前面。
   * - 嗓子没配好：整段当一个普通气泡写出去（不能因为没嗓子就不让人看见字）。
   */
  /** 冒一句气泡：对话走 renderer 的 say 叶子；陪伴/看一眼走 core 的 bubble（来源可区分） */
  /**
   * 【汐儿 · 11-16 m24046】「在听 / 在想」——哥哥按说话录音、等回答的那段时间。
   * 录音时挂【在听】、出字后换【在想】；这段时间里别的声音和气泡一律让路，
   * 免得他说着话、旁边还在自顾自聊天（哥哥原话：在听的时候其他语音和气泡会跳出来）。
   * 手动动作（urgent：Alt+T 打断、说一句、桥 say-loud）不受限——那是他自己要的。
   */
  type EarPhase = 'idle' | 'listen' | 'think';
  let earPhase: EarPhase = 'idle';
  let earPhaseAt = 0;
  /**
   * 兜底：脚本报上来的状态万一来不及撤（听.py 崩了 / 断线）就自动失效。
   * 【汐儿 · 11-16 晚 m24151】原来 120 秒太长——哥哥看到【在听】挂着两分钟。
   * 收短到 45 秒，另由 ear.js 每 8 秒心跳续命（长按说话也不会中途掉状态）。
   */
  const EAR_PHASE_TTL_MS = 45_000;
  const earPhaseNow = (): EarPhase => {
    if (earPhase === 'idle') return 'idle';
    if (Date.now() - earPhaseAt <= EAR_PHASE_TTL_MS) return earPhase;
    // 超时了：状态要失效，提示层那行也得跟着走，不然【在听】会挂到天荒地老。
    earPhase = 'idle';
    dropHint('ear');
    return 'idle';
  };
  const sayBubble = createSayBubble({
    writeSay: (petId, payload, path) => core.writeSay(petId, payload, path),
    clearSay: (petId, path) => core.clearSay(petId, path),
    companionSay: (petId, payload) =>
      servicesProvider('main').bubble.say({ petId, ...payload, source: 'companion' }),
    companionClear: (petId) => servicesProvider('main').bubble.clear(petId),
    earPhaseNow,
    now: Date.now,
    note: noteBubble,
    trace,
  });
  /**
   * 【汐儿 · 11-16 夜 m24648】哥哥说「听话之后、说话之前还是会闪一秒【在想】」。
   * 原因：短句两秒就出话，提示层刚亮就灭，肉眼看就是闪一下。
   * 改法：**延迟 1.2 秒再亮**，中途只要切到别的状态（比如开始说话）就取消——
   * 真等得久才看得见，快答的短句根本看不见。
   */
  let thinkHintTimer: ReturnType<typeof setTimeout> | null = null;
  const clearThinkHint = (): void => {
    if (thinkHintTimer !== null) {
      clearTimeout(thinkHintTimer);
      thinkHintTimer = null;
    }
  };
  const setEarPhase = (phase: EarPhase): void => {
    earPhase = phase;
    earPhaseAt = Date.now();
    clearThinkHint();
    if (phase === 'listen') pushHint('ear', '【在听】', 'task');
    else if (phase === 'think') {
      thinkHintTimer = setTimeout(() => {
        thinkHintTimer = null;
        if (earPhaseNow() === 'think') pushHint('ear', '【在想】', 'task');
      }, 1200);
      thinkHintTimer.unref?.();
    } else dropHint('ear');
    // 【汐儿 · 11-16 晚 m24151】哥哥看到「头顶气泡 + 提示气泡」两个一起挂：
    // 头顶那个是听.py 自己写的「我在听…（再按一下停）」（60 秒），和我们的提示层重复。
    // 一进入「在听 / 在想」，就把头顶气泡收掉，只留提示层那一行。
    if (phase !== 'idle') sayBubble.clearMain();
  };
  /** 在听或在想：别的声音让路（manual/urgent 例外） */
  const earMuted = (): boolean => earPhaseNow() !== 'idle';
  /** 气泡策略的实身搬去 say/bubble.ts；这里只留名字给 companionLate / 路由 / 陪伴。 */
  const { writeSayBubble, writeSayNow, clearSayBubble } = sayBubble;

  /**
   * 「等音频真的开始，再把这句话写出来」：真身在 voice/late.ts（陪伴那条线的占位状态机）。
   * 宿主只管把「写出去」接到 writeSayBubble、把留痕接到 noteBubble。
   */
  const companionLate = createLateBubble({
    write: (pending) =>
      writeSayBubble(
        'main',
        'companion',
        pending.image === undefined ? { text: pending.text } : { text: pending.text, image: pending.image },
      ),
    note: (line) => noteBubble(line),
  });

  /** 读 voice 段里的一个数字（音量 / 秒 / 毫秒），坏值回默认（哥哥 11-15 要能在设置页调） */
  const voiceNumber = (key: string, fallback: number, min: number, max: number): number => {
    const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
    const section = conf.voice;
    const raw =
      section !== null && typeof section === 'object' ? (section as Record<string, unknown>)[key] : undefined;
    const n = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  /** 说话音量（0~100）：设置页的 voice.volume；没配按 100 */
  const voiceVolume = (): number => voiceNumber('volume', 100, 0, 100);
  /**
   * 出不出声（`voice.speak`，11-20 哥哥 m34789「统一成声音开关」）。
   *
   * 干什么：关掉之后所有话头**照常生成、照常冒气泡**，只是不发声——陪伴、聊天、一眼看、
   * 说一句、碎碎念、桥 /say-loud 全走这一个闸（闸在 playAudio 里，只有一处）。
   * 没配就是开：老配置里没有这个键，不能因为没写就变静音。
   */
  const voiceSpeakOn = (): boolean => {
    const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
    const section = conf.voice;
    const raw = section !== null && typeof section === 'object' ? (section as Record<string, unknown>).speak : undefined;
    return raw !== false;
  };
  /** 排队多久算过期（从入队算，不重置），默认 15 秒 */
  const voiceStaleMs = (): number => voiceNumber('staleSec', 15, 1, 600) * 1_000;
  /** 句与句之间的空隙，默认 0.5 秒（哥哥 11-15：太长会显得卡卡的） */
  const voiceGapMs = (): number => voiceNumber('gapMs', SAY_GAP_MS, 0, 5_000);
  /** 读任意一段里的一个整数（带范围夹），坏值回默认 */
  const sectionInt = (section: string, key: string, fallback: number, min: number, max: number): number => {
    const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
    const raw = conf[section];
    const value = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>)[key] : undefined;
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  /** 换卷字数（11-18 待办第 5 条）：`context.rollChars`，没配就跟 session.ts 的 ROLL_CHARS 一致 */
  const contextRollChars = (): number => sectionInt('context', 'rollChars', ROLL_CHARS, 800, 20_000);
  /** 嘴边最多排几条：`mouth.queueMax`，没配就是 MOUTH_QUEUE_MAX */
  const mouthQueueMax = (): number => sectionInt('mouth', 'queueMax', MOUTH_QUEUE_MAX, 1, 10);
  /** 每轮注入几张卡：`context.cardInject`，没配就 5 */
  const cardInjectCount = (): number => sectionInt('context', 'cardInject', CARD_INJECT, 1, 20);

  /**
   * 合成一句 / 提前合成池：真身在 `say/synth.ts`（模块化第 50 步）。
   * 池子自带过期与「同一句只跑一次」，这里只把嗓子和两条留痕接进去。
   */
  const synthCache = createSynthCache({
    speak: async (text) => {
      const said = await servicesProvider('main').voice.speak({ text });
      return { audio: said.audio, mime: said.mime };
    },
    ready: () => servicesProvider('main').voice.available().ready,
    note: (line) => noteLog('mouth.log', 'warm', line),
    issue: (line) => noteVoiceIssue(line),
  });
  /** 喊一声「这句先合成着」（对话流式生成时首句先定型就预热） */
  const warmSynth = synthCache.warm;

  /**
   * 念一段话：**一句话一个气泡，按句依次冒**（哥哥 11-01）。
   * 顺序 / 让位 / 失败整段写出 都在 `say/loop.ts`（模块化第 50 步）；
   * 这里只把宿主的本事（写气泡、留痕、代数、播放、进卷）接进去。
   */
  const speakLoop = createSpeakLoop({
    epoch: () => epoch,
    voiceReady: () => servicesProvider('main').voice.available().ready,
    synth: synthCache,
    writeBubble: (petId, source, bubble) => {
      writeSayBubble(petId, source, bubble);
    },
    gap: () => waitSpeakGap(),
    markEnd: () => markSpeakEnd(),
    play: (audio, mime, onStart, atEpoch) => playAudio(audio, mime, onStart, atEpoch),
    split: (text) => splitSentences(text),
    audioMs: (audio) => audioDurationMs(audio),
    issue: (line) => noteVoiceIssue(line),
    noteBubble: (line) => noteBubble(line),
    beforeShow: () => {
      dropHint('think');
      setEarPhase('idle');
    },
    showHint: (line) => {
      // 【在看】归它自己的租约收；说话只负责挂【在说】，不再替别的路收灯。
      if (line.trim() !== '') pushHint('say', '【在说】', 'task');
    },
    claimOwner: (petId, source) => {
      bubbleOwner = { petId, source };
    },
    recordSaid: (line) => {
      void sessionRef?.append({ kind: 'said', text: line }).catch(() => undefined);
    },
    finishHint: () => dropHint('say'),
    tailMs: VOICE_TAIL_MS,
    memeMs: MEME_SHOW_MS,
  });
  /** 念一段话（仲裁中心内部专用；外面一律走 centerSay / centerPlayClip） */
  const runSpeakText = speakLoop.runText;

  // ===================== 嗓子仲裁（哥哥 11-15 定；纯函数在 core/speak-center.ts） =====================
  // 五条出声路径全部归到这里：对话 / 陪伴 / 一眼看 / 碎碎念 / 菜单说一句 / 桥的 say-loud。
  // ① 同一时刻只有一条在响；② 手动动作是 urgent：掐掉正在播的、清空队列；
  // ③ 排队超过 SPEAK_EXPIRE_MS（15 秒，设置页「排队过期」可调）作废；④ 每条 job 有上限（音频时长+5s，不知道时长按字数估，封顶 60s）；
  // ⑤ 语音 + 气泡 + 表情包是同一个 job，一起排队、一起收尾。
  /** 代数：每次真的开新 job 或被打断都 +1。在途的回调一看代数变了就闭嘴（取代旧的 saySeq / loudEpoch） */
  let epoch = 0;
  // 【11-26 模块化第二步】speakActive / speakQueue / speakSpecs 连同排队那一套都搬去了 say/pump.ts，
  // 这里只留接线（speakCenter），开念 / 保底闸 / 打断都在 say/center.ts。
  /**
   * 【11-18 待办第 1 条】「想说没说」的账。
   * `sessionStore` 在这个函数后面才建（读音如卷要等数据目录就位），所以先留一个晚绑定的引用；
   * null 时直接跳过——宁可少记一笔，也不让记账把说话流程带崩。
   */
  let sessionRef: SessionStore | null = null;
  let lastThought: { text: string; at: number } | null = null;
  const rememberThought = (spec: SpeakSpec, reason: string | undefined): void => {
    if (spec.kind !== 'say') return;
    if (!shouldRecordThought(spec.priority, reason)) return;
    const text = spec.text.trim();
    if (text === '') return;
    const nowMs = Date.now();
    if (isDuplicateThought(lastThought, text, nowMs)) return;
    lastThought = { text, at: nowMs };
    const store = sessionRef;
    if (store === null) return;
    void store.append({ kind: 'thought', text, at: nowMs }).catch(() => {});
    noteSpeak(`thought reason=${reason} chars=${Array.from(text).length}`);
  };
  /**
   * 没轮到的过期句子攒在这儿，并进下一句（哥哥 11-15 23:16：超时把信息带进下一句话）。
   * 【11-26 模块化第一步】这段纯状态搬去 `say/carry.ts`，这里只留两个薄函数给调用点用。
   */
  const speakCarry = createSpeakCarry(undefined, (chars) => noteVoiceIssue('carry chars=' + String(chars)));
  const carrySpeak = (text: string): void => speakCarry.add(text);
  const takeSpeakCarry = (): string => speakCarry.take();

  /**
   * 说话仲裁中心（模块化第 51 步）：五条出声路径全部归到 `say/center.ts` ——
   * 造 spec / 入队 / 开念 / 保底闸 / 打断都在那边；排队状态机在 `say/pump.ts`。
   * 宿主只提供「本事」：念（say/loop.ts）、播（voicePlayback）、写气泡、留痕、进卷。
   */
  const speakCenter = createSpeakCenter({
    epoch: () => epoch,
    bump: () => {
      epoch += 1;
      return epoch;
    },
    expireMs: () => voiceStaleMs(),
    queueMax: () => mouthQueueMax(),
    earMuted: () => earMuted(),
    takeCarry: takeSpeakCarry,
    carry: carrySpeak,
    drop: (spec, outcome, reason) => {
      rememberThought(spec, outcome.message ?? reason);
    },
    textJob: (spec, myEpoch) => runSpeakText(spec, myEpoch),
    stopLoud: () => {
      stopLoud(false);
    },
    markEnd: () => {
      markSpeakEnd();
    },
    play: (audio, mime, onStart, atEpoch) => playAudio(audio, mime, onStart, atEpoch),
    writeBubble: (petId, source, bubble) => {
      writeSayBubble(petId, source, bubble);
    },
    clearBubble: (petId, source) => {
      clearSayBubble(petId, source);
    },
    noteBubble: (line) => {
      noteBubble(line);
    },
    audioMs: (audio) => audioDurationMs(audio),
    tailMs: VOICE_TAIL_MS,
    roll: () => {
      void sessionRef?.rollIfNeeded().catch(() => undefined);
    },
    issue: (line) => {
      noteVoiceIssue(line);
    },
    note: (line) => {
      noteSpeak(line);
    },
  });
  /** 有没有一条正在念（同一时刻只许一条） */
  const speakBusy = (): boolean => speakCenter.busy();
  /** 说一句（对话 / 陪伴 / 一眼看 / 碎碎念共用）：排队，不叠音；气泡跟着语音走 */
  const centerSay = speakCenter.say;
  /** 播一段已经合成好的音频（桥的 say-loud 走这里）：默认 urgent，先掐掉正在念的 */
  const centerPlayClip = speakCenter.playClip;
  /** 立刻闭嘴 + 清空队列（手动动作 / 卡死 / 退出） */
  const centerInterrupt = speakCenter.interrupt;



  /**
   * 说一句（对话 / 看一眼 / 陪伴共用）：排队，不叠音；气泡跟着语音走（时长 = 音频 + 尾巴）。
   * 【汐儿 · 11-15】现在只是 centerSay 的薄封装，名字保留是因为调用点太多（20 多处）。
   */
  const sayWithVoice = async (
    petId: string,
    text: string,
    image?: string,
    priority: SpeakPriority = 'normal',
  ): Promise<void> => {
    if (text.trim() === '') return;
    await centerSay({
      text,
      ...(image === undefined ? {} : { image }),
      priority,
      source: 'chat',
      petId,
      replacePrefix: priority === 'high' ? '' : 'chat:',
    });
  };


  /**
   * 提示层（哥哥 11-16 m21310）：独立通道，不占说话气泡。
   * - task：后台正在做的事，做完才消失（【在看】【在听】【在想】）
   * - event：转瞬即逝的状态，几秒自己走（【陪伴：切换为全屏】）
   * 多件事一行一个，渲染层实时增减。
   */
  /** 副气泡的槽位账本：同一 id 后写覆盖前写，旧租约收不掉新灯。 */
  const hintBoard = createHintBoard();
  /** 提示气泡的位置偏移与字号（设置页拖预览 / 滑杆写进配置，这里读出来跟着每帧带下去）。 */
  /** 小气泡默认位置（哥哥 11-17 定的标准档）：脑袋右边一点点，和本机现用值一致 */
  const HINT_DEFAULT_X = -79;
  const HINT_DEFAULT_Y = -7;
  const hintStyle = (): { x: number; y: number; size: number } => {
    const conf = findPetInstance(readAllConfig(configPaths), 'main')?.conf;
    const raw = (conf?.hint ?? {}) as { x?: unknown; y?: unknown; size?: unknown };
    const num = (value: unknown, fallback: number, lo: number, hi: number): number => {
      const n = Number(value);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;
    };
    // 默认位置（哥哥 11-17 m26607）：「以我现在这个为标准，刚好在脑袋右边一点点」→ -79 / -7
    return { x: num(raw.x, HINT_DEFAULT_X, -400, 400), y: num(raw.y, HINT_DEFAULT_Y, -400, 400), size: num(raw.size, 15, 10, 22) };
  };
  const flushHint = (): void => {
    hintBoard.prune(Date.now());
    // 【11-18】最多 4 行；挤爆时先丢 status（toast），再丢 watch，最后才动 say（文档 9.9）
    const HINT_RANK: Record<string, number> = { status: 0, watch: 1, say: 2 };
    const items = hintBoard.list()
      .sort((a, b) => {
        const ka = a.kind === 'task' ? 0 : 1;
        const kb = b.kind === 'task' ? 0 : 1;
        if (ka !== kb) return ka - kb;
        const ra = HINT_RANK[a.id] ?? 3;
        const rb = HINT_RANK[b.id] ?? 3;
        if (ra !== rb) return ra - rb;
        return a.at - b.at;
      })
      .slice(0, 4)
      .map((item) => ({ id: item.id, text: item.text, kind: item.kind, at: item.at }));
    // 【汐儿 · 11-16 m21833】位置和字号跟着一起写：渲染层只管照着摆，不自己读配置。
    const style = hintStyle();
    try {
      state.writePet('main', 'hint', { items, offset: { x: style.x, y: style.y }, size: style.size });
    } catch {
      /* 提示写不进去不影响主流程 */
    }
  };
  /** 收一条提示；给了租约时只有它仍是当前那条才收（旧定时器不能删新灯）。 */
  const clearHint = (id: string, token?: object): void => {
    if (hintBoard.clear(id, token)) flushHint();
  };
  /** 起一条提示；同 id 会就地更新，并返回这次写入的租约。 */
  const pushHint = (id: string, text: string, kind: 'task' | 'event' = 'task', ttlMs = 0): object => {
    const token = hintBoard.set(id, text, kind, ttlMs, Date.now());
    flushHint();
    if (ttlMs > 0) {
      const timer = setTimeout(() => {
        if (hintBoard.clear(id, token)) flushHint();
      }, ttlMs);
      timer.unref?.();
    }
    return token;
  };
  /**
   * 【汐儿 · 11-17】灯的自愈（文档 9.14 缺口②）：`listen` 60 秒、其余任务灯 90 秒没人续就自动收，
   * 并记一行 `lamp-timeout`。模块崩了、心跳断了，副气泡不会永远挂着骗人。
   */
  const LAMP_TTL_MS: Readonly<Record<string, number>> = {
    listen: 60_000,
    ear: 60_000,
    think: 90_000,
    // 【在看】这盏（watch）也归这里兜：只有它一条，「陪伴取帧 / 一眼看」共用同一个 id。
    watch: 90_000,
    say: 90_000,
  };
  const lampTimer = setInterval(() => {
    const nowMs = Date.now();
    for (const item of hintBoard.list()) {
      const ttl = LAMP_TTL_MS[item.id];
      if (ttl === undefined || item.kind !== 'task') continue;
      if (nowMs - item.at <= ttl) continue;
      if (hintBoard.clear(item.id, item.token)) {
        flushHint();
        noteBubble(`lamp-timeout id=${item.id} age=${nowMs - item.at}ms`);
      }
    }
  }, 30_000);
  lampTimer.unref?.();

  const dropHint = (id: string): void => {
    clearHint(id);
  };
  /**
   * 【在看】只有一盏，但点灯的路不止一条（手动一眼看 / 陪伴 / 看护取帧 / 按住截图）。
   * 每次点灯拿一枚新租约；旧路上来收灯时带的是旧 token，收不掉新灯。
   */
  const watchOn = (ttlMs = 0): object => pushHint('watch', '【在看】', 'task', ttlMs);
  const watchOff = (token?: object): void => {
    clearHint('watch', token);
  };
  /** 状态气泡（看一眼/识图这类）：走提示层，不盖说话气泡 */
  const centerHint = async (text: string, duration = 15_000): Promise<void> => {
    pushHint('status', text, 'event', Math.max(1_000, duration));
  };

  /** 最近三句「说一句」说的话（去重用） */
  const recentSays: string[] = [];
  /**
   * 【11-18 待办第 4 条】说一句不再随机抽台词：读卷 + 看时辰，让模型随口一句。
   * 8 秒抢不到就回落到按时辰挑的兜底台词——点了菜单必须出声，不能干等。
   */
  const sayOnceText = async (): Promise<string> => {
    const nowMs = Date.now();
    const found = findPetInstance(readAllConfig(configPaths), 'main');
    if (found) {
      try {
        // 【11-20 m34508】说一句也带记忆块：摘要 / 最近 12 条 / 想说没说 / 记着的事 / 记忆怎么用。
        // 卷的内容全交给 memoryBlockFor，sayOncePrompt 只留「点了一下说一句」的指令和去重——
        // 两边都给的话，摘要和最近几句会在 system 和 prompt 里各出现一次，模型容易当成两件事说。
        const prompt = sayOncePrompt({ nowMs, summary: '', recent: [], recentSaid: recentSays });
        const live = await liveContext();
        const memory = await memoryBlockFor('说一句');
        const system = composeSaySystem({
          persona: petSystemPrompt(found),
          memory,
          reason: reasonBlock({ kind: 'say', idleMs: lastIdleMs }),
          context: contextBlock(live.line),
        });
        notePrompt('say', system);
        const ask = usesOwnModel(found.conf)
          ? generateChatViaGateway(gatewayFor(found.conf), system, [], prompt, [], 8_000)
          : generateChat(ctx, system, [], prompt, [], configuredModel(found.conf, 'chatModel'));
        const timeout = new Promise<null>((resolve) => {
          const timer = setTimeout(() => resolve(null), 8_000);
          timer.unref?.();
        });
        const result = await Promise.race([ask, timeout]);
        noteUsage('say', result);
        if (result !== null && result.ok) {
          const said = tidySayOnce(result.text);
          if (said !== '' && !recentSays.includes(said)) return said;
        }
      } catch {
        /* 模型这条不通就走兜底，菜单点一下不能因为模型挂了没反应 */
      }
    }
    return pickFallback(nowMs, recentSays);
  };
  /** 说一句：用配好的嗓子出声 + 同时冒气泡（点菜单的即时反馈）——走仲裁，urgent */
  const speakOnce = async (): Promise<{ ok: boolean; message?: string }> => {
    const voice = servicesProvider('main').voice.available();
    if (!voice.ready) return { ok: false, message: `声音后端没配好：${voice.reason?.message ?? '未知原因'}` };
    const text = await sayOnceText();
    recentSays.push(text);
    while (recentSays.length > 3) recentSays.shift();
    const outcome = await centerSay({ text, priority: 'urgent', source: 'companion', petId: 'main', fallbackMs: 8_000 });
    return outcome.ok ? { ok: true } : { ok: false, message: outcome.message ?? '这句没念出来' };
  };

  /** 右键菜单里那批「调一下配置」的实现搬去 ./menu/tweaks（模块化第 20 步）；这里只留接线。 */
  const tweakDeps: TweakDeps = {
    readUser: () => readUserConfig(configPaths),
    userFile: () => configPaths.userFile,
    writeText: (file, text, encoding) => writeFileSync(file, text, encoding),
    invalidate: () => invalidateConfigCache(),
    whisperPoolFile: () => whisperPoolFile,
    exists: (file) => existsSync(file),
    mkdir: (dir, opts) => mkdirSync(dir, opts),
    userRoot: () => userRoot,
    launch: (target) => {
      spawn('cmd.exe', ['/c', 'start', '', target], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    },
    tray: () => ctx.standalonePetTray as { settingsUrl?: () => string } | undefined,
    readMerged: () => readAllConfig(configPaths),
    debug: (message) => debugTrace(message),
  };
  const updateUserConfig = (mutate: (raw: Record<string, unknown>) => void): void => tweaks.updateUserConfig(tweakDeps, mutate);
  const setWhisperEnabled = (enabled: boolean): void => tweaks.setWhisperEnabled(tweakDeps, enabled);
  const setLyricEnabled = (enabled: boolean): void => tweaks.setLyricEnabled(tweakDeps, enabled);
  const setWhisperInterval = (seconds: number): void => tweaks.setWhisperInterval(tweakDeps, seconds);
  const openWhisperPool = (): { ok: boolean; message?: string } => tweaks.openWhisperPool(tweakDeps);
  const openWhisperIntervalWindow = (): { ok: boolean; message?: string } => tweaks.openWhisperIntervalWindow(tweakDeps);
  const openCompanionIntervalWindow = (): { ok: boolean; message?: string } => tweaks.openCompanionIntervalWindow(tweakDeps);
  const writeHotkeysFile = (): void => tweaks.writeHotkeysFile(tweakDeps);
  const setVoicePick = (next: VoicePick): { ok: boolean; message?: string } => tweaks.setVoicePick(tweakDeps, next);
  const cycleVoicePick = (): { ok: boolean; message?: string } => tweaks.cycleVoicePick(tweakDeps);
  const setBackend = (capability: 'tts' | 'vision', next: BackendWord): { ok: boolean; message?: string } =>
    tweaks.setBackend(tweakDeps, capability, next);
  const cycleBackend = (capability: 'tts' | 'vision'): { ok: boolean; message?: string } => tweaks.cycleBackend(tweakDeps, capability);


  // 右键菜单的动作分发搬去 ./menu/actions（模块化第 24 步）；判定与副作用仍在宿主，这里只接线。
  // 全部写成箭头：这些函数/变量有的在本行之后才初始化，建对象时不能求值（TDZ）。
  const menuActionDeps: MenuActionDeps = {
    featureAction: async (label) => (await features.runMenu(label)) ?? null,
    noteCommand: (source, text) => noteCommand(source as 'menu' | 'hotkey' | 'bridge', text),
    lookOnce: () => lookOnce(),
    bumpLook: () => {
      lookCount += 1;
    },
    refreshPetMenu: () => refreshPetMenu(),
    updateUserConfig: (mutate) => updateUserConfig(mutate),
    mainConf: () => (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>,
    companion: () => companionRunner.handle(),
    companionIntervalMs: () => companionRunner.intervalMs(),
    configuredCompanionMs: () => configuredCompanionMs(),
    lyricAgent: () => lyricAgent,
    watchRunning: () => watchRunning(),
    watchPace: () => watchPace,
    watchSpeakEnabled: () => watchSpeakEnabled(),
    watchMode: () => watchMode(),
    openCompanionIntervalWindow: () => openCompanionIntervalWindow(),
    startCompanion: (intervalMs) => startCompanion(intervalMs),
    stopCompanion: () => stopCompanion(),
    startWatch: (pace) => startWatch(pace),
    stopWatch: () => stopWatch(),
    voiceSpeakOn: () => voiceSpeakOn(),
    voiceVolume: () => voiceVolume(),
    shotsDir: () => layout.shots,
    searchEnabled: () => searchEnabled(),
    searchSource: () => searchSource(),
    earResident: () => earResident(),
    startLyric: () => startLyric(),
    stopLyric: () => stopLyric(),
    setLyricEnabled: (enabled) => setLyricEnabled(enabled),
    cycleVoicePick: () => cycleVoicePick(),
    cycleBackend: (capability) => cycleBackend(capability),
    setVoicePick: (next) => setVoicePick(next),
    setBackend: (capability, next) => setBackend(capability, next),
    setWhisperEnabled: (enabled) => setWhisperEnabled(enabled),
    setWhisperInterval: (seconds) => setWhisperInterval(seconds),
    openWhisperPool: () => openWhisperPool(),
    openWhisperIntervalWindow: () => openWhisperIntervalWindow(),
    speakOnce: () => speakOnce(),
    refreshDshBridge: () => refreshDshBridge(),
    setDshBridgeConfig: (url, patch) => setDshBridgeConfig(url, patch),
    fetchDshBridgeState: (url) => fetchDshBridgeState(url),
    setDshBridge: (state) => {
      dshBridge = state;
    },
    // 现取：这里的对象在启动时就建好了，那时 dshBridgeUrl 还是空串（11-26 的「DSH 没响应」就是它）
    dshBridgeUrl: () => dshBridgeUrl,
    installBridgeToDsh: () => installBridgeToDsh(),
    pushHint: (id, text, kind, ttlMs) => pushHint(id, text, kind, ttlMs),
  };
  const runPetMenuAction = async (label: string): Promise<void> => menu.runMenuAction(menuActionDeps, label);

  /** 上一次推给 S 的标签串：一样就不重写（否则每拍都推 counter，前端白白重拉配置） */
  /** 手动点「看一眼」累计次数（进程内；菜单状态行里显示「看过 N 次」用） */
  let lookCount = 0;
  /**
   * 气泡的「谁最新」序号（哥哥 10-31 报的问题：气泡抢着冒，新的被旧的盖住）。
   *
   * 起因：气泡现在**等语音开始才写**（合成 + 播放器启动有几百毫秒），于是同一时刻
   * 两句话各自排着自己的定时器——先发的合成慢，后发的先冒，等先发的那个到点，
   * 反手把新的盖掉，看起来就是「冒完马上被换成上一句」。
   *
   * 规矩（11-15 起由仲裁中心的 `epoch` 统一管）：每次想说话先推一代；真要写叶子时再核对代数，
   * 不是最新就闭嘴。这样慢的那句自动让位，新的一定盖旧的。
   */
  /**
   * 两句之间要真有 SAY_GAP_MS 的**空隙**（哥哥 11-01：「一个一个冒，并设置好语音间隔」）。
   *
   * 起算点是「上一句**念完**的时刻」（`markSpeakEnd`），不是起念时刻——
   * 拿起念时刻算的话，音频本身比 1 秒长，下一句就会紧接着贴上来，间隔形同虚设（实测过）。
   */
  let lastSpeakEndAt = 0;
  const waitSpeakGap = async (): Promise<void> => {
    const wait = voiceGapMs() - (Date.now() - lastSpeakEndAt);
    if (wait > 0) await new Promise<void>((resolve) => setTimeout(resolve, wait));
  };
  /** 一句念完了：记下来，下一句要等够间隔才能开口 */
  const markSpeakEnd = (): void => {
    lastSpeakEndAt = Date.now();
  };
  /** 按当下运行态重注册菜单（整体覆盖），并把快照推进 S 让壳下一拍就重拼 */
  /** 菜单要读的那只宠物（main）的 conf / pet：每次现读配置，点完菜单改的值下一拍就反映 */
  const menuPet = (): { conf: Record<string, unknown>; pet: Record<string, unknown> } => {
    const found = findPetInstance(readAllConfig(configPaths), 'main');
    return {
      conf: (found?.conf ?? {}) as Record<string, unknown>,
      pet: (found?.pet ?? {}) as Record<string, unknown>,
    };
  };
  /** 菜单刷新：拼标签 → 变了才重注册 → 写 S（签名去重 / 注册失败 / owner 被清后的自救都在模块里） */
  const petMenu = createMenuRefresh({
    companionRunning: () => companionRunner.running(),
    companionIntervalMs: () =>
      companionRunner.intervalMs() > 0 ? companionRunner.intervalMs() : configuredCompanionMs(),
    lyricRunning: () => lyricAgent !== null,
    earResident: () => earResident(),
    searchEnabled: () => searchEnabled(),
    searchKind: () => searchSource().kind,
    // 状态那一层的「嗓子 / 眼睛」显示当前后端（关 / 本地 / 云），读的是同一条 model 配置
    vision: () => backendWordOf(parseModelConfig(menuPet().conf.model).vision),
    voice: () => backendWordOf(parseModelConfig(menuPet().conf.model).tts),
    // 【汐儿 · 11-17 m26051】嗓子按四块显示（模型直连 / 本地 TTS / Windows / Edge）
    voicePick: () => pickOf(menuPet().conf, parseModelConfig(menuPet().conf.model).tts),
    // 「说」层：出不出声（全局）+ 当前音量
    speakEnabled: () => voiceSpeakOn(),
    voiceVolume: () => voiceVolume(),
    // 可选功能自己挂的菜单（功能没在跑时它是空数组）
    featureMenu: () => features.menuLabels(),
    // 状态行（一级菜单那句「陪伴 · 1 分钟 · 看过 3 次」）要真实计数：
    // ticks 是陪伴自己看的次数，lookCount 是手动点「看一眼」的次数。
    companionTicks: () => companionRunner.ticks(),
    // 看护：状态层那条显示「开 / 关」，明细层打 ✓
    watch: () => ({ running: watchRunning(), pace: watchPaceNow(), speak: voiceSpeakOn(), mode: watchMode() }),
    lookCount: () => lookCount,
    whisperEnabled: () => menuPet().pet.whisperEnabled === true,
    // 这里**不能**调 whisperPeriodSec：它在下面才定义（const，TDZ），
    // 初始化时调会抛「Cannot access before initialization」，整个菜单 effect 被跳过 → 右键只剩「更多」。
    whisperIntervalSecRaw: () =>
      (menuPet().conf.eventsRefreshSec as Record<string, unknown> | undefined)?.whisper,
    bridge: () => ({
      available: dshBridge.available,
      enabled: dshBridge.enabled,
      wanted: dshBridgeWanted,
      title:
        dshBridgeUrl === ''
          ? '没连上'
          : dshBridge.title.length > 12
            ? `${dshBridge.title.slice(0, 12)}…`
            : dshBridge.title,
      // 选会话不塞菜单了（会话一多翻不动），这里只给当前接的是谁
      selectedTitle: (() => {
        const hit = dshBridge.sessions.find((item) => item.id === dshBridge.sessionId);
        return hit ? dshSessionLabel(hit) : '';
      })(),
    }),
    register: (labels) => menuRegistry.register({ owner: PET_MENU_OWNER, labels }),
    writeSnapshot: () => state.writeSection('menu', { items: menuRegistry.snapshot() }),
    warn: (line) => console.warn(line),
  });
  refreshPetMenu = petMenu.refresh;
  // 注册一次（宿主起来就有菜单）+ 消费点击；轮询那条链搬去 ./menu/poll（模块化第 56 步）。
  const menuPoller = createMenuPoller({
    owner: PET_MENU_OWNER,
    waitMaxMs: MENU_WAIT_MAX_MS,
    poll: (owner, wait) => menuRegistry.poll(owner, wait),
    clear: (owner) => menuRegistry.clear(owner),
    forget: () => petMenu.forget(),
    refresh: () => refreshPetMenu(),
    action: (label) => runPetMenuAction(label),
    onFail: (label, message) => {
      noteLog('mouth.log', 'menu', `action-failed ${label.slice(0, 24)} ${message.slice(0, 120)}`);
      const action = parsePetMenuLabel(label);
      const text = action
        ? petMenuFeedback(action, { ok: false, message: `这一下没做成：${message.slice(0, 40)}` })
        : '这一下没做成';
      pushHint('menu', text, 'event', 3_500);
      refreshPetMenu();
    },
    warn: (line) => console.warn(line),
  });
  ctx.effect(() => menuPoller.start());
  // 歌词默认开：重启后不再自己关（哥哥 11-02）。配置里 lyric.enabled === false 时尊重关。
  ctx.effect(() => {
    const bootConf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
    const bootLyric = (bootConf.lyric ?? {}) as Record<string, unknown>;
    if (bootLyric.enabled === false) return () => {};
    const started = startLyric();
    if (started.ok) refreshPetMenu();
    else console.log('[lyric] 开机没起来：' + started.message);
    return () => {};
  });
  // 「接入 DSH」：初始化读一次发现文件，之后每 20 秒问一次桥（桥那边每次收到请求/改配置都会重写发现文件）。
  // 桥心跳 / 调参热更新 / 陪伴自恢复 / 落盘清理四只 timer 搬去 ./core/boot（模块化第 56 步）。
  const bootTimers = createBootTimers({
    bridgeTick: () => {
      // 失败一律吞掉：桥没起 / 请求被中止 / 配置读不到时这里 reject 是**常态**，
      // 不接住就是 unhandledRejection（源码形态下会让整份测试文件判红，宿主也可能被带崩）。
      void refreshDshBridge()
        .then(() => refreshPetMenu())
        .catch(() => {});
    },
    tuneTick: () => {
      // 调参热更新（哥哥 11-10 m18312）：设置页保存后 5 秒内生效，不用重启身体。
      // 只在陪伴开着时同步，省得每 5 秒读一次配置——反正关着的时候没有帧要打分。
      if (watch && watch.status().running) watch.setTuning(watchTuning());
    },
    autoTick: () => {
      // 陪伴自恢复：上次是开着关掉的，就自己接着看。等眼睛就绪，最多试 12 次 × 5 秒。
      const conf = (findPetInstance(readAllConfig(configPaths), 'main')?.conf ?? {}) as Record<string, unknown>;
      const watchConf = (conf.watch ?? {}) as Record<string, unknown>;
      if (watchConf.autoStart !== true || watchRunning()) return 'stop';
      if (!servicesProvider('main').eyes.available().ready) return 'retry';
      const saved = watchConf.pace;
      const started = startWatch(saved === 'calm' || saved === 'normal' || saved === 'dense' ? saved : undefined);
      if (!started.ok) return 'retry';
      console.log('[watch] 开机自己接着陪（上次是开着的）');
      refreshPetMenu();
      return 'started';
    },
    cleanups: () => [
      // 【汐儿 · 11-11 m20008】字幕、剧情梗概都落盘，定期删掉过期的（哥哥：记得定时删除）
      () => storyCache.cleanup().then((removed) => {
        if (removed > 0) console.log('[剧情] 清掉过期文件 ' + String(removed) + ' 个');
      }),
      // 陪伴笔记（每日 jsonl）：保留 30 天 / 总量 20MB。以前完全不删，开着陪伴就一直涨。
      () => pruneDir(watchLogDir, {
        now: Date.now(),
        keepDays: 30,
        maxBytes: 20 * 1024 * 1024,
        ext: '.jsonl',
        log: (line) => console.log(line),
      }),
      // 屏幕流水也按 30 天 / 20MB 收（文档 5「落盘」）
      () => pruneDir(screensDir, {
        now: Date.now(),
        keepDays: 30,
        maxBytes: 20 * 1024 * 1024,
        ext: '.jsonl',
        log: (line) => console.log(line),
      }),
    ],
    log: (line) => console.log(line),
  });
  ctx.effect(() => bootTimers.start());
  // 系统通知帧：host 监听 DSH 宿主事件生成通知帧（帧契约与 shared/notify.ts 一致），写进 S 的
  // sections.notify，浏览器 1s 轮询 /state 后弹 toast。
  // 背景：DSH 0.1.5 删除浏览器侧 api.events.mux/host 事件流，改为 host 转发通道——
  // 不依赖 DSH 版本间变化的事件 API。
  // **单槽**（后到覆盖先到）：同一秒来多条只弹最后一条。这是有意的取舍——1 秒内连弹多个系统通知
  // 本身没有意义（反而更烦），所以不再带 seq / 增量帧队列（改造前的 frames 数组机制已删）。
  const pushNotifyFrame = (frame: HostNotifyFrame): void => {
    state.writeSection('notify', frame);
  };
  /** 终态（success/error）展示窗口定时器：约 60s 后清掉该会话条目，陈旧完成态不再浮上来（Bug 2/3） */
  const terminalTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const TERMINAL_KEEP_MS = 60 * 1000;
  /** 取消某会话待执行的终态清理：会话已回到非终态，那次清理到点后既不清理也不重排，留着只会误导 */
  const cancelTerminalCleanup = (sessionId: string): void => {
    const t = terminalTimers.get(sessionId);
    if (t === undefined) return;
    clearTimeout(t);
    terminalTimers.delete(sessionId);
  };
  /** 排一个终态清理定时器（每会话一个，已排则跳过） */
  const scheduleTerminalCleanup = (sessionId: string): void => {
    if (terminalTimers.has(sessionId)) return;
    const t = setTimeout(() => {
      terminalTimers.delete(sessionId);
      const sessionState = workStatus.stateOf(sessionId);
      if (sessionState === 'success' || sessionState === 'error') {
        workStatus.clear(sessionId); // 条目连同它的任务详情文案一起消失，不残留到后续活动
        workStatusWatcher.forget(sessionId);
        publishWorkStatus(); // 清完要写 S：否则前端一直挂着那条陈旧完成态
      }
    }, TERMINAL_KEEP_MS);
    terminalTimers.set(sessionId, t);
  };
  // 通知活动门（issue #114）：「对话完成」不立刻弹，先挂起，到点确认这条会话确实没活了再弹
  // （在跑的下属子代理 / 团队成员、后台任务、活跃提醒任一非空 → 丢弃这一帧）。
  //
  // 为什么必须延迟而不是同步查：`workspace/session-activity` 的 turn 族读的是**活 Agent 的
  // status**，而 turn/end 是在回合体的 finally 里追加的——同步那一刻它自己还是 running，判据必然
  // 非空，照「任一非空就不弹」写会把每一条通知都吞掉（详见 notify-events.ts 的 hasBlockingActivity）。
  // 延迟同时让「成员刚变 idle、Lead 下一秒 send_message 又把它唤醒」的窗口过去（队友邮箱是入队后
  // 立刻投递、空闲目标会起一轮）。
  //
  // 判据不可用（宿主没组合 workspace、standalone 伪 ctx 没有 waterfall、调用抛错、返回值形状不对）
  // → 一律放行：宁可多弹一条，也不能让通知被一次宿主变更整体打哑。
  const NOTIFY_ACTIVITY_DELAY_MS = 1500;
  /** 每会话一个待查定时器（同会话连续收尾只保留最后一次：后到覆盖先到，与单槽帧同语义） */
  const notifyActivityTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** waterfall 只用到签名本身：DSH 未导出该事件的请求/响应类型，这里宽松声明（与 ctx 同为 any 的现状一致） */
  type Waterfall = (name: string, request: unknown, next: () => Promise<unknown[]>) => Promise<unknown>;
  /** 这条会话是否还有在跑的活；判据不可用一律 false＝放行 */
  const sessionHasRunningWork = async (sessionId: string): Promise<boolean> => {
    const waterfall = (ctx as { waterfall?: Waterfall }).waterfall;
    if (typeof waterfall !== 'function') return false;
    try {
      const activity = await waterfall.call(ctx, 'workspace/session-activity', { sessionId }, () =>
        Promise.resolve([]),
      );
      return hasBlockingActivity(activity);
    } catch {
      return false; // 查询失败不阻塞通知（与「判据不可用时放行」同一策略）
    }
  };
  /** 排一个活动门定时器：到点确认空闲才推这一帧 */
  const scheduleCompletionNotify = (sessionId: string, event: unknown): void => {
    const prev = notifyActivityTimers.get(sessionId);
    if (prev !== undefined) clearTimeout(prev);
    notifyActivityTimers.set(
      sessionId,
      setTimeout(() => {
        notifyActivityTimers.delete(sessionId);
        void (async () => {
          if (await sessionHasRunningWork(sessionId)) return; // 还有活：等真正的收尾轮再弹
          const frame = reduceNotifyFrame(event as Parameters<typeof reduceNotifyFrame>[0]);
          // 这条延迟路径（活动门等 1.5s 确认没活了才推的「对话完成」）最常被点，同样要带会话 id
          if (frame) pushNotifyFrame(withSessionId(frame, sessionId));
        })();
      }, NOTIFY_ACTIVITY_DELAY_MS),
    );
  };
  // 命令「当前桌宠」（/pet 选择、/chat 使用）：全局单值不分会话；进程内内存，重启回默认第一只
  let activePetId = '';
  // 碎碎念周期调度的「上次生成时刻」（按宠物）：调度拍据此判断到没到点。
  // 改造前这份节流靠 whisperCache（缓存 + ts 比较），现在"该不该生成"由调度侧决定、
  // "生成结果"直接写 S——多端共享同一句由 S 天然保证，不再需要第二份缓存。
  const lastWhisperAt = new Map<string, number>();

  // 【本鱼改造 · 短期记忆 10-30】记忆改成「当天回声」：只留今天真正调过模型的对话（chat / companion
  // 两条线分开记），一天一个 JSON（$DSH_HOME/dsh-pet/memory/YYYY-MM-DD.json，见 ./core/memory-store）。
  // 旧的 `memory.json`（跨天累积的那份）**不再读写**：文件留原地不动，但里面的历史从此不参与上下文——
  // 哥哥要的就是「桌宠不要长期记忆」，历史想留着自己翻文件。
  const memoryStore: MemoryStore = createMemoryStore({ dir: join(userRoot, 'memory') });
  // 屏幕流水目录 `screensDir` 声明在 apply 开头（同文件「为什么声明在这里」）：
  // 这边注册的定时器一执行就会用到它，写在这儿会撞 TDZ。
  // 【汐儿 · 11-17 第 4 批】换卷式上下文：卷满了（5000 字）就归档 + 摘要，旧卷不删。
  const sessionStore = createSessionStore({
    dir: join(userRoot, 'memory'),
    maxChars: contextRollChars,
    summarize: async (prompt) => {
      const found = findPetInstance(readAllConfig(configPaths), 'main');
      if (found === undefined) return '';
      const gateway = gatewayFor(found.conf);
      let out = '';
      for await (const frame of gateway.chat({
        messages: [{ role: 'system', text: '你是摘要器，只按要求输出摘要，不寒暄。' }, { role: 'user', text: prompt }],
        signal: AbortSignal.timeout(20_000),
      })) {
        if (frame.type === 'text' && typeof frame.text === 'string') out += frame.text;
        if (frame.type === 'error') return '';
      }
      return out;
    },
    log: (line) => {
      noteSense(line);
      noteTo('roll', line);
    },
    // 【11-18 第 11 条】换完卷叫她自己记卡片（`by:'pet'`）；包一层箭头，免得踩 TDZ
    remember: (turns) => rememberCards(turns),
  });
  // 「想说没说」记账要用同一个卷（晚绑定，见 rememberThought）
  sessionRef = sessionStore;
  /** 摘长期事实用的那条模型路（自带网关 / 借宿主聊天口），失败回 null（换卷不等它） */
  const extractLongTermFacts = async (prompt: string): Promise<string | null> => {
    const found = findPetInstance(readAllConfig(configPaths), 'main');
    if (found === undefined) return null;
    let out = '';
    try {
      if (usesOwnModel(found.conf)) {
        for await (const frame of gatewayFor(found.conf).chat({
          messages: [
            { role: 'system', text: '你只从对话里摘长期事实，不写评价、不寒暄。' },
            { role: 'user', text: prompt },
          ],
          signal: AbortSignal.timeout(12_000),
        })) {
          if (frame.type === 'text' && typeof frame.text === 'string') out += frame.text;
          if (frame.type === 'error') return null;
        }
      } else {
        // 转给 DSH 的模型时自己没有网关，借宿主的聊天口（11-18 缺口②：这条路原来直接 return，卡片永远是 0 张）
        const result = await generateChat(
          ctx,
          '你只从对话里摘长期事实，不写评价、不寒暄。',
          [],
          prompt,
          [],
          configuredModel(found.conf, 'chatModel'),
        );
        if (result.ok !== true) return null;
        out = result.text;
      }
    } catch {
      return null;
    }
    return out;
  };
  // 长期卡片：他说「记住：…」或者设置页手填的，跨卷常驻。
  // 卡库读写与「换完卷叫她自己记卡片」搬去 ./memory/cards（模块化第 26 步），宿主只留路径与模型路。
  const cardsFile = join(userRoot, 'memory', 'cards.json');
  const cardStore = createCardStore({
    file: cardsFile,
    archiveFile: join(userRoot, 'memory', 'cards-archive.json'),
    extract: extractLongTermFacts,
    note: (line) => noteSense(line),
  });
  const loadCards = cardStore.load;
  const saveCards = cardStore.save;
  const rememberCards = cardStore.remember;

  /** 【刚聊过】最多带几条（哥哥 m33631：整卷 3,443 字把人设挤成零头，越聊越像复读机） */
  const RECENT_TURNS = 12;

  /** 这一段的摘要 + 最近几条 + 挑中的卡片，拼成系统提示词末尾的一块 */
  const memoryBlockFor = async (text: string): Promise<string> => {
    // 【11-20 m33631】只带最近 RECENT_TURNS 条 + 摘要：整卷 3,443 字会把 529 字的人设挤成零头，
    // 她照着旧话复读（「尾巴都打卷了」就是这么来的）。摘要兜住更早的事，条数兜住眼前的连贯。
    const [context, cards] = await Promise.all([sessionStore.context(RECENT_TURNS), loadCards()]);
    const picked = pickCards(cards, text, cardInjectCount());
    if (picked.length > 0) void saveCards(touchCards(cards, picked, Date.now())).catch(() => {});
    const lines: string[] = [];
    // 【11-20 m34441】三种毛病一起治：把背景当他刚说的、硬提旧事、记不清还编。
    if (lines.length === 0) lines.push(MEMORY_USAGE_RULES);
    if (context.summary !== '') lines.push('【上回说到】' + context.summary);
    if (context.turns.length > 0) {
      lines.push(
        '【刚聊过】' +
          context.turns
            .filter((turn) => turn.kind !== 'thought')
            .map((turn) => `${turn.kind === 'said' ? '你' : '他'}：${turn.text}`)
            .join(' / '),
      );
    }
    // 【刚才想说没说】只在 30 分钟内、最多 3 条——让她知道自己刚才有话没说出来
    const thoughts = recentThoughts(context.turns, Date.now());
    if (thoughts.length > 0) {
      lines.push('【刚才想说没说】' + thoughts.join(' / '));
    }
    if (picked.length > 0) {
      lines.push('【记着的事（这些是以前记下的，不是他刚说的）】' + picked.map((card) => card.text).join('；'));
    }
    return lines.length === 0 ? '' : '\n\n' + lines.join('\n');
  };
  // 对话写操作串行队列：read-modify-write 排队执行，防两端同时对话时交错写盘
  let chatQueue: Promise<void> = Promise.resolve();

  /** 对话上下文窗口：**最近 30 分钟**（哥哥 11-09：「上下文窗口改最近 30 分钟，不是轮数」）。
   *  为什么按时间：轮数在"聊两句就停"时太短、在"连问十句"时太长；按时间才像"刚才聊过"。
   *  跨零点只取当天（memory 按天分文件）——够用，先不跨天拼。 */
  const CHAT_WINDOW_MS = 30 * 60 * 1000;

  /** 窗口内的回声 → 生成侧要的 ChatMemoryMessage（role 映射：pet → assistant）。
   *  rounds 只有 /chat 的 GET 调试口还传，传了就在窗口结果上再按轮数截一次。 */
  const recentMessages = async (
    source: 'chat' | 'companion' = 'chat',
    rounds?: number,
  ): Promise<ChatMemoryMessage[]> => {
    const nowMs = Date.now();
    const all = await memoryStore.today(200);
    let turns = all.filter((t) => t.source === source && nowMs - t.at <= CHAT_WINDOW_MS);
    // 【汐儿 · 11-16 夜 m24648】历史里那些「照念屏幕」的旧话不能再喂回去——
    // 她已经念过一轮（验收/气泡/横纹），一读回去就接着念，重启后第一句尤其明显。
    if (source === 'chat') {
      const notes = all
        .filter((t) => t.source === 'watch' && nowMs - t.at <= 10 * 60 * 1000)
        .map((t) => t.text);
      // 【11-26 漏洞 3】只看 watch 记忆不够：真正被照念的是**屏幕流水**（screens/<日>.jsonl 的 note），
      // 而那份流水和 watch 记忆是两条独立的记录——只有屏幕流水、没写 watch 记忆的时候，
      // 回声过滤等于没开。这一句把流水也并进参照集（同一 10 分钟窗口）。
      const screens = await readScreens(screensDir, dayOf(nowMs));
      for (const note of screens) {
        if (nowMs - note.at <= 10 * 60 * 1000 && note.note.trim() !== '') notes.push(note.note);
      }
      if (notes.length > 0) {
        const kept = turns.filter((t) => !(t.role === 'pet' && looksLikeEcho(t.text, notes)));
        if (kept.length !== turns.length) {
          noteBubble(`echo-drop history ${turns.length - kept.length}`);
        }
        turns = kept;
      }
    }
    const mapped = turns.map((t) => ({
      role: t.role === 'pet' ? ('assistant' as const) : ('user' as const),
      content: t.text,
      ts: t.at,
    }));
    return rounds === undefined ? mapped : sliceMemoryRounds(mapped, rounds);
  };

  /** 「刚才在屏幕上看到的」：最近 10 分钟的识图笔记（source='watch'）。
   *  哥哥 11-09 定的是分两层：说出口的话进历史，识图笔记**只做注入**——每十几秒一条流水
   *  直接混进历史，她会变成报菜名。所以这里只拼进 system，绝不写进 messages。 */
  const SIGHT_WINDOW_MS = 10 * 60 * 1000;
  const recentSightBlock = async (nowMs: number = Date.now()): Promise<string> => {
    // 【11-18 待办第 2 条】改读屏幕流水；只取最新 3 条、10 分钟窗口（拼块和文案都在 pipeline/screens.ts）
    const notes = await readScreens(screensDir, dayOf(nowMs));
    if (notes.length === 0) return '';
    // 【11-26 哥哥 m02205】3 条 → 5 条：陪伴那一拍要「知道刚才干了什么」，画面笔记多看两条
    return screenBlock(notes, nowMs, SIGHT_WINDOW_MS, 5);
  };

  /** 把一次读写封进串行队列（同进程内防交错），返回 fn 的结果 */
  const withMemoryLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chatQueue.then(fn, fn);
    chatQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  // ---- 配置消费：唯一入口 readAllConfig（./config）——返回值绝对正确，这里只读字段，零校验 ----

  /** 某宠物的最终人设 system：**实例级** `pets[].whisperPrompt` 优先，没写回落到所属条目
   *  （写在该条目 `pets` 里的实例 → 那个条目；主配置的实例 → `main`）的 whisperPrompt（合并器已填默认）。
   *  拼装本身在 ./persona（纯函数、有单测）：人设正文 + 一句名字声明（name，缺失已按 id）+ 一行时间背景
   *  （日期/星期/时刻/时段/工作日或周末/节日）——碎碎念与对话共用同一份拼装。
   *  时间每次现算（这里传 new Date()），所以拿到的永远是**当前**时刻，不需要额外的刷新机制。
   *
   *  收 `findPetInstance` 的**命中结果**而不是 `(petId, cfg)`：两个调用方都已经解析过了，这里再查一次
   *  只会多出一处"查不到就兜底 main"的不可达分支。 */
  const petSystemPrompt = (found: { conf: Record<string, unknown>; pet: Record<string, unknown> }): string =>
    composeSystemPrompt({
      prompt: petPersona(found.conf, found.pet),
      name: String(found.pet.name ?? ''),
      id: String(found.pet.id ?? ''),
      now: new Date(),
    });

  /** 对话记忆轮数（1 轮 = 1 问 1 答）：该宠物**所属条目**的 chatMemoryRounds（合并器已填默认非负数字）。
   *  同样收**已解析的条目配置**：两个调用方都已经拿到 `findPetInstance` 的结果。 */
  const memoryRounds = (conf: Record<string, unknown>): number => {
    const v = Number(conf.chatMemoryRounds);
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 5;
  };

  /** 碎碎念出一句（实现与坑都在 ./whisper/publish 的文件头）：宿主只递池、嘴的状态与写叶子的手 */
  const publishWhisper = async (petId: string): Promise<WhisperResult> =>
    publishWhisperToSay(
      {
        findPet: (id) => findPetInstance(readAllConfig(configPaths), id) as unknown as WhisperPet | undefined,
        pool: () => readWhisperPool(whisperPoolFile, whisperPoolCache),
        memes: (pet) => memePoolFor(pet.entry, pet.conf),
        speakBusy: () => speakBusy(),
        noteSpeak: (line) => noteSpeak(line),
        bumpEpoch: () => {
          epoch += 1;
        },
        writeSay: (id, data) => {
          const text = typeof data.text === 'string' ? data.text : '';
          if (text.trim() === '') return;
          const image = typeof data.image === 'string' ? data.image : undefined;
          void centerSay({
            text,
            voice: false,
            priority: 'low',
            source: 'mutter',
            petId: id,
            level: 1,
            ...(image === undefined ? {} : { image }),
          });
        },
      },
      petId,
    );

  /** 与某只宠物对话：截取最近记忆 → 生成回复 → 写入记忆 → 把回复写进 S 的 pets.<id>.say。
   *  供 POST /chat（动作端点）与 /chat 命令共用同一条路径（锁内读写，防两端交错写盘）。
   *  配图（chatImageEnabled 开启时）：把表情包清单交给模型按语境选一张，命中池内才随回复写回。
   *  成功**带回回复文本**（与同时写进叶子的那份完全相同）——调用方拿到就不必再拉一拍 /state。 */
  /**
   * 聊天一轮的接线（流程在 `mind/chat.ts`，这里只把宿主的手递过去）。
   *
   * 收话、定级、「记住：…」、记忆锁、桥、模型、搜索、写记忆、出声，全在模块里；
   * 宿主这一层只回答"记忆怎么取""图怎么变成模型能吃的一格""这一轮给模型什么"。
   */
  const chatWithPet = async (
    petId: string,
    text: string,
    opts?: { voice?: boolean },
  ): Promise<ChatOutcome> =>
    withMemoryLock(async () =>
      mindChat(
        {
          touchUser,
          hear: (line) => {
            // 语音进来的这句是哥哥亲手按的：和「看一眼」一样按最高级（哥哥 12-03）
            const heard = opts?.voice === true ? urgentEvent(line) : earEvent(line);
            registry.emitSense(heard);
            return heard;
          },
          rememberFrom: (line) => parseRemember(line),
          saveRemember: (line) => {
            const card = makeCard({ text: line, by: 'user' });
            if (card !== undefined) {
              void loadCards()
                .then((cards) => saveCards([...cards, card]))
                .catch(() => {});
            }
          },
          appendHeard: (line) => {
            void sessionStore.append({ kind: 'heard', text: line }).catch(() => {});
          },
          memoryBlock: (line) => memoryBlockFor(line),
          setEarPhase: (phase) => setEarPhase(phase),
          findPet: (id) => findPetInstance(readAllConfig(configPaths), id) as unknown as ChatPeer | undefined,
          // 只有语音那一轮才吃 Alt+G 的图；打字不抢
          takeHeld: opts?.voice === true ? takeHeld : async () => null,
          sendImageEnabled: () => lookSendImageEnabled(),
          imagePart: async (peer, shot) => {
            const conf = (peer as { conf: Record<string, unknown> }).conf;
            if (ctx.standaloneAi?.isReady?.() === true) {
              // 独立模式（自己填 key）没有宿主附件服务：把图本身（base64）捎过去。
              // 那边问不出模型的 inputModalities，所以不预先拦：接口不收图时 generateChat 会退成纯文字重跑。
              const img = screenImageDataBlock(shot);
              return img.ok ? { ok: true as const, block: img.block } : { ok: false as const, message: img.message };
            }
            const sel = configuredModel(conf, 'chatModel') ?? ctx.agentDefaultModel.currentSelection();
            const sees = await modelSeesImages(ctx, sel.provider, sel.model);
            if (sees === false) return { ok: false as const, message: '这个模型不支持看图，只发描述' };
            const img = await screenImageBlock(ctx, shot);
            return img.ok ? { ok: true as const, block: img.block } : { ok: false as const, message: img.message };
          },
          hint: (line, ms) => pushHint('status', line, 'event', ms),
          dropThink: () => dropHint('think'),
          toBridge: async (line, held) => {
            // 「接入 DSH」开着：这边不生成也不写 pet 记忆，回复由桥在回合结束时送回气泡
            if (dshBridgeUrl === '' || !(dshBridge.enabled || (!dshBridge.available && dshBridgeWanted))) return false;
            // 刚一眼看的那张图还按着：图 + 他这句拼成一条发过去（描述留着当纯文本模型的兜底）
            const merged = chatHandoffText(line, held);
            const sent = await sayToDsh(dshBridgeUrl, merged, held === null ? [] : [held.shot]);
            if (sent) return true;
            // DSH 没开 / 桥插件没响应 → 降级自己答；顺手刷新一次桥状态，菜单和下一轮就知道它掉线了
            dshBridge = await fetchDshBridgeState(dshBridgeUrl);
            pushHint('status', 'DSH 没开，先自己答', 'event', 2_400);
            return false;
          },
          searchOn: () => searchEnabled(),
          system: async (peer, memoryBlock, search) => {
            // 人设：实例级 whisperPrompt 优先，没写回落所属条目（与碎碎念同一拼装）
            // 聊天不看屏幕笔记（哥哥 11-17 m24834）：只带自己的会话上下文 + 卡片
            const live = await liveContext();
            const base = chatSystem({
              persona: petSystemPrompt(peer as ReturnType<typeof findPetInstance> & object),
              memory: memoryBlock,
              reason: reasonBlock({ kind: 'chat', idleMs: lastIdleMs }),
              context: contextBlock(live.line),
              search: false,
            });
            const system = search ? base + '\n\n' + SEARCH_TOOL_HINT : base;
            notePrompt('chat', system);
            return system;
          },
          // 配图：开关关闭 → 空池（指令与解析都不介入，与旧行为逐字一致）；张数上限 0 = 不限制
          pool: (peer) => {
            const { conf, entry } = peer as { conf: Record<string, unknown>; entry: string };
            return conf.chatImageEnabled === true ? limitPool(memePoolFor(entry, conf), Number(conf.chatImageLimit)) : [];
          },
          ask: async (peer, input) => {
            const { conf } = peer as { conf: Record<string, unknown> };
            // 历史 = 最近 30 分钟：对话、看一眼、陪伴说的话共用这一个池（哥哥 11-09：不要隔离开）
            const list = await recentMessages();
            const mine = mind.begin('main', input.level as Level);
            try {
              const result = usesOwnModel(conf)
                ? await generateChatViaGateway(
                    gatewayFor(conf),
                    input.system,
                    list,
                    input.question,
                    input.pool as MemeEntry[],
                    undefined,
                    mine.signal,
                    input.warm,
                    input.shot,
                  )
                : await generateChat(
                    ctx,
                    input.system,
                    list,
                    input.question,
                    input.pool as MemeEntry[],
                    configuredModel(conf, 'chatModel'),
                    input.images as ChatImagePart[],
                  );
              noteUsage('chat', result);
              return result;
            } finally {
              mine.end();
            }
          },
          warmFirst: (line) => warmSynth(line),
          toolCall: (line) => parseToolCall(line),
          search: async (query) => {
            const outcome = await searchRunner.run(query).catch(() => null);
            if (outcome === null) return null;
            logChatSearch(
              `q=${outcome.query} ok=${outcome.ok} reason=${outcome.reason ?? '-'} hits=${outcome.hits} engine=${outcome.engine} cached=${outcome.cached} ms=${outcome.ms}`,
            );
            return { note: outcome.note };
          },
          followSystem: (base, note) => searchFollowSystem(base, note),
          rememberUser: (line) => memoryStore.remember({ role: 'user', text: line, source: 'chat' }),
          rememberPet: (line) => memoryStore.remember({ role: 'pet', text: line, source: 'chat' }),
          sightNotes: async () =>
            (await memoryStore.today(200))
              .filter((t) => t.source === 'watch' && Date.now() - t.at <= 10 * 60 * 1000)
              .map((t) => t.text),
          looksLikeEcho,
          noteBubble,
          say: (id, line, image, level) => {
            // 回复由 runSpeakTextInner 在每句真的开播时逐句写卷，这里不再整段再记一次
            void sayWithVoice(id, line, image, priorityFor(level as Level));
          },
        },
        petId,
        text,
      ),
    );

  /**
   * 当前生效宠物列表 = readAllConfig 成品拍平（main + 文件宠物全部条目；合并器已保证 id 唯一、
   * 字段填满），命令与桌面模式都从这里取。
   */
  const effectivePetList = (): Record<string, unknown>[] => flattenPetList(readAllConfig(configPaths));

  /** 余额刷新周期（秒）：成品 main 条目的 eventsRefreshSec.balance（合并器已填默认；非法兜底 1800） */
  const balancePeriodSec = (cfg: Record<string, Record<string, unknown>>): number => {
    const ers = cfg.main?.eventsRefreshSec as Record<string, unknown> | undefined;
    const n = Number(ers?.balance);
    return Number.isFinite(n) && n > 0 ? n : 1800;
  };

  /** 碎碎念周期（秒）：该宠物**所属条目**的 eventsRefreshSec.whisper（合并器已填默认；非法兜底 60）。
   *  收**已解析的条目配置**：唯一调用方是周期调度，而它的 `petId` 就是从**同一份 cfg** 拍平出来的，
   *  所以这里再查一次只会多出一处"查不到就兜底 main"的不可达分支。 */
  const whisperPeriodSec = (conf: Record<string, unknown>): number => {
    const ers = conf.eventsRefreshSec as Record<string, unknown> | undefined;
    const n = Number(ers?.whisper);
    return Number.isFinite(n) && n > 0 ? n : 60;
  };

  /**
   * 账号身份与余额刷新都搬去 balance/refresh.ts（第 30 步）：这里只递「当前服务商 / 凭证 / 账号服务 / 写到哪」。
   * 语义一字不动：manual 多带一个 manual:true；查询本身抛错落 fetch-error / provider=unknown。
   */
  const balanceDeps: BalanceDeps = {
    packageRoot: PACKAGE_ROOT,
    selection: () => ctx.agentDefaultModel.currentSelection(),
    resolveCredential: async (ref) => {
      const rc = await ctx.credentials.resolve(credentialRef(ref));
      return rc?.value;
    },
    // `deepseek-account`（免费额度 / 平台登录）没有 API Key：凭证是 DSH 账号服务持有的授权记录。
    // 账号服务是**可选**服务（软取，不放进 inject）——没装账号插件时它不在场，回 undefined 由上层报错。
    accountBalance: async (meta) => {
      const account = ctx.get('deepseekAccount', false);
      if (!account) return undefined;
      return account.getBalance(meta) as Promise<unknown>;
    },
    write: (result) => state.writeSection('balance', result),
  };
  const refreshBalance = (manual = false): Promise<void> => refreshBalanceImpl(balanceDeps, manual);

  /** 当前交互桌宠 id：/pet 已选且仍存在 → 该宠物；未选/已失效 → 有效宠物列表第一只（进程内，重启回默认） */
  const resolveActivePetId = (): string => {
    try {
      const eff = effectivePetList();
      if (eff.length === 0) return '';
      if (activePetId && eff.some((p) => String(p.id) === activePetId)) return activePetId;
      return String(eff[0].id);
    } catch {
      return activePetId;
    }
  };

  /** 宠物的显示名（name，缺失回落 id）——命令文案用 */
  const petDisplayName = (pet: Record<string, unknown>): string => {
    const n = String(pet.name ?? '').trim();
    return n || String(pet.id ?? '');
  };

  let hasDesktopPet = false;
  /** 配置里到底有没有宠物（不管 display）——【11-26 哥哥选 A】有这个就拉起壳，托盘才在 */
  let hasAnyPet = false;
  // 以前这里有个「桌面模式曾经开过」的粘性标志（只在本次进程内有效），拿它决定隐藏后要不要留 Helper。
  // 【11-26 哥哥选 A】改成看 hasAnyPet：粘性标志一重启就丢，隐藏后冷启动就再也起不来（没托盘 = 没入口）。
  const refreshDesktop = (): void => {
    hasDesktopPet = false;
    try {
      const pets = effectivePetList();
      hasAnyPet = pets.length > 0;
      hasDesktopPet = pets.some((p) => isDesktopVisible(p.display));
    } catch (e) {
      ctx.logger?.warn?.(`[dsh-pet] 宠物配置非法，桌面模式已跳过：${e instanceof Error ? e.message : String(e)}`);
    }
  };
  refreshDesktop();

  /** 桌面可见宠物列表（[{id,size}]）：透传 Helper 决定创建几个局部窗口（每宠物一个）。 */
  const desktopPetList = (): Array<{ id: string; size: number }> => {
    try {
      return effectivePetList()
        .filter((p) => isDesktopVisible(p.display))
        .map((p) => ({ id: String(p.id), size: Number(p.size) }));
    } catch {
      return [];
    }
  };

  /**
   * 桌面 Helper 的起停（第 49 步搬去 ./desktop/launch）：壳本身、端口就绪重试、Electron 首次下载、
   * 卸载标记都在模块里；这里只把「宠物几只 / 端口 / 环境变量 / 怎么造壳」交出去。
   */
  const helperLauncher = createHelperLauncher({
    hasAnyPet: () => hasAnyPet,
    port: () => (typeof ctx.webServer?.port === 'number' ? ctx.webServer.port : 0),
    siteUrl: (origin) => ctx.connection.authenticatedUrl(origin),
    configUrl: (origin) => `${origin}${ROUTE_PREFIX}/config`,
    openTarget: () => (isDesktopHost() ? 'desktop' : 'site'),
    pets: () => desktopPetList(),
    trayEnv: () => {
      // 独立版才有的托盘两项（「设置」/「退出」）。地址带令牌，**只经环境变量进壳内存**：
      // 不落盘、不进日志、不走 HTTP（与 DSH_PET_SITE_URL 同一条纪律）。
      // 插件模式下这两个 key 根本不存在，壳里对应的菜单项也就不出现。
      if (!ctx.standalonePetTray) return {};
      const tray = ctx.standalonePetTray as {
        settingsUrl: () => string;
        setupUrl?: () => string;
        pythonPath?: () => string;
        token?: () => string;
      };
      // 只有缺 Python / 模型的时候宿主才给地址；配好之后 helper 重启也不会再弹向导。
      const setupUrl = typeof tray.setupUrl === 'function' ? String(tray.setupUrl()) : '';
      const pythonPath = typeof tray.pythonPath === 'function' ? String(tray.pythonPath()).trim() : '';
      return {
        // 设置合成一页后，托盘只认这一个地址（壳里也只留一个「设置…」）。
        // AI_SETTINGS 仍传但指向同一页：老版本壳读它也不会打开一份"第二份配置"。
        DSH_PET_TRAY_SETTINGS: String(tray.settingsUrl()),
        DSH_PET_TRAY_AI_SETTINGS: String(tray.settingsUrl()),
        // 热键从哪读：ear.js 原来写死读插件目录的 companion.json，独立版没有那个文件
        // （等于永远用默认 Alt+T/Alt+G，设置页改了也没处生效）。改指向我们自己的
        // hotkeys.json，由宿主在起壳前按配置写好；ear 每 5 秒重读一次，改了不用重启。
        DSH_PET_EAR_CONFIG: join(userRoot, 'hotkeys.json'),
        // 首次向导：缺 Python / 模型时打开；URL 带令牌，只进壳内存。
        ...(setupUrl !== '' ? { DSH_PET_SETUP_URL: setupUrl } : {}),
        // 设置里选的 Python 解释器要交给 ear.js（它按 DSH_PET_PYTHON 启动听写）。
        ...(pythonPath !== '' ? { DSH_PET_PYTHON: pythonPath } : {}),
        // 令牌：壳里所有写操作的 POST（点菜单/换显示位/退出）都要带 x-dsh-pet-token，
        // 否则被门禁挡成 403——热键「按了没反应」就是这个（键收到了，POST 被吞）。
        // 只进内存：不落盘、不进日志、不回显到任何页面。
        ...(typeof tray.token === 'function' ? { DSH_PET_API_TOKEN: String(tray.token()) } : {}),
      };
    },
    // 壳的管道请求 = HTTP 路由同一份 handlePetRoute（业务逻辑唯一，两端天然一致）
    bridge: async (req) => {
      const result = await handlePetRoute(req.url, req.method, req.body);
      if (result.kind === 'file') {
        // file 分支恒 200（404/400 已由 text 分支表达）
        return { id: req.id, status: 200, contentType: result.contentType, file: result.file };
      }
      if (result.kind === 'text') {
        return { id: req.id, status: result.status, contentType: 'text/plain; charset=utf-8', body: result.body };
      }
      if (result.kind === 'none') {
        // 无需应答：管道侧不传 abort signal，正常到不了这里；保底给个空 204
        return { id: req.id, status: 204, contentType: 'text/plain; charset=utf-8', body: '' };
      }
      return {
        id: req.id,
        status: result.status,
        contentType: 'application/json; charset=utf-8',
        body: JSON.stringify(result.obj),
      };
    },
    spawn: (spawned, logger) =>
      new HelperProcess(
        { electronPath: spawned.electronPath, env: spawned.env, bridgeHandler: spawned.bridgeHandler },
        logger as never,
      ),
    logger: ctx.logger ?? console,
    hasDisplay: () => hasGraphicalDisplay(),
    resolveElectron: () => resolveElectronPath(),
    ensureElectron: () => ensureElectronDownload(),
    defaultElectronExe: () => defaultElectronExe(),
    refreshDesktop: () => refreshDesktop(),
  });
  const startHelper = helperLauncher.start;
  const stopHelper = helperLauncher.stop;
  const syncDesktop = helperLauncher.sync;

  /** 扩展名 → 素材子目录名（webm → webm/，mov → mov/；其余落在动画目录平级放行） */
  const animSubdirFor = (ext: string): string => (ext === '.mov' ? 'mov' : 'webm');

  /** 包内动画素材根：按扩展名取子目录（webm/ 随包发布；mov/ 不存在时为 404 兜底，仅 macOS 自维护）。 */
  const assetRootFor = (ext: string): string => join(PACKAGE_ROOT, 'assets', animSubdirFor(ext));

  /** 用户动画根：按扩展名取子目录（main-animation/webm 或 main-animation/mov）。 */
  const userRootFor = (ext: string): string => join(thumbUserRoot, animSubdirFor(ext));

  /** 单次业务路由(WebServer 注册 → HTTP 落盘 / 桌面 Helper 管道 → scheme 应答,共用同一份实现):
   *  输入只需 rawUrl(/dsh-pet-7340/... + 查询) + method + body 文本;返回 RouteResult(JSON/文本/文件),
   *  消费方各自落盘——业务逻辑只有一份,两端天然一致(硬契约:浏览器/桌面行为严格对齐)。
   *  signal（可选）：调用方断开时**中止挂起等待**（只有 /playback 的 wait 分支会用到）。
   *  管道侧不传——桌面渲染端不查 /playback；HTTP 侧由注册处按 res 的 close 触发。 */
  /** 动作 / 实况路由的接线：把宿主闭包里的门禁与状态交给 ./routes/motion（模块不认宿主内部结构） */
  const motionRoutes: MotionRouteDeps = {
    cfg: () => readAllConfig(configPaths),
    surfaceBlocked: (cfg, petId, params) => surfaceBlocked(cfg, petId, params),
    lockBlocked: (petId, params) => lockBlocked(petId, params),
    requirePet: (params, cfg) => requirePet(params, cfg),
    writePet: (petId, key, data) => state.writePet(petId, key, data),
    createPlayback: (petId, name) => playback.create(petId, name),
    poseGet: (petId) => pose.get(petId),
    poseSet: (petId, snapshot) => pose.set(petId, snapshot),
  };

  /** 投喂 / 气泡 / 占用锁的接线：实现搬去 ./routes/say，宿主只交出「怎么读配置、怎么找宠物、写哪」 */
  const sayRoutes: SayRouteDeps = {
    cfg: () => readAllConfig(configPaths),
    surfaceBlocked: (cfg, petId, params) => surfaceBlocked(cfg, petId, params),
    requirePet: (params, cfg, opts) => requirePet(params, cfg, opts),
    decideBubbleClear: (args) => decideBubbleClear(args),
    clearSayBubble: (petId, source) => clearSayBubble(petId, source),
    say: (input, params) => core.say(input as unknown as Parameters<typeof core.say>[0], params),
    earPhase: () => earPhaseNow(),
    speakBusy: () => speakBusy(),
    lockBlocked: (petId, params) => lockBlocked(petId, params),
    lock,
  };

  /** 说话三条的接线：实现搬去 ./routes/voice，宿主只交出「怎么合、怎么播、怎么记」 */
  const voiceRoutes: VoiceRouteDeps = {
    interrupt: (reason) => centerInterrupt(reason),
    cfg: () => readAllConfig(configPaths),
    findPet: (cfg, petId) => findPetInstance(cfg, petId),
    requirePet: (params, cfg, opts) => requirePet(params, cfg, opts),
    touchUser: () => touchUser(),
    noteCommand: (source, text) => noteCommand(source, text),
    sayLoudLog: (line) => logSayLoud(line),
    services: (petId) => servicesProvider(petId),
    clip: (raw, maxChars) => clipForVoice(raw, maxChars),
    audioMs: (audio) => audioDurationMs(audio),
    voiceTailMs: () => VOICE_TAIL_MS,
    playClip: (req) => centerPlayClip(req),
    // 5.4：桥念出去的话也进当天回声（level 4 = 手动/桥），否则接入 DSH 期间她的话全漏
    rememberSaid: (petId, text) => {
      void memoryStore
        // 不写 kind：memory 读的时候按 source 推（pet → said）；「写会话卷」那处的 kind 字面量
        // 被 pipeline-contract 钉着只能有一处，两件事别混成一个关键字。
        .remember({ role: 'pet', text, source: 'chat', level: 4, at: Date.now() })
        .catch(() => {
          /* 记账失败不影响出声 */
        });
    },
    epoch: () => epoch,
    pickMeme: (petId) => pickMemeImage(petId),
    memeTailDelayMs: () => MEME_TAIL_DELAY_MS,
    serviceErrorCode: (error) => (error instanceof ServiceError ? error.code : 'failed'),
    whisper: (petId) => publishWhisper(petId),
  };

  /** 宠物本体三条的接线：实现搬去 ./routes/pet */
  const petRoutes: PetRouteDeps = {
    touchUser: () => touchUser(),
    speakOnce: () => speakOnce(),
    trayQuit: () => (ctx.standalonePetTray as { quit?: () => void } | undefined)?.quit,
    readMerged: () => readAllConfig(configPaths),
    findLayer: (merged, petId) => {
      const hit = findPetInstance(merged, petId);
      if (!hit) return { ok: false, reason: 'unknown-pet', message: `没有这只桌宠：${petId}` };
      if (hit.entry === 'main') {
        return {
          ok: true,
          hit: { entry: hit.entry, conf: hit.conf as Record<string, unknown> },
          layer: { path: userConfigPath, dir: userRoot, existing: readUserConfig(configPaths) },
        };
      }
      const file = readPetConfigEntry(configPaths, hit.entry);
      if (!file) return { ok: false, reason: 'generate-error', message: `宠物条目配置文件找不到：${hit.entry}` };
      return {
        ok: true,
        hit: { entry: hit.entry, conf: hit.conf as Record<string, unknown> },
        layer: { path: file.path, dir: petConfigDir, existing: file.raw },
      };
    },
    saveLayer: (input, existing) => saveUserConfig(input, existing),
    writeLayer: async (layer, clean) => {
      await mkdir(layer.dir, { recursive: true });
      await writeFile(layer.path, JSON.stringify(clean, null, 2), 'utf8');
    },
    configChanged: () => state.writeSection('config', {}),
    releaseLock: (petId) => lock.release({ petId, force: true }),
    syncDesktop: () => void syncDesktop(),
  };

  /** 窗口与反馈两条读端点的接线：实现搬去 ./routes/window */
  const windowRoutes: WindowRouteDeps = {
    listWindows: (ms) => listWindows(ms) as Promise<WindowEntry[]>,
    watchNotesDir: () => layout.watchNotes,
    readTailLines: (file, count) => readTailLines(file, count),
  };

  /** 自检的接线：实现搬去 ./routes/self-check */
  const selfCheckRoutes: SelfCheckRouteDeps = {
    chatModelReady: () => chatModelReady(),
    standaloneAiReady: () => ctx.standaloneAi?.isReady?.() === true,
    lookVisionWithChat: () => lookVisionWithChat(),
    lookModelSeesImages: () => lookModelSeesImages(),
    eyesAvailable: () => servicesProvider('main').eyes.available(),
    voiceAvailable: () => servicesProvider('main').voice.available(),
    earPhase: () => ({ phase: earPhaseNow(), at: earPhaseAt }),
    refreshBridge: () => refreshDshBridge(),
    bridgeUrl: () => dshBridgeUrl,
    todayRounds: async () => (await memoryStore.today(200)).length,
    bubble: (text, ms) => statusBubble(text, ms),
    trace,
  };

  /** 现场两条（/lyric、/ear）的接线：实现搬去 ./routes/live */
  const liveRoutes: LiveRouteDeps = {
    lyric: (input, params) => core.lyric(input, params),
    setEarPhase: (phase) => setEarPhase(phase),
    earPhaseNow: () => earPhaseNow(),
    noteCommand: (source, text) => noteCommand(source, text),
    pushHint: (kind, text, level, ms) => pushHint(kind, text, level, ms),
  };

  /** 第三方右键菜单三条的接线：实现搬去 ./routes/menu */
  const menuRoutes: MenuRouteDeps = {
    clear: (owner) => menuRegistry.clear(owner),
    register: (payload) => menuRegistry.register(payload),
    poll: (owner, waitMs) => menuRegistry.poll(owner, waitMs),
    click: (payload) => menuRegistry.click(payload),
    writeMenu: () => state.writeSection('menu', { items: menuRegistry.snapshot() }),
  };

  /** 轮询与外部状态三条的接线：实现搬去 ./routes/status */
  const statusRoutes: StatusRouteDeps = {
    stateRead: () => state.read(),
    stateWait: (args) => state.wait(args),
    clearWork: () => workStatus.clear(EXTERNAL_WORK_SESSION),
    publishWork: () => publishWorkStatus(),
    nextWorkSeq: () => (externalWorkSeq += 1),
    setWorkState: (wanted, seq) => workStatus.setState(EXTERNAL_WORK_SESSION, wanted as HostWorkStatusState, seq),
    setWorkTask: (task) => workStatus.setTask(EXTERNAL_WORK_SESSION, task),
    workState: () => workStatus.stateOf(EXTERNAL_WORK_SESSION),
    workTask: () => workStatus.taskOf(EXTERNAL_WORK_SESSION),
    refreshBalance: (manual) => refreshBalance(manual),
  };

  /** 跟宠物互动一次四条的接线：实现搬去 ./routes/chat */
  const chatRoutes: ChatRouteDeps = {
    requirePet: (params, cfg, opts) => requirePet(params, cfg, opts),
    cfg: () => readAllConfig(configPaths),
    memoryRounds: (conf) => memoryRounds(conf),
    recentMessages: (source, rounds) => recentMessages(source, rounds),
    chat: (petId, text, opts) => chatWithPet(petId, text, opts),
    lookNow: (useHeld) => lookOnce(useHeld === true),
    captureLook: () => captureHeld(),
    companionTick: async () => {
      // 本来没开着就临时开一拍，tick 完收回（菜单「看一眼 · 立刻」走这条）
      const alreadyRunning = companionRunner.handle() !== null;
      if (!alreadyRunning) {
        const started = startCompanion();
        if (!started.ok) return { ok: false, reason: 'companion-not-ready', message: started.message };
      }
      let tick = 'none';
      try {
        const handle = companionRunner.handle();
        if (handle !== null) tick = await handle.tickOnce();
      } finally {
        if (!alreadyRunning) stopCompanion();
      }
      return { ok: true, tick, temporary: !alreadyRunning };
    },
  };

  /** /look 的接线：实现搬去 ./routes/eyes，与 /services/eyes 共用 servicesProvider */
  const lookRoutes: LookRouteDeps = {
    hasPet: (petId) => findPetInstance(readAllConfig(configPaths), petId) !== undefined,
    services: (petId) => servicesProvider(petId),
    noteCommand: (source, text) => noteCommand(source, text),
    statusBubble: (text, ms) => statusBubble(text, ms),
    exists: (file) => existsSync(file),
    detailPrompt: LOOK_DETAIL_PROMPT,
    errorCode: (error) => (error instanceof ServiceError ? error.code : 'failed'),
  };

  /** /summarize 的接线：实现搬去 ./summarize，宿主只交出「用哪份模型、怎么叫一次」 */
  const summarizeRoutes: SummarizeDeps = {
    hasPet: (petId) => findPetInstance(readAllConfig(configPaths), petId) !== undefined,
    summarizeConfig: (petId) => {
      const found = findPetInstance(readAllConfig(configPaths), petId);
      return found === undefined ? undefined : fillRemoteBackends(parseModelConfig(found.conf.model), standaloneConn());
    },
    gateway: (config) =>
      createModelGateway({ readConfig: () => config as ReturnType<typeof parseModelConfig>, session: null, extraHeaders: backendHeaders }),
    generate: (gateway, system, source) =>
      generateChatViaGateway(
        gateway as Parameters<typeof generateChatViaGateway>[0],
        system,
        [],
        source,
        [],
        // 【汐儿 · 11-26】12 秒实测正好卡在线上（连续几条 prepare=12023ms），一超时就被掐成
        // 「首句+末句」兜底 —— 哥哥听到的就是「只念第一段」。放到 22 秒，只影响摘要这一条路。
        22_000,
      ),
    log: (message) => noteLog('mind.log', 'summarize', message),
  };

  /** 对外服务五条：实现搬去 ./routes/services，宿主只交出「怎么造、怎么落盘」 */
  const servicesRoutes: ServicesRouteDeps = {
    petConf: (petId) => {
      try {
        const found = findPetInstance(readAllConfig(configPaths), petId);
        return found ? (found.conf as Record<string, unknown>) : undefined;
      } catch {
        return undefined;
      }
    },
    hasPet: (petId) => findPetInstance(readAllConfig(configPaths), petId) !== undefined,
    watchRunning: () => watchRunning(),
    services: (petId) => servicesProvider(petId),
    writeBubble: (petId, input) => writeSayBubble(petId, 'chat', input),
    voiceDir: () => join(userRoot, 'voice'),
    mkdirp: (dir) => mkdirSync(dir, { recursive: true }),
    writeFile: (file, data) => writeFileSync(file, data),
    errorCode: (error) => (error instanceof ServiceError ? error.code : 'failed'),
  };

  /** 配置与模型六条：实现搬去 ./routes/config，宿主只交出「怎么读、怎么存、怎么探」 */
  const configRoutes: ConfigRouteDeps = {
    cfg: () => readAllConfig(configPaths),
    readUser: () => readUserConfig(configPaths),
    saveUser: (parsed, existing) =>
      saveUserConfig(parsed as Record<string, unknown> | undefined, existing as Record<string, unknown> | undefined),
    unparsable: () => userConfigUnparsable(configPaths),
    userFile: () => userConfigPath,
    userRoot: () => userRoot,
    packageRoot: () => PACKAGE_ROOT,
    writeUser: async (text) => {
      await mkdir(userRoot, { recursive: true });
      await writeFile(userConfigPath, text, 'utf8');
    },
    syncDefault: () => syncUserConfigFromDefault(configPaths),
    syncDesktop: () => void syncDesktop(),
    writeHotkeys: () => writeHotkeysFile(),
    modelStatus: (petId) => {
      const found = findPetInstance(readAllConfig(configPaths), petId);
      if (!found) return { ok: false as const, res: { kind: 'json' as const, status: 404, obj: { error: `unknown pet: ${petId}` } } };
      // 状态卡要报"实际能不能用"：补全后的配置才算数（11-20）
      const config = fillCloudBackend(parseModelConfig(found?.conf.model));
      const gateway = createModelGateway({ readConfig: () => config, session: sessionChat, extraHeaders: backendHeaders });
      return { ok: true as const, obj: { pet: petId, config: toConfigSection(config), status: gateway.status() } };
    },
    connection: async () => {
      const file = join(userRoot, 'standalone-runtime.json');
      let info: ReturnType<typeof parseStandaloneRuntime> = null;
      try {
        info = parseStandaloneRuntime(JSON.parse(readFileSync(file, 'utf8')) as unknown);
      } catch {
        // 没文件 / 半截 JSON 都当"没在跑"：这条路由只用来显示状态，不该报错
        info = null;
      }
      const probe = info ? await probeStandalone(info) : { ok: false, message: '桌宠没在独立运行（没找到运行时文件）' };
      // 不外泄 token：设置页只需要知道"在不在、端口多少、通不通"
      return {
        ok: probe.ok,
        message: probe.message,
        found: info !== null,
        ...(info ? { port: info.port, pid: info.pid, settingsUrl: info.settingsUrl } : {}),
      };
    },
    meta: () => ({
      user: userConfigPath,
      default: join(PACKAGE_ROOT, 'assets', 'config.jsonc'),
      animations: thumbUserRoot,
      memes: memesUserRoot,
      // 全部落盘位置（本包用户数据 / Electron 运行时 / 桌面端缓存 / 下载缓存 / 插件本体）：
      // 前两条直接传真实写入方的路径，不在这里重拼目录名
      storage: storageEntries({
        userDataRoot: userRoot,
        electronDir: electronLandingDir(),
        home: homedir(),
        packageRoot: PACKAGE_ROOT,
      }),
      // profile 名（拼卸载命令 dsh plugin --profile <名> remove dsh-pet；反推不出时为空串）
      profile: profileNameFrom(PACKAGE_ROOT) ?? '',
    }),
    models: async () => {
      const llm = ctx.llm as
        | {
            listProviders?: () => Array<{ id?: unknown; name?: unknown }>;
            listConfigurableProviders?: () => Array<{ provider?: unknown; displayName?: unknown }>;
            listModels?: (provider: string) => Promise<Array<{ id?: unknown; name?: unknown }>>;
          }
        | undefined;
      const named = (id: unknown, name: unknown): { id: string; name: string } => {
        const pid = String(id ?? '');
        return { id: pid, name: String(name ?? '') || pid };
      };
      let providers = (typeof llm?.listProviders === 'function' ? llm.listProviders() : []).map((p) =>
        named(p?.id, p?.name),
      );
      if (providers.length === 0 && typeof llm?.listConfigurableProviders === 'function') {
        providers = llm.listConfigurableProviders().map((p) => named(p?.provider, p?.displayName));
      }
      providers = providers.filter((p) => p.id);
      const catalog = await Promise.all(
        providers.map(async (p) => {
          let models: Array<{ id: string; name: string }> = [];
          try {
            const list = await llm?.listModels?.(p.id);
            models = (Array.isArray(list) ? list : []).map((m) => named(m?.id, m?.name)).filter((m) => m.id);
          } catch {
            /* 单个服务商列不出模型：留空即可（下拉框里该服务商只有「跟随当前对话」可选） */
          }
          return { ...p, models };
        }),
      );
      return { providers: catalog };
    },
  };

  // 素材服务（/thumb /pic /font）的接线：路径归属判定全在 ./routes/media（模块化第 23 步）。
  const mediaRoutes: MediaRouteDeps = {
    packageRoot: PACKAGE_ROOT,
    petConfigDir,
    resolveExisting: (root, rel) => resolveExisting(root, rel),
    resolveAsset: (root, name) => resolveAsset(root, name),
    memeDirsFor: (assetRoot) => memeDirsFor(assetRoot),
    idForbidden: ID_FORBIDDEN,
    mimeFor: (ext) => MIME[ext] ?? 'application/octet-stream',
    userRootFor: (ext) => userRootFor(ext),
    assetRootFor: (ext) => assetRootFor(ext),
  };

  // 播放回执的接线：记录本体在 ./playback，路由判定在 ./routes/playback（模块化第 23 步）。
  // 前缀守卫仍是**字面量比较**（scripts/check-openapi.mjs 靠它从实现里提取路由），所以放在这里。
  const playbackRoutes: PlaybackRouteDeps = {
    parsePath: (rest) => (rest === 'playback' || rest.startsWith('playback/') ? parsePlaybackPath(rest) : undefined),
    parseWait: (wait, timeout) => parseWaitQuery(wait, timeout),
    report: (id, status, reason) => playback.report(id, status, reason),
    get: (id) => playback.get(id),
    wait: (args) => playback.wait(args),
  };

  // 对外 /v1 门面（信封 / 别名 / do / media）整块搬去 ./routes/v1（模块化第 22 步）。
  const v1Routes: V1RouteDeps = {
    describe: () => registry.describe(),
    forward: (path, m, b) => handlePetRoute(path, m, b),
  };

  // 路由分发（谁认领、什么顺序）搬去 ./routes/dispatch（模块化第 25 步）：
  // 这里只把各条路由接上，一条都不判断。
  const routeDispatch = createRouteDispatch(
    ROUTE_PREFIX,
    {
      v1: (ctx) => handleV1Rest(ctx.rest, ctx.method, ctx.body, v1Routes, ROUTE_PREFIX),
      window: (ctx) => handleWindowRoutes(ctx.rest, ctx.method, windowRoutes),
      config: (ctx) => handleConfigRoutes(ctx.rest, ctx.method, ctx.url, ctx.body, configRoutes),
      services: (ctx) => handleServicesRoutes(ctx.rest, ctx.method, ctx.url, ctx.body, servicesRoutes),
      look: (ctx) => handleLookRoute(ctx.rest, ctx.method, ctx.url, ctx.body, lookRoutes),
      voice: (ctx) => handleVoiceRoutes(ctx.rest, ctx.method, ctx.url, ctx.body, voiceRoutes),
      summarize: (ctx) => handleSummarizeRoute(ctx.rest, ctx.method, ctx.url, ctx.body, summarizeRoutes),
      pet: (ctx) => handlePetRoutes(ctx.rest, ctx.method, ctx.body, PET_DISPLAY_SET, petRoutes),
      menu: (ctx) => handleMenuRoutes(ctx.rest, ctx.method, ctx.url, ctx.body, menuRoutes),
      status: (ctx) => handleStatusRoutes(ctx.rest, ctx.method, ctx.url, ctx.body, statusRoutes, ctx.signal),
      say: (ctx) => handleSayRoutes(ctx.rest, ctx.method, ctx.url, ctx.body, sayRoutes),
      live: (ctx) => handleLiveRoutes(ctx.rest, ctx.method, ctx.url, ctx.body, liveRoutes),
      motion: (ctx) => handleMotionRoutes(ctx.rest, ctx.method, ctx.url, ctx.body, motionRoutes),
      playback: (ctx) =>
        handlePlaybackRoutes(ctx.rest, ctx.method, ctx.url, ctx.body, ctx.signal, playbackRoutes),
      selfCheck: (ctx) => handleSelfCheckRoute(ctx.rest, ctx.method, selfCheckRoutes),
      chat: (ctx) => handleChatRoutes(ctx.rest, ctx.method, ctx.url, ctx.body, chatRoutes),
      features: (ctx) => features.handleRoute(ctx),
      media: (ctx) => handleMediaRoutes(ctx.rest, mediaRoutes),
    },
    { noteSense: (line) => noteSense(line) },
  );

  const handlePetRoute = async (
    rawUrl: string,
    method: string,
    body?: string,
    signal?: AbortSignal,
  ): Promise<RouteResult> => routeDispatch(rawUrl, method, body, signal);


  const petRouteHandler = createPetRouteHandler({
    prefix: ROUTE_PREFIX,
    route: (rawUrl, method, body, signal) => handlePetRoute(rawUrl, method, body, signal),
    noteBubble: (line) => noteBubble(line),
  });

  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler: petRouteHandler }),
    'dsh-pet: /dsh-pet-7340 asset route',
  );
  // 对外门面：`/v1/say`、`/v1/state`、`/v1/look` 这些（别名，旧路由全部保留）
  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: '/v1', handler: petRouteHandler }),
    'dsh-pet: /v1 public route',
  );

  // 工作状态联动：监听 DSH 会话事件 → 聚合「当前活动状态」（判定搬去 ./core/work-status-wire，模块化第 55 步）。
  // 消费的事件：turn/start、user/message（goal 续跑轮判定）、tool/call（update_goal 收尾判定）、
  // tool/result、approval/asked、turn/end、todo/write（只更新任务详情文案，不切档位）。
  // 纯监听不调用模型；有宠物启用 workStatusEnabled 时才被浏览器侧消费（host 侧恒轻量监听）。
  const workStatusWatcher = createWorkStatusWatcher({
    has: (id) => workStatus.has(id),
    setTask: (id, task) => workStatus.setTask(id, task),
    setState: (id, next, seq) => workStatus.setState(id, next, seq),
    clear: (id) => workStatus.clear(id),
    publish: () => publishWorkStatus(),
    scheduleCleanup: (id) => scheduleTerminalCleanup(id),
    cancelCleanup: (id) => cancelTerminalCleanup(id),
  });

  ctx.effect(() => {
    const dispose = ctx.on('session/event', (session: unknown, event: unknown) => {
      workStatusWatcher.handle(session, event);
    });
    return () => {
      dispose();
      for (const t of terminalTimers.values()) clearTimeout(t);
      terminalTimers.clear();
    };
  }, 'dsh-pet: work-status session events');

  // 系统通知：监听 DSH 宿主事件 → 生成通知帧入队（浏览器轮询 /state 读到后弹 toast）。
  // 与 work-status 同一 session/event 源，但职责各自独立（通知帧 = 事件 → toast 的一对一映射，
  // 不做状态聚合）。帧契约与 shared/notify.ts 完全一致，浏览器侧映射零改动。
  //   事件源：turn/end（完成/失败/截断）、approval/asked（权限申请）、
  //          tool/call（ask_user_question：用户选择）、agent/error（无回合位置失败，0.1.5 新增）。
  //   两道门：会话门 #82（shouldNotifySession：子代理/委派不发）+ 活动门 #114（只拦「对话完成」，
  //          延迟确认这条会话确实没活了再弹，见上方 scheduleCompletionNotify）。
  // 纯监听不调用模型；通知是浏览器网页端能力，桌面模式不消费本队列（不影响任何宠物行为）。
  ctx.effect(() => {
    const sessionDispose = ctx.on(
      'session/event',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (session: any, event: any) => {
        // 会话门（issue #82）：子代理 / 委派会话不发通知——你等的是父对话，不是某一路子代理跑完。
        // 判据用 header.origin（不是 parentSession，那会把普通 fork 的主对话一起静音），
        // 判据不可用时放行，绝不把通知整体打哑。详见 notify-events.ts 的 shouldNotifySession。
        if (!shouldNotifySession(session)) return;
        // 活动门（issue #114）：「对话完成」延迟确认这条会话确实没活了再弹——团队会话里 Lead 的
        // 这一轮结束 ≠ 团队收工，成员还在跑时弹「对话完成」是误报。生成失败/输出截断、权限申请、
        // 用户选择不过这道门，直接放行（理由见 notify-events.ts 的 isCompletionTurnEnd）。
        if (isCompletionTurnEnd(event)) {
          scheduleCompletionNotify(sessionIdOf(session), event);
          return;
        }
        const frame = reduceNotifyFrame(event as Parameters<typeof reduceNotifyFrame>[0]);
        // 帧带上"这条通知是哪条会话发出的"：点击时网页据此跳到那条会话（见 withSessionId）
        if (frame) pushNotifyFrame(withSessionId(frame, sessionIdOf(session)));
      },
    );
    // agent/error（agent-loop dispatch.emit）：无回合位置的生成失败；0.1.5 新增，
    // 旧版无此事件 = 少一条通知（turn/end error 分支已覆盖大部分失败场景），不报错。
    // **两道门都管不到它**：载荷只有 { turn, step, error }，不带会话标识，无从判定来源。
    const errorDispose = ctx.on(
      'agent/error',
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (payload: any) => {
        pushNotifyFrame(agentErrorFrame(payload?.error));
      },
    );
    return () => {
      // 卸载时清掉待查的定时器：否则插件已卸载，到点还去写一次 S
      for (const t of notifyActivityTimers.values()) clearTimeout(t);
      notifyActivityTimers.clear();
      sessionDispose();
      errorDispose();
    };
  }, 'dsh-pet: notify frames');

  // /balance 斜杠命令：触发一次余额刷新（写 S → 前端 1s 轮询看到后弹气泡）。
  // fire-and-forget：回执不等外部 API（查询可能要几秒），立刻回；结果一律从 S 看
  // （成功播档位动画 + 余额气泡；服务商不支持 / 缺凭证 / 抓取失败则弹文字说明气泡，绝不静默）。
  ctx.effect(
    () =>
      ctx.commands.register({
        name: 'balance',
        description: '手动触发桌宠余额显示（立即弹出余额气泡）',
        handler: () => {
          void refreshBalance(true); // manual：命令是用户主动敲的
          return { kind: 'success', text: '已触发桌宠余额显示' };
        },
      }),
    'dsh-pet: /balance command',
  );

  // 余额周期刷新：host 侧唯一定时器（前端不再有任何余额定时器）。
  // 周期**每次重新读配置** eventsRefreshSec.balance → 改了配置下一拍自然跟上。
  // 没有任何启用余额的宠物时跳过查询：尊重配置，不白花外部 API 调用。
  ctx.effect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function arm(sec: number): void {
      if (disposed) return;
      timer = setTimeout(() => void tick(), Math.max(1000, sec * 1000));
    }
    async function tick(): Promise<void> {
      let sec: number;
      try {
        const cfg = readAllConfig(configPaths);
        sec = balancePeriodSec(cfg);
        // 没有任何启用余额的宠物 → 不查（省外部调用）；配置改了下一拍自然跟上
        if (flattenPetList(cfg).some((p) => p.balanceEnabled === true)) await refreshBalance();
      } catch {
        // 读配置抛错 = 安装损坏（readAllConfig 只在**内置默认**缺失/损坏时抛，用户层写坏只会告警回退）：
        // 不再重排——每 30 分钟重试一次没有意义，而且会白占一个常驻定时器。修好安装后重启 DSH 即可。
        return;
      }
      arm(sec);
    }
    void tick(); // 启动即拉一次（与改造前客户端"先拉一次再定时"一致）
    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, 'dsh-pet: balance poll');

  // 碎碎念周期：host 侧调度（前端不再有任何碎碎念定时器）。
  // 一拍 = 读一次配置 + 给"到点"的宠物各生成一句；下一拍按**最短周期**排（多数部署只有一个
  // 周期值，那它就是那个值）。用"读一次配置 + 逐宠物比对 lastWhisperAt"而不是每宠一个定时器：
  // 宠物随配置增删、周期随条目改，固定拍天然跟上，不用维护一堆定时器的生命周期。
  ctx.effect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function arm(sec: number): void {
      if (disposed) return;
      timer = setTimeout(() => void tick(), Math.max(1000, sec * 1000));
    }
    function tick(): void {
      let next = 300;
      try {
        const cfg = readAllConfig(configPaths);
        const now = Date.now();
        let min = Infinity;
        for (const pet of flattenPetList(cfg)) {
          const petId = String(pet.id ?? '');
          if (!petId) continue;
          // petId 就是从**同一份 cfg** 拍平出来的，所以必然命中（findPetInstance 与 flattenPetList
          // 搜索同一集合）；查不到只可能是两者口径漂移——跳过这一拍，**不猜也不兜底 main**。
          const found = findPetInstance(cfg, petId);
          if (!found) continue;
          // 池里有货 → 只抽卡，不需要模型就绪（见 ./whisper-policy 的注释）。
          // 每读一次有 mtime 缓存，循环里调不心疼。
          const hasLocalPool = readWhisperPool(whisperPoolFile, whisperPoolCache).length > 0;
          const schedule = automaticWhisperSchedule(
            ctx.standaloneAi,
            pet.whisperEnabled === true,
            whisperPeriodSec(found.conf),
            { hasLocalPool },
          );
          // 关着的时候也按配置周期排下一拍（以前一律落回 300 秒）：哥哥点开「碎碎念」之后
          // 最多要等 5 分钟才可能出声，他等了 95 秒什么都没看到，报成「开了不出句」。
          // 夹在 15–60 秒之间：空转只是读一次带 mtime 缓存的配置，很便宜。
          if (!schedule.enabled) {
            min = Math.min(min, Math.max(15, Math.min(60, schedule.periodSec)));
            continue;
          }
          const sec = schedule.periodSec;
          min = Math.min(min, sec);
          if (now - (lastWhisperAt.get(petId) ?? 0) < sec * 1000) continue;
          // 占用锁：这只宠物被占用时**跳过这一拍**——不生成也不补（碎碎念是瞬时事件，过期即弃）。
          // 而且**不推进 lastWhisperAt**：锁一放开，下一拍就该照常说。
          // 宿主侧只挡这一处 **per-pet** 来源；两个**全局段**（balance / workStatus）不在这里挡——
          // 它们所有宠物共用一份，宿主"跳过写入"会连带静音别的宠物；那两处由渲染端按宠物忽略
          // （见 src/client/pet.ts 的冻结判定），代价是叶子照常推进、渲染端自己不看。
          if (lock.locked(petId)) continue;
          lastWhisperAt.set(petId, now);
          // 不 await：生成要几秒，别把调度拍拖住（每只宠物独立生成，互不阻塞）
          // 跳过/失败都要留一行：查「碎碎念不出句」时这里一个字都没有，只能靠猜（11-27 补）
          void publishWhisper(petId)
            .then((said) => {
              if (!said.ok) noteLog('mind.log', 'whisper', `跳过（${said.reason}）${said.message ?? ''}`);
            })
            .catch((error: unknown) => {
              noteLog('mind.log', 'whisper', `失败：${error instanceof Error ? error.message : String(error)}`);
            });
        }
        if (Number.isFinite(min)) next = min;
      } catch {
        // 读配置抛错 = 安装损坏（同余额定时器）：不再重排，别白占常驻句柄
        return;
      }
      arm(next);
    }
    void tick(); // 启动即生成一次（与改造前客户端首拉就生成一致）
    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, 'dsh-pet: whisper poll');

  // /pet 斜杠命令：选择「当前桌宠」（/chat 对话的目标）。浏览器端另有 commandUi 装饰的选择框
  // （裸输 /pet 回车或菜单点选时弹出，选中后提交 /pet <id> 走同一 handler）；手输参数认 id 或名字
  // （name 可重复：唯一命中才认，重名报错列出候选 id）。
  ctx.effect(
    () =>
      ctx.commands.register({
        name: 'pet',
        description: '选择桌宠（/chat 对话的目标；支持选择框或手输 id/名字）',
        input: { hint: '[宠物 id 或名字]（留空查看当前）' },
        handler: ({ rawInput }: { rawInput: string }) => {
          const arg = rawInput.trim();
          let eff: Record<string, unknown>[];
          try {
            eff = effectivePetList();
          } catch {
            eff = [];
          }
          if (!arg) {
            const cur = resolveActivePetId();
            const found = eff.find((p) => String(p.id) === cur);
            return {
              kind: 'success',
              text: '当前桌宠：' + (found ? petDisplayName(found) : cur || '（无可交互桌宠）'),
            };
          }
          const byId = eff.find((p) => String(p.id) === arg);
          if (byId) {
            activePetId = String(byId.id);
            return { kind: 'success', text: '已选择桌宠：' + petDisplayName(byId) };
          }
          const byName = eff.filter((p) => petDisplayName(p) === arg);
          if (byName.length === 1) {
            activePetId = String(byName[0].id);
            return { kind: 'success', text: '已选择桌宠：' + petDisplayName(byName[0]) };
          }
          if (byName.length > 1) {
            return {
              kind: 'error',
              text:
                '「' +
                arg +
                '」有 ' +
                byName.length +
                ' 只桌宠（id：' +
                byName.map((p) => String(p.id)).join('、') +
                '），请用 id 指定',
            };
          }
          return { kind: 'error', text: '找不到桌宠「' + arg + '」（id 或名字都行；/pet 回车可打开选择框）' };
        },
      }),
    'dsh-pet: /pet command',
  );

  // /chat 斜杠命令：与当前桌宠对话。无参数 = 碎碎念一句（手动语义：不受 whisperEnabled 门控，
  // 那个字段只关自动周期）；有参数 = 正常对话（走 chatWithPet 同一条路径：记忆 + 人设 + 写盘）。
  // 两个分支都是 **fire-and-forget**：回执不等模型（生成要几秒），文本一律写进 S 的
  // pets.<id>.say，前端 1s 轮询 /state 后弹气泡——与 /balance 命令同一套语义（回执不带数据）。
  ctx.effect(
    () =>
      ctx.commands.register({
        name: 'chat',
        description: '与桌宠对话：留空 = 碎碎念一句；输入消息 = 正常对话',
        input: { hint: '[消息]（留空 = 碎碎念）' },
        handler: ({ rawInput }: { rawInput: string }) => {
          const petId = resolveActivePetId();
          if (!petId) return { kind: 'error', text: '没有可交互的桌宠' };
          const text = rawInput.trim();
          if (!text) {
            void publishWhisper(petId).catch((e: unknown) =>
              console.warn('[dsh-pet] 碎碎念异常：' + (e instanceof Error ? e.message : String(e))),
            );
            return { kind: 'success', text: '已让桌宠碎碎念一句' };
          }
          if (text.length > 2000) return { kind: 'error', text: '消息过长（限 2000 字）' };
          void chatWithPet(petId, text).then((r) => {
            if (!r.ok) {
              console.warn('[dsh-pet] 对话失败 reason=' + r.reason + (r.message ? ' ' + r.message : ''));
            }
          });
          return { kind: 'success', text: '已发送，桌宠马上回应' };
        },
      }),
    'dsh-pet: /chat command',
  );

  // 系统通知的宿主监听已在上方注册（notify frames effect）：host 监听 session/event +
  // agent/error 生成通知帧入队，浏览器轮询 /notify 拉取弹 toast（DSH 0.1.5 删除了浏览器侧
  // api.events.mux/host 事件流，通知与宠物一样改走 host 通道，两端行为一致）。

  // 随插件生命周期清理：桌面 Helper 回收（异步下载完成后不再拉起）+ **结束所有挂起的等待**
  // （回执的与 /state 长轮询的都不结束的话，插件重载会留下一批悬挂的响应，各自要等到超时才收尾）
  ctx.effect(() => () => {
    helperLauncher.dispose('dsh-host-stop');
    // 工作状态的补写定时器：卸载后它到点已经没有意义（叶子连同长轮询一起收尾），清掉免得挂着
    if (workFlushTimer !== null) {
      clearTimeout(workFlushTimer);
      workFlushTimer = null;
    }
    // 功能自己的 timer / listener / 子进程先收；再收业务核心的等待者。
    features.disposeAll();
    // 看护先停（它持有 sensor 的 owner；停掉后 sensor.dispose 才不会在 30 秒后
    // 又去碰已经拆掉的菜单/取景轮询）
    watch?.stop();
    // 传感器的采样流也是子进程：卸载时一起收，别留下孤儿 ffmpeg
    senseSensor.dispose();
    // 占用锁：卸载时把锁全撤掉并写一次叶子——不写的话渲染端要等 TTL 到点才解除静止
    // （写叶子必须在 state.cancelAll() **之前**：那之后挂起的等待者已经收尾了）。
    lock.releaseAll();
    playback.cancelAll();
    state.cancelAll();
  });

  // 路由就绪后拉起桌面 Helper（Electron 缺失时仅告警，不影响 DSH 与浏览器 overlay）
  // 先写热键文件：壳启动时 ear.js 就会去读，晚一步就只能用默认键。
  writeHotkeysFile();
  // 再落一份碎碎念池：装完第一次启动就有句子可抽，不用等用户点「打开池子」才生成。
  seedWhisperPool();
  startHelper();
}
