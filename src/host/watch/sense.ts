/**
 * sense.ts —— 看护的「事件驱动版」：不再 12fps 常驻，改用传感器的 1fps 小图。
 *
 * 与 watch-mode.ts 的关系：
 *   - 对外返回同一个 WatchHandle，index.ts 换工厂即可；
 *   - 选帧口径仍是 cut / mark / floor / first 四条，但阈值按 1fps 重新标定：
 *     · 面积分是「这一秒变了多少格」，不再按帧累加；
 *     · 累计积分 need = integralLight × 1fps × integralSec；
 *     · cut 也受档位 minGapSec 管（1fps 下不挡的话会一秒一张）。
 *   - 只有真要交付时才向传感器要整图；要裁窗口就把 crop 滤镜带进同一趟抓屏，
 *     不做「整图 JPEG 再裁」的二次编码。
 */
import { cropFilter } from '../screen-crop';
import { SENSE_FPS, SenseCancelled, type SenseSample, type SenseSensor } from '../see/sensor';
import {
  WATCH_FIRST_SHOT_SEC,
  idleStopReason,
  markDue,
  normalizeTuning,
  stillStopDecision,
  type WatchHandle,
  type WatchOptions,
  type WatchPace,
  type WatchSheetMeta,
  type WatchTuning,
} from '../watch-mode';

export interface SenseWatchOptions extends Omit<WatchOptions, 'ffmpegPath'> {
  readonly sensor: SenseSensor;
  /** 现在几点（测试用）；不传用 Date.now */
  readonly now?: () => number;
}

