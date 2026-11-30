/**
 * 「本鱼陪伴」右键菜单的刷新：把运行态拼成标签 → 变了才重注册 → 写进 S 让壳下一拍重拼。
 *
 * 为什么要独立成模块：这段原来住在宿主 3000 行附近，签名字符串、注册失败、owner 被清掉后
 * 要清签名缓存这三件事全散在闭包里，改一处看不出牵连到另一处。规矩只有三条，每条都踩过坑：
 *
 *   1. **标签没变就别打扰前端**——签名（labels.join('\u0000')）相同直接早退，不重注册、不写 S；
 *   2. **注册失败只记一句**——壳那边拒了（项太多 / 超长 / 重名）就别往下写快照；
 *   3. **owner 被清掉必须 forget()**——不清签名缓存的话 refresh 会一直早退，owner 永远注册不回来、
 *      轮询空转（「右键里只剩更多」那个老 bug 就是它）。
 *
 * 模块不认宿主结构：每个字段都从 deps 的 getter 现读（配置会被点菜单改掉，缓存一份就错一份）。
 */

import { petMenuLabels, PET_MENU_OWNER, type BackendWord, type PetMenuState } from '../pet-menu';
import type { VoicePick } from '../core/voice-presets';
import type { WatchPace } from '../watch-mode';
import type { WatchMode } from '../screen-target';

/** 桥那几行的事实（available / 标题 / 选中会话名由宿主算好；模块只管「没连上时按最后一次的开关显示」） */
export interface MenuBridgeFacts {
  /** 桥此刻连不连得上（false = DSH 没开 / 插件没起） */
  available: boolean;
  /** 发现文件里写的开关 */
  enabled: boolean;
  /** 用户最后一次想要的状态（桥掉线时拿它顶上，别假装「关」） */
  wanted: boolean;
  /** 会话名（宿主已截好 12 字；空串 = 没连上，模块不猜） */
  title: string;
  /** 当前对准的会话名（只用来显示；空串 = 没选中） */
  selectedTitle: string;
}

/** 看护那四项（节奏与模式是壳侧词表，模块不翻译） */
export interface MenuWatchFacts {
  running: boolean;
  pace: WatchPace;
  /** 看护要不要出声 */
  speak: boolean;
  mode: WatchMode;
}

export interface MenuRefreshDeps {
  /** 陪伴真在跑（用 status().running，不是「句柄还在」——它会在连续 idle / 识图连败时自己停） */
  companionRunning(): boolean;
  /** 陪伴档位（宿主已兜底：intervalMs>0 ? intervalMs : configuredMs()） */
  companionIntervalMs(): number;
  lyricRunning(): boolean;
  earResident(): boolean;
  searchEnabled(): boolean;
  /** 搜索来源（免费爬虫 / DeepSeek 搜索 API） */
  searchKind(): 'free' | 'deepseek';
  /** 眼睛 / 嗓子（老的「关/本地/云」两态那一行） */
  vision(): BackendWord;
  voice(): BackendWord;
  /** 嗓子四块（模型直连 / 本地 TTS / Windows / Edge） */
  voicePick(): VoicePick;
  speakEnabled(): boolean;
  voiceVolume(): number;
  lookHold(): boolean;
  companionTicks(): number;
  watch(): MenuWatchFacts;
  lookCount(): number;
  whisperEnabled(): boolean;
  /** 原始配置值（eventsRefreshSec.whisper）：非正数 / 非法 / 缺失回落 60 秒 */
  whisperIntervalSecRaw(): unknown;
  bridge(): MenuBridgeFacts;
  /** 可选功能自己的菜单（已带「功能 · 」前缀）；没接功能宿主时省略 */
  featureMenu?(): readonly string[];
  /** 整体覆盖注册（壳侧会拒：项太多 / 超长 / 重名） */
  register(labels: string[]): { ok: boolean; message?: string };
  /** 把注册后的快照写进 S（宿主实现为 state.writeSection('menu', { items: snapshot() })） */
  writeSnapshot(): void;
  warn(line: string): void;
}

/** 碎碎念间隔的兜底值（秒）：1 分钟接陪伴的节奏 */
export const WHISPER_INTERVAL_FALLBACK_SEC = 60;

/** 把配置里那个值读成秒数：非正数 / 非数字 / 缺失一律回落 60 */
export function whisperIntervalSec(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : WHISPER_INTERVAL_FALLBACK_SEC;
}

/** 菜单此刻该长什么样（纯拼装；导出给测试与诊断用） */
export function menuStateOf(deps: MenuRefreshDeps): PetMenuState {
  const bridge = deps.bridge();
  return {
    companionRunning: deps.companionRunning(),
    companionIntervalMs: deps.companionIntervalMs(),
    lyricRunning: deps.lyricRunning(),
    earResident: deps.earResident(),
    searchEnabled: deps.searchEnabled(),
    searchProvider: deps.searchKind(),
    vision: deps.vision(),
    voice: deps.voice(),
    voicePick: deps.voicePick(),
    speakEnabled: deps.speakEnabled(),
    voiceVolume: deps.voiceVolume(),
    lookHold: deps.lookHold(),
    companionTicks: deps.companionTicks(),
    lookCount: deps.lookCount(),
    whisperEnabled: deps.whisperEnabled(),
    whisperIntervalSec: whisperIntervalSec(deps.whisperIntervalSecRaw()),
    // 状态 ▸ 接入：**永远都在**（桥没连上也显示「没连上」）——藏起来的话第一次用的人
    // 根本不知道有这功能（哥哥 11-01 报过一次「右键菜单里没有」）。
    dshBridge: {
      // 11-03：DSH 关了以后文件还在、状态读不到（available=false）——
      // 这时按最后一次连得上时的开关显示，并让菜单标出「没连上」，别假装一切正常或假装「关」。
      available: bridge.available,
      enabled: bridge.available ? bridge.enabled : bridge.wanted,
      title: bridge.title,
      selectedTitle: bridge.selectedTitle,
    },
    watch: deps.watch(),
    featureMenu: deps.featureMenu?.() ?? [],
  };
}

export interface MenuRefresher {
  /** 按当下运行态重注册（整体覆盖）；标签没变化时什么都不做 */
  refresh(): void;
  /** 忘掉上次的签名（owner 被清掉 / 宿主重开时调，否则 refresh 会一直早退） */
  forget(): void;
}

/** 签名分隔符：用 NUL 而不是逗号——标签里带逗号 / 冒号，粘起来会撞 */
export const MENU_SIGNATURE_SEP = '\u0000';

export function createMenuRefresh(deps: MenuRefreshDeps): MenuRefresher {
  /** 上次注册用的签名；null = 还没有（第一次一定注册） */
  let lastSignature: string | null = null;

  const refresh = (): void => {
    const labels = petMenuLabels(menuStateOf(deps));
    const signature = labels.join(MENU_SIGNATURE_SEP);
    if (signature === lastSignature) return; // 没变化：不打扰前端
    lastSignature = signature;
    const registered = deps.register(labels);
    if (!registered.ok) {
      deps.warn(`[dsh-pet] ${PET_MENU_OWNER}菜单注册失败：${registered.message ?? '（没给原因）'}`);
      return;
    }
    deps.writeSnapshot();
  };

  return {
    refresh,
    forget: () => {
      lastSignature = null;
    },
  };
}
