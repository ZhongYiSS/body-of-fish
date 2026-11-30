/**
 * 桌面 Helper（每只桌面宠物一个局部小窗口）的启动 / 停止 / 重启。
 *
 * 为什么单独搬出来（11-26 模块化第 49 步）：这五只函数（launchHelper / startHelper /
 * stopHelper / stopHelperAndWait / syncDesktop）管着四个只在这里用的状态——当前 helper、
 * 端口就绪重试定时器、Electron 首次下载的进行中 Promise、卸载标记、无图形环境只警告一次。
 * 它们以前散在 index.ts 里，和外键接线混在一起；现在状态、串行队列、等待旧进程退出的规矩都在这一份里，
 * 宿主只交出「宠物有几只 / 端口多少 / 环境变量填什么 / 怎么造 HelperProcess」。
 */
import type { BridgeHandler } from '../helper-process';

export interface HelperLogger {
  info?(message: string): void;
  warn?(message: string): void;
}

/** 宿主能做的三件事：起、停、停完等它真退干净 */
export interface HelperHandle {
  start(): void;
  stop(reason?: string): void;
  stopAndWait(reason: string): Promise<void>;
}

/** 造一个 helper 需要的全部输入（env 已经拼好，宿主不用知道 DSH_PET_* 的细节） */
export interface HelperSpawn {
  electronPath: string | undefined;
  env: Record<string, string>;
  bridgeHandler: BridgeHandler;
}

export interface HelperLauncherDeps {
  /** 现在有没有宠物（一只都没有就不起壳） */
  hasAnyPet(): boolean;
  /** webServer 的端口；还没监听时是 0 */
  port(): number;
  /** 已鉴权站点地址（含启动令牌，只许进子进程环境变量） */
  siteUrl(origin: string): string;
  /** 渲染端拿成品配置的地址 */
  configUrl(origin: string): string;
  /** 宿主形态：desktop = DSH 桌面应用，site = 浏览器 */
  openTarget(): 'desktop' | 'site';
  /** 透传给壳的宠物列表（[{id,size}]） */
  pets(): unknown;
  /** 只有独立版才有的托盘两项（设置 / 退出 / 令牌），插件模式回空对象 */
  trayEnv(): Record<string, string>;
  /** 壳的管道请求 → 和 HTTP 同一份业务路由 */
  bridge: BridgeHandler;
  /** 造 HelperProcess（测试注入假件） */
  spawn(spawned: HelperSpawn, logger: HelperLogger): HelperHandle;
  logger: HelperLogger;
  hasDisplay(): boolean;
  resolveElectron(): string | undefined;
  ensureElectron(): Promise<string | undefined>;
  defaultElectronExe(): string;
  /** 配置变了：重解析桌面宠物（display / size） */
  refreshDesktop(): void;
  /** 端口还没就绪时多久重试一次，默认 500ms */
  retryDelayMs?: number;
}

export interface HelperLauncher {
  /** 探测 Electron（缺了就进程内异步下载），就绪后拉起 */
  start(): void;
  /** 用已确认存在的 Electron 路径拉起（已被 start 挡住时什么也不做） */
  launch(electronPath: string | undefined): void;
  stop(reason?: string): void;
  /** 停完等旧进程真退出（配置变更的「停旧起新」专用） */
  stopAndWait(reason: string): Promise<void>;
  /** 宠物配置变了：串行地「重解析 → 停旧 → 起新」 */
  sync(): Promise<void>;
  /** 插件卸载：标记不再拉起，并停掉当前壳 */
  dispose(reason?: string): void;
  /** 当前有没有壳（测试与状态快照用） */
  running(): boolean;
}

const DEFAULT_RETRY_MS = 500;

