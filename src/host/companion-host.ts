/**
 * 陪伴模式的**宿主适配层**：把 companion.ts 里那些"注入进来的副作用"落到真实实现上。
 *
 * companion.ts 自己是干净的（不碰网络、不碰文件、不 import shared），
 * 真正截屏、识图、冒泡、出声都在这里接：
 *
 *   截屏  → ffmpeg gdigrab，抓一张 PNG（给识图看）+ 一张 64×36 灰度 raw（算指纹）
 *   识图  → services.eyes.look（模型网关的 vision 后端，本地/网络都行）
 *   冒泡  → services.bubble.say（对外服务，Sticky 语义与手点一样）
 *   出声  → services.voice.speak（tts 后端）→ 播放用 ffplay
 *
 * 为什么截两次：指纹要的是**同一时刻**的小图（省内存、算得快），识图要的是能看清的整图。
 * 一次 ffmpeg 只能出一样，所以并发跑两个进程；只有陪伴开着的时候才会跑（默认关）。
 */
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { captureGray, captureJpegFile } from './capture';
import { THUMB_BYTES } from './companion';
import type { SenseSensor } from './see/sensor';

export interface ScreenCapture {
  /** 64×36 灰度 rawvideo（2304 字节），给 companion 算指纹 */
  capture(): Promise<Uint8Array>;
  /** 最近一次截到的整图路径（识图用）；还没截过 → undefined */
  lastShotPath(): string | undefined;
  /**
   * 只截整图，**返回这一张自己的路径**（不读共享的 lastShotPath）。
   *
   * 【11-27 哥哥 m09040 报「有时候看到的图片是老的」】原来一眼看也是「capture() 之后问
   * lastShotPath()」，而那时候全图叫 `shot-<seq%4>.jpg`——四条路一起用它、还只有 4 个槽位，
   * 慢读者（识图 / 对话模型 / 桥 / 按住等一句话）拿到手的经常是别的那张。这里各拍各的，
   * 名字带毫秒，谁也不用猜「最新是哪张」。
   */
  captureStill(): Promise<string>;
}

/** 目录里最多留这么几张全图（多出来的旧图在截完就删） */
export const SHOT_KEEP = 60;

