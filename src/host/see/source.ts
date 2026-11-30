/**
 * source.ts —— 传感器的真实驱动：一条 1fps 的 64×36 灰度流 + 按需整图。
 *
 * 为什么不用 watch-mode 那条 12fps 流：
 *   12fps 每帧 4.4MB，光是解码/缩放就吃掉大半核；1fps 小图只在 ffmpeg 内部缩一次，
 *   Node 端每秒只收 2304 字节。要整图时再起一次单帧抓取，按交付次数付费。
 *
 * 重启策略：流断了（ffmpeg 退出/卡住没帧）按 1s→2s→5s→10s→30s 退避重起；
 * 连续稳定 60 秒后把退避清零，避免一次抖动就永久慢重试。
 */
import { spawn, type ChildProcess } from 'node:child_process';

import { captureJpeg, currentUsesDdagrab, resolvedFfmpeg } from '../capture';
import { ddaInput, ddaVf } from '../capture-source';
import { SENSE_BYTES, SENSE_FPS, SENSE_H, SENSE_W, type SenseDriver } from './sensor';

const DEFAULT_RESTART_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;
const STALL_MS = 6_000;

export interface SenseDriverOptions {
  readonly ffmpegPath?: string;
  readonly fps?: number;
  readonly log?: (message: string) => void;
  readonly restartMs?: readonly number[];
}

export function createFfmpegSenseDriver(options: SenseDriverOptions = {}): SenseDriver {
  const fps = Math.max(0.2, Math.min(5, options.fps ?? SENSE_FPS));
  const log = (message: string): void => {
    try {
      (options.log ?? (() => {}))(`[sense:ffmpeg] ${message}`);
    } catch {
      // 日志失败不影响采样
    }
  };
  const restartMs = options.restartMs && options.restartMs.length > 0 ? options.restartMs : DEFAULT_RESTART_MS;
  const bin = (): string => options.ffmpegPath?.trim() || resolvedFfmpeg();

  let child: ChildProcess | null = null;
  let stopped = true;
  let onSample: ((thumb: Uint8Array, at: number) => void) | null = null;
  let onError: ((message: string) => void) | null = null;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let stallTimer: ReturnType<typeof setInterval> | undefined;
  let restartIndex = 0;
  let lastFrameAt = 0;
  let startedAt = 0;
  let pending: Buffer = Buffer.alloc(0);

  function clearTimers(): void {
    if (restartTimer !== undefined) {
      clearTimeout(restartTimer);
      restartTimer = undefined;
    }
    if (stallTimer !== undefined) {
      clearInterval(stallTimer);
      stallTimer = undefined;
    }
  }

  function scheduleRestart(reason: string): void {
    if (stopped || restartTimer !== undefined) return;
    const delay = restartMs[Math.min(restartIndex, restartMs.length - 1)] ?? 30_000;
    restartIndex += 1;
    onError?.(reason);
    log(`${reason}；${Math.round(delay / 1000)} 秒后重起`);
    restartTimer = setTimeout(() => {
      restartTimer = undefined;
      if (!stopped) spawnStream();
    }, delay);
    restartTimer.unref?.();
  }

  function spawnStream(): void {
    if (stopped) return;
    const useDda = currentUsesDdagrab();
    const args = [
      '-hide_banner', '-loglevel', 'error',
      ...ddaInput(fps, useDda),
      '-vf', ddaVf(`scale=${SENSE_W}:${SENSE_H}:flags=fast_bilinear,format=gray`, useDda),
      '-pix_fmt', 'gray',
      '-f', 'rawvideo',
      'pipe:1',
    ];
    let err = '';
    let closed = false;
    let proc: ChildProcess;
    try {
      proc = spawn(bin(), args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      scheduleRestart(`起流失败：${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    child = proc;
    startedAt = Date.now();
    lastFrameAt = startedAt;
    pending = Buffer.alloc(0);

    proc.stdout?.on('data', (chunk: Buffer) => {
      pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
      while (pending.length >= SENSE_BYTES) {
        const frame = pending.subarray(0, SENSE_BYTES);
        pending = pending.subarray(SENSE_BYTES);
        lastFrameAt = Date.now();
        if (lastFrameAt - startedAt > 60_000) restartIndex = 0;
        onSample?.(Uint8Array.from(frame), lastFrameAt);
      }
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      if (err.length < 4_000) err += chunk.toString();
    });
    proc.on('error', (error) => {
      if (closed) return;
      closed = true;
      child = null;
      scheduleRestart(`流进程错误：${error.message}`);
    });
    proc.on('close', (code) => {
      if (closed) return;
      closed = true;
      child = null;
      if (stopped) return;
      const detail = err.trim();
      scheduleRestart(`流退出 ${code ?? '?'}${detail === '' ? '' : `：${detail}`}`);
    });

    clearInterval(stallTimer);
    stallTimer = setInterval(() => {
      if (stopped || child !== proc) return;
      if (Date.now() - lastFrameAt < STALL_MS) return;
      log(`流 ${Math.round((Date.now() - lastFrameAt) / 1000)} 秒没有新帧，掐掉重起`);
      try {
        proc.kill();
      } catch {
        // 已经退了
      }
    }, 2_000);
    stallTimer.unref?.();
    log(`采样流启动 ${SENSE_W}×${SENSE_H} @${fps}fps（${useDda ? 'ddagrab' : 'gdigrab'}）`);
  }

  return {
    start(nextSample, nextError) {
      if (!stopped) return;
      stopped = false;
      onSample = nextSample;
      onError = nextError;
      restartIndex = 0;
      spawnStream();
    },
    stop() {
      stopped = true;
      clearTimers();
      const proc = child;
      child = null;
      if (proc !== null) {
        try {
          proc.kill();
        } catch {
          // 已经退了
        }
      }
      onSample = null;
      onError = null;
      pending = Buffer.alloc(0);
    },
    async capture(filter?: string): Promise<Buffer> {
      return captureJpeg({
        ...(options.ffmpegPath === undefined ? {} : { ffmpegPath: options.ffmpegPath }),
        ...(filter === undefined || filter.trim() === '' ? {} : { filter }),
      });
    },
  };
}