export function createSenseWatch(options: SenseWatchOptions): WatchHandle {
  const sensor = options.sensor;
  const now = options.now ?? Date.now;
  const log = (message: string): void => {
    try {
      (options.log ?? (() => {}))(message);
    } catch {
      // 日志失败不影响看护
    }
  };
  const idleStopSec = options.idleStopSec ?? 15 * 60;
  const stillStopSec = options.stillStopSec ?? 15 * 60;

  let tuning = normalizeTuning(options.tuning);
  let pace: WatchPace = 'normal';
  let running = false;
  let generation = 0;
  let unsubscribe: (() => void) | null = null;
  let sampleTimer: ReturnType<typeof setInterval> | undefined;

  let delivered = 0;
  let lastDeliverAt: number | null = null;
  let startedAt = 0;
  let lastChangeAt = 0;
  let lastMarkAtSec = -99;
  let acc = 0;
  let dirty = false;
  let lastScoreSeen = 0;
  let samplesSeen = 0;
  let delivering = false;
  /** 上一次发起交付的时刻：识图失败时别每秒重试 */
  let lastAttemptAt = 0;

  function clearTimers(): void {
    if (sampleTimer !== undefined) {
      clearInterval(sampleTimer);
      sampleTimer = undefined;
    }
  }

  function stop(reason: string): void {
    if (!running && unsubscribe === null) return;
    running = false;
    generation += 1;
    clearTimers();
    if (unsubscribe !== null) {
      unsubscribe();
      unsubscribe = null;
    }
    sensor.release('watch');
    log('[watch] 停下（' + reason + '）');
  }

  async function deliver(reason: WatchSheetMeta['reason'], score: number, sample: SenseSample): Promise<void> {
    if (delivering) return;
    delivering = true;
    const mine = generation;
    const index = delivered + 1;
    lastAttemptAt = sample.at;
    // 发起就先把这一笔账销掉：失败不重放同一张（否则静态屏 + 识图 500 会每秒烧一次）。
    dirty = false;
    acc = 0;
    try {
      let filter: string | null = null;
      try {
        const target = options.cropTarget?.() ?? null;
        filter = cropFilter(target);
      } catch (error) {
        log('[watch] 取窗口失败，这一张整屏：' + (error instanceof Error ? error.message : String(error)));
      }
      const snap = await sensor.snapshot('watch', filter ?? undefined);
      if (mine !== generation || !running) return;
      const meta: WatchSheetMeta = {
        reason,
        kind: 'single',
        cropped: filter !== null,
        offsetsSec: [0],
        index,
        score: reason === 'floor' || reason === 'first' ? 0 : Number(score.toFixed(2)),
        shotAtMs: snap.at,
      };
      await options.onSheet(snap.image, meta);
      if (mine !== generation || !running) return;
      delivered = index;
      lastDeliverAt = sample.at;
      lastMarkAtSec = (sample.at - startedAt) / 1000;
      log('[watch] 出图 #' + index + ' ' + reason + ' t=' + ((sample.at - startedAt) / 1000).toFixed(1)
        + 's score=' + meta.score.toFixed(2) + ' ' + (meta.cropped ? '裁剪' : '整屏'));
    } catch (error) {
      if (error instanceof SenseCancelled) {
        log('[watch] 出图取消（传感器已停）');
      } else {
        log('[watch] 出图失败：' + (error instanceof Error ? error.message : String(error)));
      }
    } finally {
      delivering = false;
    }
  }

  function onSample(sample: SenseSample): void {
    if (!running) return;
    samplesSeen += 1;
    lastScoreSeen = sample.score;
    if (sample.changed) lastChangeAt = sample.at;
    const nowSec = (sample.at - startedAt) / 1000;
    const sinceDeliverSec = lastDeliverAt === null ? nowSec : (sample.at - lastDeliverAt) / 1000;
    const profile = tuning.paces[pace];
    const canAttempt = sample.at - lastAttemptAt >= profile.minGapSec * 1000;

    if (sample.changed) {
      acc += sample.score;
      dirty = true;
    }

    let reason: WatchSheetMeta['reason'] | null = null;
    if (sample.cut && sinceDeliverSec >= profile.minGapSec) {
      reason = 'cut';
    } else if (delivered === 0 && nowSec >= WATCH_FIRST_SHOT_SEC) {
      reason = 'first';
    } else if (
      markDue(acc, tuning.integralLight * SENSE_FPS * profile.integralSec, nowSec, lastMarkAtSec, profile.minGapSec)
      && sinceDeliverSec >= profile.minGapSec
    ) {
      reason = 'mark';
    } else if (dirty && sinceDeliverSec >= profile.floorSec) {
      // 完全没变化时 floor 不出图：dirty 只在真变过之后才为 true，和旧版一致
      reason = 'floor';
    }

    // 失败后至少隔一档最短间隔再试；但采样/静止/兜底的账照记
    if (reason !== null && canAttempt) void deliver(reason, sample.score, sample);

    const still = stillStopDecision(lastChangeAt, stillStopSec, sample.at, options.shouldStillStop);
    if (still !== 'wait') {
      const span = stillStopSec >= 60 ? Math.round(stillStopSec / 60) + ' 分钟' : Math.round(stillStopSec) + ' 秒';
      if (still === 'extend') {
        lastChangeAt = sample.at;
        log('[watch] 连续 ' + span + '没变化，但刚有人找过她，继续看');
      } else {
        log('[watch] 连续 ' + span + '没变化，自己停了');
        stop('画面太久没变化');
        options.onStillStop?.();
        return;
      }
    }

    const idle = idleStopReason(lastDeliverAt, startedAt, sample.at, idleStopSec);
    if (idle !== null) {
      log(idle === 'never' ? '[watch] 一直没动静，自己停了' : '[watch] 太久没动静，自己停了');
      stop(idle === 'never' ? '一直没交付' : '太久没交付');
    }
  }

  function start(nextPace: WatchPace = 'normal'): { ok: true } | { ok: false; message: string } {
    if (running) stop('换档/重启');
    generation += 1;
    running = true;
    pace = nextPace;
    delivered = 0;
    lastDeliverAt = null;
    startedAt = now();
    lastChangeAt = startedAt;
    lastMarkAtSec = -99;
    acc = 0;
    dirty = false;
    lastScoreSeen = 0;
    samplesSeen = 0;
    delivering = false;
    lastAttemptAt = startedAt - 60_000;
    const mine = generation;
    sensor.acquire('watch');
    unsubscribe = sensor.subscribe((sample) => {
      if (mine !== generation) return;
      onSample(sample);
    });
    clearTimers();
    sampleTimer = setInterval(() => {
      if (!running || mine !== generation) return;
      if (samplesSeen > 0) return;
      if (now() - startedAt < 30_000) return;
      log('[watch] 30 秒没有采样，抓屏可能没起来');
      stop('采样断了');
      options.onCaptureLost?.();
    }, 5_000);
    sampleTimer.unref?.();
    log('[watch] 启动 事件驱动 @' + SENSE_FPS + 'fps 采样 节奏=' + pace + '（整屏/窗口）');
    return { ok: true };
  }

  return {
    start,
    stop() {
      stop('手动停止');
    },
    setPace(next: WatchPace) {
      if (!running) {
        pace = next;
        return { ok: true };
      }
      return start(next);
    },
    setTuning(next?: Partial<WatchTuning> | null) {
      const before = JSON.stringify(tuning);
      tuning = normalizeTuning(next);
      if (JSON.stringify(tuning) !== before) {
        log('[watch] 调参：突变 ' + tuning.cutAbs + '/' + tuning.cutSpike + 'x/' + tuning.cutMinGapSec
          + 's 累计 ' + tuning.integralLight + ' 尺寸 ' + tuning.stillWidth + '×' + tuning.stillHeight);
      }
    },
    tuning() {
      return tuning;
    },
    status() {
      return {
        running,
        pace,
        delivered,
        lastDeliverAt,
        score: Number(lastScoreSeen.toFixed(2)),
      };
    },
    deliveredCount() {
      return delivered;
    },
  };
}