/** 截图文件名里的时间戳：本地时分秒毫秒，好读也好排序 */
function stampOf(atMs: number): string {
  const d = new Date(atMs);
  const p = (n: number, width = 2): string => String(n).padStart(width, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

/**
 * 一张全图的名字。**必须唯一**：名字就是「这是哪一刻」的证据，重名等于两张图打架。
 * （纯函数，方便单测；序列号只是同一毫秒内的保险。）
 */
export function shotFileName(atMs: number, seq: number): string {
  return `look-${stampOf(atMs)}-${String(seq % 1000).padStart(3, '0')}.jpg`;
}

/** 只留最近 keep 张 look-*.jpg；删不掉的（被别人占着）就算了，下次再说 */
export function pruneShots(dir: string, keep = SHOT_KEEP): void {
  try {
    const names = readdirSync(dir)
      .filter((name) => name.startsWith('look-') && name.endsWith('.jpg'))
      .sort();
    const drop = names.length - keep;
    for (let i = 0; i < drop; i += 1) {
      try {
        rmSync(join(dir, names[i] as string), { force: true });
      } catch {
        /* 这一张删不掉不影响截图 */
      }
    }
  } catch {
    /* 目录读不出来就别管了 */
  }
}

export interface ScreenCaptureOptions {
  /** ffmpeg 可执行文件；缺省用 PATH 里的 ffmpeg */
  ffmpegPath?: string;
  /** 工作目录（临时图存这里，退出不清也无所谓，覆盖写） */
  dir: string;
  /** 全屏截图的宽度；不传就按屏幕宽现算（1536 / 宽屏 1920），高度按比例 */
  width?: number;
  /**
   * 统一的传感器。传了以后不再自己起两次 ffmpeg：
   *   · capture() = 一次整图快照 + 流里最新的 64×36 指纹；
   *   · captureStill() = 一次整图快照。
   * 采样流由传感器的 owner 计数决定起停（陪伴 start/stop 会 acquire/release）。
   */
  sensor?: SenseSensor;
}

/**
 * 造一个"截屏 + 保全图"的实现。
 *
 * 注意：**这是本机会碰硬件的能力**，所以只在陪伴模式真的开着时才会被调用；
 * 默认配置里陪伴是关的，不会有人偷偷截屏。
 */
export function createScreenCapture(options: ScreenCaptureOptions): ScreenCapture {
  const ffmpeg = options.ffmpegPath?.trim() || 'ffmpeg';
  const dir = options.dir;
  const width = options.width;
  const sensor = options.sensor;
  let shot: string | undefined;
  let seq = 0;

  /** 全图这一张的新路径（名字唯一，不覆盖别人） */
  const nextShotPath = (): string => {
    seq += 1;
    return join(dir, shotFileName(Date.now(), seq));
  };
  const grabJpeg = async (jpg: string): Promise<void> => {
    mkdirSync(dir, { recursive: true });
    // 老版本留下的 shot-N.jpg / shot-N.png 不再写了，碰见就顺手清掉（哥哥 m32229：「该合并的合并」）。
    // 注意：**只清这 4 个老名字**，别碰 look-*.jpg——那是新名字，留着给慢读者看。
    for (let i = 0; i < 4; i += 1) {
      rmSync(join(dir, `shot-${i}.png`), { force: true });
      rmSync(join(dir, `shot-${i}.jpg`), { force: true });
    }
    await captureJpegFile({ ffmpegPath: ffmpeg, file: jpg, ...(width === undefined ? {} : { width }) });
    pruneShots(dir);
    shot = jpg;
  };

  return {
    async capture(): Promise<Uint8Array> {
      if (sensor !== undefined) {
        const snap = await sensor.snapshot('companion');
        if (snap.path !== '') shot = snap.path;
        return Uint8Array.from(snap.thumb);
      }
      mkdirSync(dir, { recursive: true });
      seq += 1;
      // 识图看的那张改 JPEG（2026-11-20 m31592）：1536~1920 宽、qv4，约 320~460KB，
      // 比原来 960 宽的 PNG 又清楚又小。算指纹的小图仍是 raw（2304 字节）。
      // 【11-27】整图**名字唯一**（毫秒 + 序号），不再 4 个槽位轮回——见 captureStill 的注释。
      const jpg = join(dir, shotFileName(Date.now(), seq));
      // 【11-20 体检】指纹（2304 字节的灰度小图）和给人看的截图原来混在同一层，
      // 翻目录时一堆 .raw 看不出哪个是图。挪进 thumbs/，顺手清掉老位置留下的那 4 个。
      const thumbDir = join(dir, 'thumbs');
      mkdirSync(thumbDir, { recursive: true });
      for (let i = 0; i < 4; i += 1) rmSync(join(dir, `thumb-${i}.raw`), { force: true });
      const raw = join(thumbDir, `thumb-${seq % 4}.raw`);
      // 两个进程并发：一个出能看的整图，一个出算指纹的小图（都走 capture.ts，超时一致）
      await Promise.all([
        grabJpeg(jpg),
        captureGray({ ffmpegPath: ffmpeg, file: raw }),
      ]);
      const bytes = readFileSync(raw);
      if (bytes.byteLength < THUMB_BYTES) {
        throw new Error(`截图太小：${bytes.byteLength} 字节（期望 ${THUMB_BYTES}）`);
      }
      return new Uint8Array(bytes.subarray(0, THUMB_BYTES));
    },
    lastShotPath(): string | undefined {
      return shot;
    },
    async captureStill(): Promise<string> {
      if (sensor !== undefined) {
        const snap = await sensor.snapshot('look');
        if (snap.path !== '') {
          shot = snap.path;
          return snap.path;
        }
      }
      const jpg = nextShotPath();
      await grabJpeg(jpg);
      return jpg;
    },
  };
}
