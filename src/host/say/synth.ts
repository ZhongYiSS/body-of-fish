/**
 * 提前合成池（半流式）：生成还在流式的时候，第一句往往先定型了 —— 先开跑合成，
 * 等播放侧来取时多半已经好了。这一两秒就是这么省下的。
 *
 * 【11-26 模块化第 50 步】从 index.ts 搬出来：以前 `synthLine` / `synthWarm` /
 * `pruneWarmSynth` / `warmSynth` / `takeWarmSynth` 五只函数 + 一个 Map + 一个常量散在宿主里，
 * 只能靠「读源码包含某行」来验收。现在池子自带状态，能单测「同一句只合成一次」。
 */

export interface SynthClip {
  audio: Uint8Array;
  mime: string;
}

export interface SynthCacheDeps {
  /** 真去合成一句（嗓子那边）；抛错由池子吞掉当失败。 */
  speak(text: string): Promise<SynthClip | null>;
  /** 嗓子接上没：没接上就别预热（播放侧也不会合成，提前跑纯属白花 CPU）。 */
  ready(): boolean;
  /** 预热留痕（宿主写 logs/mouth.log，tag=warm）。 */
  note(line: string): void;
  /** 合成异常留痕（宿主写 logs/mouth.log，tag=voice）。 */
  issue(line: string): void;
  /** 池子过期时间，默认 60 秒。 */
  ttlMs?: number;
  now?(): number;
}

export interface SynthCache {
  /** 合成一句（带体积校验）：极短句 SAPI 会合成出只有文件头的空 wav，太小重试一次。 */
  synth(line: string): Promise<SynthClip | null>;
  /** 喊一声「这句先合成着」：同一句只跑一次，重复喊不重来。 */
  warm(line: string): void;
  /** 播放侧取货：取到就从池子里拿掉（同一句只享受一次提前合成）。 */
  take(line: string): Promise<SynthClip | null> | undefined;
}

export const SYNTH_WARM_TTL_MS = 60_000;
/** 小于这个字节数就当没合成出来（SAPI 对单字会回 46 字节的空 wav）。 */
export const SYNTH_MIN_BYTES = 2_000;

const trimSay = (line: string): string => String(line ?? '').trim();
const head = (line: string): string => (trimSay(line) === '' ? '' : trimSay(line).slice(0, 24));

export function createSynthCache(deps: SynthCacheDeps): SynthCache {
  const ttlMs = deps.ttlMs ?? SYNTH_WARM_TTL_MS;
  const now = deps.now ?? ((): number => Date.now());
  const pool = new Map<string, { at: number; job: Promise<SynthClip | null> }>();

  const once = async (line: string): Promise<SynthClip | null> => {
    try {
      const said = await deps.speak(line);
      if (said === null || said.audio.byteLength < SYNTH_MIN_BYTES) {
        deps.issue(`synth-thin bytes=${said?.audio.byteLength ?? 0} say=${head(line)}`);
        return null;
      }
      return said;
    } catch {
      return null;
    }
  };

  const synth = async (line: string): Promise<SynthClip | null> => (await once(line)) ?? (await once(line));

  const prune = (): void => {
    const at = now();
    for (const [key, hit] of pool) {
      if (at - hit.at > ttlMs) pool.delete(key);
    }
  };

  return {
    synth,
    warm: (line) => {
      const key = trimSay(line);
      if (key === '') return;
      if (!deps.ready()) return;
      prune();
      if (pool.has(key)) return;
      deps.note(`start chars=${key.length} say=${key.slice(0, 24)}`);
      pool.set(key, { at: now(), job: synth(key) });
    },
    take: (line) => {
      const key = trimSay(line);
      const hit = pool.get(key);
      if (hit === undefined) {
        deps.note(`miss chars=${key.length} say=${key.slice(0, 24)}`);
        return undefined;
      }
      deps.note(`hit waited=${now() - hit.at}ms chars=${key.length}`);
      pool.delete(key);
      return hit.job;
    },
  };
}
