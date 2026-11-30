/**
 * 陪伴这条线的「开关状态机」：要不要开、开哪一档、开了以后挂哪个句柄。
 *
 * 为什么单独成文件（11-26 模块化第 44 步）：以前这几段状态是散在宿主里的——
 * `companion` 句柄、`companionIntervalMs`、`configuredCompanionMs()` 的只读兜底，
 * 谁都能改，测试还得先撑起半个宿主。现在它们跟代码一起住在工厂里：外面只看得见
 * `start / stop / running / intervalMs / configuredMs / ticks`。
 *
 * 造句柄这件事（截屏、识图、说人话、冒泡、出声）不在这里做——宿主把 `create` 注进来，
 * 这样这一层能纯用假句柄测：换档、重复开、没模型、造失败，一条都不用起身体。
 */
import {
  DEFAULT_INTERVAL_MS,
  type CompanionConfig,
  type CompanionHandle,
} from '../companion';

export type CompanionStartResult = { ok: true } | { ok: false; message: string };

/** 造句柄时宿主需要知道的上下文：这次会不会出声、嗓子在不在、配了哪些参数 */
export interface CompanionCreateContext {
  /** 这一轮陪伴会不会出声 = 嗓子就绪 且 用户没关 */
  speaks: boolean;
  /** 嗓子服务就绪（speak/play 要不要注入看它） */
  voiceReady: boolean;
  config: CompanionConfig;
}

export interface CompanionRunnerDeps {
  /** 读 main 这只宠物的 conf（每次现读：改了配置立刻生效） */
  petConf(): Record<string, unknown> | undefined;
  /** 菜单选的档位写回用户配置（长期偏好） */
  rememberInterval(ms: number): void;
  /** 聊天模型就绪吗 */
  chatReady(): boolean;
  /** 嗓子服务就绪吗 */
  voiceReady(): boolean;
  /** 按配置造一个陪伴句柄（宿主里就是 createCompanion({…})） */
  create(ctx: CompanionCreateContext): CompanionHandle;
}

export interface CompanionRunner {
  /** 开陪伴。`overrideIntervalMs` 来自右键菜单档位：只对本次生效，同时写回配置 */
  start(overrideIntervalMs?: number): CompanionStartResult;
  stop(): void;
  /** 当前句柄（状态快照、tick 用）；没开就是 null */
  handle(): CompanionHandle | null;
  running(): boolean;
  /** 跑着时实际用的间隔；没开是 0 */
  intervalMs(): number;
  /** 配置里配的间隔（只读兜底：关着也能在菜单上看见档位） */
  configuredMs(): number;
  ticks(): number;
}

/** 档位必须是有限正数；菜单可能传 0 / NaN / undefined，一律当「没指定」 */
const isInterval = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

export function createCompanionRunner(deps: CompanionRunnerDeps): CompanionRunner {
  let handle: CompanionHandle | null = null;
  /** 陪伴当前实际用的间隔（菜单要据此打 ✓）；跑着时才有意义 */
  let intervalMs = 0;

  const configuredMs = (): number => {
    const section = deps.petConf()?.companion as Record<string, unknown> | undefined;
    const n = Number(section?.intervalMs);
    return Number.isFinite(n) && n > 0 ? n : DEFAULT_INTERVAL_MS;
  };

  const stop = (): void => {
    handle?.stop();
    handle = null;
    intervalMs = 0;
  };

  const start = (overrideIntervalMs?: number): CompanionStartResult => {
    // 已经开着时：真在跑且档位没变 → 保持原样；换了档、或自己 idle 停了 → 停掉按新档重开。
    // （哥哥 11-02 报过：点「1 分钟」还是 45 秒、点了不生效——就是这里原来直接 return ok。）
    if (handle) {
      const wanted = isInterval(overrideIntervalMs) ? overrideIntervalMs : intervalMs;
      if (handle.status().running && wanted === intervalMs) return { ok: true };
      stop();
    }
    try {
      const raw = (deps.petConf()?.companion ?? {}) as Record<string, unknown>;
      const chosen = isInterval(overrideIntervalMs)
        ? overrideIntervalMs
        : typeof raw.intervalMs === 'number'
          ? raw.intervalMs
          : undefined;
      // 先记档位再判模型：没模型没开起来，菜单上也该显示「配的是这一档」
      intervalMs = chosen ?? DEFAULT_INTERVAL_MS;
      if (isInterval(overrideIntervalMs)) deps.rememberInterval(overrideIntervalMs);
      // 陪伴要念人话，没聊天模型就明确回一句，而不是先开起来再吐一串识图报错（哥哥 10-30）
      if (!deps.chatReady()) return { ok: false, message: '未接入聊天模型' };
      const voiceReady = deps.voiceReady();
      // 出不出声 = 嗓子就绪 且 她自己那个开关没关；不出声时宿主会立刻冒气泡（别等一个不会来的 play）
      const speaks = voiceReady && raw.voice !== false;
      const config: CompanionConfig = {
        ...(chosen !== undefined ? { intervalMs: chosen } : {}),
        ...(typeof raw.idleStopAfter === 'number' ? { idleStopAfter: raw.idleStopAfter } : {}),
        voice: speaks,
        ...(typeof raw.prompt === 'string' && raw.prompt.trim() ? { prompt: raw.prompt } : {}),
      };
      handle = deps.create({ speaks, voiceReady, config });
      handle.start();
      return { ok: true };
    } catch (error) {
      handle = null;
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  };

  return {
    start,
    stop,
    handle: () => handle,
    running: () => handle !== null && handle.status().running,
    intervalMs: () => intervalMs,
    configuredMs,
    ticks: () => handle?.status().ticks ?? 0,
  };
}