export function createHelperLauncher(deps: HelperLauncherDeps): HelperLauncher {
  const retryDelayMs = deps.retryDelayMs ?? DEFAULT_RETRY_MS;
  const logger = deps.logger;
  let helper: HelperHandle | undefined;
  let retryTimer: NodeJS.Timeout | undefined;
  let electronEnsure: Promise<void> | undefined;
  let disposed = false;
  /** 「无图形环境」提示只在进程生命周期内打一次，避免守护循环刷屏 */
  let displayWarned = false;
  /** 连续保存会触发多次重启：串起来，别让两个壳同时起来（issue #64） */
  let queue: Promise<void> = Promise.resolve();

  const clearRetry = (): void => {
    if (retryTimer === undefined) return;
    clearTimeout(retryTimer);
    retryTimer = undefined;
  };

  const launch = (electronPath: string | undefined): void => {
    if (helper !== undefined || disposed) return;
    // 【哥哥 m02464 选 A】只要有宠物就拉起壳：隐藏桌宠后冷启动时，托盘是唯一能把宠物切回桌面的入口。
    if (!deps.hasAnyPet()) return;
    const port = deps.port();
    if (port <= 0) {
      // webServer 可能尚未完成监听（OS 分配端口时 port 短暂为 0）：延迟重试。
      if (retryTimer === undefined) {
        retryTimer = setTimeout(() => {
          retryTimer = undefined;
          launch(electronPath);
        }, retryDelayMs);
        retryTimer.unref?.();
      }
      return;
    }
    const origin = `http://127.0.0.1:${port}`;
    const env: Record<string, string> = {
      DSH_PET_CONFIG_URL: deps.configUrl(origin),
      DSH_PET_SITE_URL: deps.siteUrl(origin),
      DSH_PET_OPEN_TARGET: deps.openTarget(),
      DSH_PET_SCALE: '1',
      DSH_PET_BRIDGE: '1',
      DSH_PET_PETS: JSON.stringify(deps.pets()),
      ...deps.trayEnv(),
    };
    const spawned = deps.spawn({ electronPath, env, bridgeHandler: deps.bridge }, logger);
    helper = spawned;
    try {
      spawned.start(); // 起起来以后即使桌面宠物清零也留着：托盘常驻，可随时切回来
      logger.info?.(`dsh-pet desktop helper started (config: ${env.DSH_PET_CONFIG_URL ?? ''})`);
    } catch (error) {
      logger.warn?.(`dsh-pet desktop helper start failed: ${error instanceof Error ? error.message : String(error)}`);
      helper = undefined;
    }
  };

  const start = (): void => {
    if (helper !== undefined || electronEnsure !== undefined || disposed) return;
    if (!deps.hasAnyPet()) return;
    // 无图形显示环境（Linux 服务器 / 容器）：直接放弃，不探测、不下载、不拉起。
    // 否则 Electron 会「拉起即崩」，被守护循环反复重启并刷满 core dump。
    if (!deps.hasDisplay()) {
      if (!displayWarned) {
        displayWarned = true;
        logger.warn?.(
          '[dsh-pet] 未检测到图形显示环境（DISPLAY/WAYLAND_DISPLAY 均为空），已跳过桌面宠物。' +
            '浏览器内宠物不受影响；如需在服务器上启用桌面模式，请配置 Xvfb 后设置 DSH_PET_DESKTOP_FORCE=1。',
        );
      }
      return;
    }
    const found = deps.resolveElectron();
    if (found !== undefined) {
      launch(found);
      return;
    }
    console.warn(`[dsh-pet] Electron not found, downloading to ${deps.defaultElectronExe()} ...`);
    electronEnsure = deps.ensureElectron()
      .then((path) => {
        if (path !== undefined) {
          launch(path);
        } else {
          console.warn(
            '[dsh-pet] Electron download failed; desktop pet unavailable. Set DSH_PET_ELECTRON_PATH and restart, or retry later.',
          );
        }
      })
      .finally(() => {
        electronEnsure = undefined;
      });
  };

  const stop = (reason = 'settings-change'): void => {
    clearRetry();
    helper?.stop(reason);
    helper = undefined;
  };

  const stopAndWait = async (reason: string): Promise<void> => {
    clearRetry();
    const old = helper;
    helper = undefined;
    await old?.stopAndWait(reason);
  };

  const sync = (): Promise<void> => {
    queue = queue
      .then(async () => {
        deps.refreshDesktop();
        await stopAndWait('desktop-config-change');
        start();
      })
      .catch((error: unknown) => {
        logger.warn?.(`[dsh-pet] 重启桌面 Helper 失败：${error instanceof Error ? error.message : String(error)}`);
      });
    return queue;
  };

  return {
    start,
    launch,
    stop,
    stopAndWait,
    sync,
    dispose(reason = 'dsh-host-stop'): void {
      disposed = true;
      stop(reason);
    },
    running: () => helper !== undefined,
  };
}
