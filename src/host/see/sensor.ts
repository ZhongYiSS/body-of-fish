/**
 * sensor.ts —— 唯一的一双眼睛：常驻 1fps 小图采样 + 按需整图。
 *
 * 为什么拆成「采样」和「快照」两层：
 *   · 12fps 常驻流每帧都要拷贝 1536×960×3（4.4MB），CPU 大头全在 ffmpeg 解码/缩放；
 *   · 真正决定「要不要看图」只需要 64×36 的灰度小图，1fps 就够；
 *   · 只有真要交付时才抓一张整图（约 300KB JPEG）。
 * 这样一条事件流同时喂看护/陪伴/一眼看，不用三套抓屏各自烧一份。
 *
 * 生命周期：
 *   - acquire(owner) / release(owner) 是引用计数：看护和陪伴同时开着也只跑一条流；
 *   - stop() 停流但保留传感器（look 仍可 snapshot）；
 *   - dispose() 彻底作废：在途 snapshot 也会 reject，迟到的采样一律丢掉。
 */
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** 小图尺寸：64×36 与旧 watch/companion 的打分网格一致 */
export const SENSE_W = 64;
export const SENSE_H = 36;
export const SENSE_BYTES = SENSE_W * SENSE_H;
/** 采样频率；阈值按这个频率标定，改频率必须重标 */
export const SENSE_FPS = 1;
/** 单格灰度差超过这个值才算「这格变了」 */
export const SENSE_PIXEL_DELTA = 12;
/** 面积分下限：低于它当噪声（1fps 下打字/光标通常 3~8） */
export const SENSE_CHANGE_SCORE = 2;
/** 切点：约 18% 的格子变了（整屏切换/大窗口弹出） */
export const SENSE_CUT_SCORE = 45;

export interface SenseSample {
  /** 采样时刻（epoch ms） */
  readonly at: number;
  /** 64×36 灰度，SENSE_BYTES 字节 */
  readonly thumb: Uint8Array;
  /** 面积分 0–255：变了多少比例的格子 */
  readonly score: number;
  readonly changed: boolean;
  readonly cut: boolean;
}

export interface SenseSnapshot {
  readonly at: number;
  readonly thumb: Uint8Array;
  readonly score: number;
  /** 整屏 JPEG（识图用） */
  readonly image: Buffer;
  /** 落盘路径；写盘失败时为空串 */
  readonly path: string;
}

export interface SenseDriver {
  /** 起流；onSample 可能每秒调用一次，onError 表示这条流断了（实现方负责重试） */
  start(onSample: (thumb: Uint8Array, at: number) => void, onError: (message: string) => void): void;
  stop(): void;
  /** 抓一张整屏 JPEG（可带裁剪滤镜）；实现方自己处理 ffmpeg 超时 */
  capture(filter?: string): Promise<Buffer>;
}

export interface SenseStatus {
  readonly running: boolean;
  readonly owners: readonly string[];
  readonly samples: number;
  readonly changes: number;
  readonly cuts: number;
  readonly captures: number;
  readonly lastSampleAt: number | null;
  readonly lastCaptureAt: number | null;
  readonly lastScore: number;
  readonly streamError: string | null;
}

export interface SenseSensorOptions {
  readonly driver: SenseDriver;
  /** 快照落盘目录；不存在会自动建 */
  readonly dir: string;
  readonly now?: () => number;
  readonly log?: (message: string) => void;
  readonly changeScore?: number;
  readonly cutScore?: number;
  /** 落盘保留多少张；默认 80 */
  readonly keepFiles?: number;
}

export interface SenseSensor {
  acquire(owner: string): void;
  release(owner: string): void;
  subscribe(fn: (sample: SenseSample) => void): () => void;
  latest(): SenseSample | null;
  /** 按需抓一张整图；filter 用于看护裁窗口（同一趟 ffmpeg 完成，不二次编码） */
  snapshot(reason?: string, filter?: string): Promise<SenseSnapshot>;
  /** 停采样流，但传感器仍可 snapshot */
  stop(): void;
  /** 彻底作废；在途 snapshot 全部 reject */
  dispose(): void;
  status(): SenseStatus;
}

/** 取消哨兵：调用方用它区分「被停掉」和「真的抓图失败」 */
export class SenseCancelled extends Error {
  constructor(message = 'sense cancelled') {
    super(message);
    this.name = 'SenseCancelled';
  }
}

/**
 * 两张 64×36 灰度图的面积分：多少比例的格子变了 × 255。
 * 不做运动补偿——1fps 下补偿会把「真的换了一屏」也吃掉；宁可对滚动网页敏感一点。
 */
export function frameScore(prev: Uint8Array | null, next: Uint8Array): number {
  if (prev === null || prev.length !== next.length || next.length === 0) return 0;
  let changed = 0;
  for (let i = 0; i < next.length; i += 1) {
    if (Math.abs(next[i]! - prev[i]!) >= SENSE_PIXEL_DELTA) changed += 1;
  }
  return Math.round((changed / next.length) * 255);
}

function stamp(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-${String(date.getMilliseconds()).padStart(3, '0')}`;
}

export function createSenseSensor(options: SenseSensorOptions): SenseSensor {
  const now = options.now ?? Date.now;
  const log = (message: string): void => {
    try {
      (options.log ?? (() => {}))(`[sense] ${message}`);
    } catch {
      // 日志失败不能把采样带崩
    }
  };
  const changeScore = Math.max(0, Math.min(255, options.changeScore ?? SENSE_CHANGE_SCORE));
  const cutScore = Math.max(changeScore, Math.min(255, options.cutScore ?? SENSE_CUT_SCORE));
  const keepFiles = Math.max(1, Math.round(options.keepFiles ?? 80));

  let running = false;
  let disposed = false;
  /** 流代号：stop/dispose 后迟到的采样靠它丢掉 */
  let streamEpoch = 0;
  let generation = 0;
  const owners = new Set<string>();
  const listeners = new Set<(sample: SenseSample) => void>();

  let prevThumb: Uint8Array | null = null;
  let latestSample: SenseSample | null = null;
  let samples = 0;
  let changes = 0;
  let cuts = 0;
  let captures = 0;
  let lastSampleAt: number | null = null;
  let lastCaptureAt: number | null = null;
  let lastScore = 0;
  let streamError: string | null = null;
  let captureSeq = 0;
  /** 同一滤镜的并发快照合并成一次；不同滤镜各抓各的（看护裁窗 vs 一眼看整屏） */
  const inflight = new Map<string, Promise<SenseSnapshot>>();
  let pruneBusy = false;

  const snapshotDir = options.dir;

  async function prune(): Promise<void> {
    if (pruneBusy) return;
    pruneBusy = true;
    try {
      const names = (await readdir(snapshotDir)).filter((name) => /^sense-.*\.jpg$/.test(name));
      if (names.length <= keepFiles) return;
      const withTime = await Promise.all(names.map(async (name) => {
        try {
          const info = await stat(join(snapshotDir, name));
          return { name, at: info.mtimeMs };
        } catch {
          return { name, at: 0 };
        }
      }));
      withTime.sort((a, b) => a.at - b.at);
      const drop = withTime.slice(0, Math.max(0, withTime.length - keepFiles));
      await Promise.all(drop.map((item) => unlink(join(snapshotDir, item.name)).catch(() => {})));
    } catch {
      // 目录暂时不可读就下次再说
    } finally {
      pruneBusy = false;
    }
  }

  function publish(thumb: Uint8Array, at: number): void {
    if (disposed) return;
    const epoch = streamEpoch;
    const copy = Uint8Array.from(thumb.subarray(0, SENSE_BYTES));
    const score = frameScore(prevThumb, copy);
    prevThumb = copy;
    lastScore = score;
    lastSampleAt = at;
    // 有帧回来就说明流恢复了；别让一次旧错误永久挂在状态里
    streamError = null;
    samples += 1;
    const changed = score >= changeScore;
    const cut = score >= cutScore;
    if (changed) changes += 1;
    if (cut) cuts += 1;
    const sample: SenseSample = { at, thumb: copy, score, changed, cut };
    latestSample = sample;
    if (disposed || epoch !== streamEpoch) return;
    for (const listener of listeners) {
      if (disposed || epoch !== streamEpoch) return;
      try {
        listener(sample);
      } catch (error) {
        log(`订阅者出错：${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  function ensureStream(): void {
    if (disposed || running) return;
    running = true;
    streamError = null;
    const epoch = streamEpoch;
    try {
      options.driver.start((thumb, at) => {
        if (epoch !== streamEpoch) return;
        publish(thumb, at);
      }, (message) => {
        if (epoch !== streamEpoch) return;
        streamError = message;
        log(`采样流出错：${message}`);
      });
    } catch (error) {
      running = false;
      streamError = error instanceof Error ? error.message : String(error);
      log(`采样流起不来：${streamError}`);
    }
  }

  function stopStream(): void {
    if (!running) return;
    running = false;
    streamEpoch += 1;
    try {
      options.driver.stop();
    } catch (error) {
      log(`停流失败：${error instanceof Error ? error.message : String(error)}`);
    }
  }

  function acquire(owner: string): void {
    if (disposed) return;
    const fresh = !owners.has(owner);
    owners.add(owner);
    if (fresh && owners.size === 1) ensureStream();
  }

  function release(owner: string): void {
    if (!owners.delete(owner)) return;
    if (owners.size === 0) stopStream();
  }

  function subscribe(fn: (sample: SenseSample) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function latest(): SenseSample | null {
    return latestSample;
  }

  async function snapshot(reason = 'snapshot', filter?: string): Promise<SenseSnapshot> {
    if (disposed) throw new SenseCancelled('sense disposed');
    const key = filter?.trim() ?? '';
    const existing = inflight.get(key);
    if (existing !== undefined) return existing;
    const mine = generation;
    const seq = ++captureSeq;
    const startedAt = now();
    const falling = (async (): Promise<SenseSnapshot> => {
      const image = await options.driver.capture(filter);
      if (disposed || mine !== generation) throw new SenseCancelled('sense disposed');
      captures += 1;
      lastCaptureAt = now();
      const at = lastSampleAt ?? startedAt;
      const thumb = latestSample?.thumb ?? new Uint8Array(SENSE_BYTES);
      const score = latestSample?.score ?? 0;
      let path = '';
      try {
        await mkdir(snapshotDir, { recursive: true });
        path = join(snapshotDir, `sense-${stamp(new Date(lastCaptureAt))}-${seq}.jpg`);
        await writeFile(path, image);
        void prune();
      } catch (error) {
        log(`快照落盘失败：${error instanceof Error ? error.message : String(error)}`);
      }
      if (disposed || mine !== generation) throw new SenseCancelled('sense disposed');
      log(`快照 ${reason} ${path === '' ? '(未落盘)' : path} ${image.byteLength}B`);
      return { at, thumb, score, image, path };
    })();
    const promise = falling.finally(() => {
      if (inflight.get(key) === promise) inflight.delete(key);
    });
    inflight.set(key, promise);
    return promise;
  }

  function stop(): void {
    stopStream();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    generation += 1;
    stopStream();
    listeners.clear();
    owners.clear();
    inflight.clear();
  }

  function status(): SenseStatus {
    return {
      running,
      owners: [...owners],
      samples,
      changes,
      cuts,
      captures,
      lastSampleAt,
      lastCaptureAt,
      lastScore,
      streamError,
    };
  }

  return { acquire, release, subscribe, latest, snapshot, stop, dispose, status };
}
