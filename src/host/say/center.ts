/**
 * 说话仲裁中心（模块化第 51 步，状态跟着代码走第九刀）。
 *
 * 五条出声路径全部归到这里：对话 / 陪伴 / 一眼看 / 碎碎念 / 桥的 say-loud。
 * ① 同一时刻只有一条在响；② 手动动作是 urgent：掐掉正在播的、清空队列；
 * ③ 排队超过 expireMs（设置页「排队过期」可调）作废；④ 每条 job 有保底闸
 * （合成 30 秒；真的开始出声后换成「音频时长 + 3 秒」）；⑤ 语音 + 气泡 + 表情包
 * 是同一个 job，一起排队、一起收尾。
 *
 * 排队状态机在 `say/pump.ts`；「怎么念」在 `say/loop.ts`；这里只管开念、保底闸、打断。
 */
import { playGuardMs, SYNTH_GUARD_MS, type SpeakPriority } from '../core/speak-center';
import { createSayPump, type PumpDropReason, type PumpSpec, type SayPump, type SpeakOutcome } from './pump';

export type { SpeakOutcome };

export type SpeakSource = 'chat' | 'companion' | 'dsh' | 'look' | 'mutter';
export type BubbleSource = 'chat' | 'companion';

export interface SpeakSpec extends PumpSpec {
  image?: string;
  /** 要不要出声；false = 只冒泡（陪伴的独立开关走这里） */
  voice: boolean;
  /** 嗓子不可用 / 只冒泡时的气泡时长 */
  fallbackMs: number;
  source: SpeakSource;
  petId: string;
  /** 气泡级别：1 = 碎碎念，2 = 陪伴/一眼看，3 = 对话（缺省按 source 推） */
  level?: number;
  /** clip 专用：已经合成好的音频 */
  audio?: Uint8Array;
  mime?: string;
  /** clip 的音频时长（毫秒），用来算上限 */
  audioMs?: number;
  /** 播放真的开始时回调（写气泡） */
  onStart?: () => void;
  /** clip 专用：播放开始时写进气泡的文字（陪伴的自动出声走这里，和声音同一个起点） */
  bubbleText?: string;
  /** clip 专用：气泡里一起显示的表情包 */
  bubbleImage?: string;
  /** clip 专用：气泡写到哪条路（dsh / 碎碎念都写主气泡） */
  bubbleSource?: BubbleSource;
  /** clip 专用：播完隔一会儿把同一句带上表情再冒一次（/say-loud 的收尾） */
  tailImage?: { image: string; delayMs: number };
  /** 真的开始出声：把保底闸换成「音频时长 + 3 秒」重新计 */
  onPlayStart?: (audioMs: number) => void;
  settle?: (outcome: SpeakOutcome) => void;
}

export interface SayRequest {
  text: string;
  image?: string;
  voice?: boolean;
  priority?: SpeakPriority;
  source?: SpeakSource;
  petId?: string;
  fallbackMs?: number;
  replacePrefix?: string;
  /** 气泡级别：1 = 碎碎念，2 = 陪伴/一眼看，3 = 对话 */
  level?: number;
}

export interface ClipRequest {
  audio: Uint8Array;
  mime: string;
  text: string;
  priority?: SpeakPriority;
  petId?: string;
  source?: SpeakSource;
  onStart?: () => void;
  bubbleText?: string;
  bubbleImage?: string;
  bubbleSource?: BubbleSource;
  tailImage?: { image: string; delayMs: number };
}

export type SpeakInterruptReason = 'manual' | 'user-input' | 'stuck' | 'shutdown';

export interface SpeakCenterDeps {
  now?(): number;
  /** 现在的代数（读）：念完时对一下，变了就当被打断了 */
  epoch(): number;
  /** 推一代（打断 / 卡死 / 手动） */
  bump(): number;
  expireMs(): number;
  queueMax(): number;
  /** 在听 / 在想：非 urgent 的一切让路 */
  earMuted(): boolean;
  takeCarry(): string;
  carry(text: string): void;
  /** 丢掉一条还没轮到的（记账：「想说没说」） */
  drop(spec: SpeakSpec, outcome: SpeakOutcome, reason: PumpDropReason): void;
  /** 念一段话（say/loop.ts），结束时由泵收尾 */
  textJob(spec: SpeakSpec, myEpoch: number): Promise<SpeakOutcome>;
  /** 立刻闭嘴（不推代数：调用方已经推过） */
  stopLoud(): void;
  markEnd(): void;
  play(audio: Uint8Array, mime: string, onStart: () => void, epoch: number): Promise<void>;
  writeBubble(petId: string, source: BubbleSource, bubble: { text: string; image?: string; duration: number }): void;
  /** 打断 / 退出时把正在显示的气泡收掉 */
  clearBubble(petId: string, source: BubbleSource): void;
  noteBubble(line: string): void;
  audioMs(audio: Uint8Array): number;
  /** 气泡尾巴（音频时长 + 这一截） */
  tailMs: number;
  /** 合成阶段的保底闸（默认 30 秒；测试里可以调小） */
  guardMs?(): number;
  /** 说完了看要不要换卷 */
  roll(): void;
  issue(line: string): void;
  note(line: string): void;
}

export interface SpeakCenter {
  say(req: SayRequest): Promise<SpeakOutcome>;
  playClip(req: ClipRequest): Promise<SpeakOutcome>;
  interrupt(reason: SpeakInterruptReason): void;
  busy(): boolean;
  active(): SpeakSpec | null;
  pendingCount(): number;
}

export function createSpeakCenter(deps: SpeakCenterDeps): SpeakCenter {
  /** 编号只用来做 key 前缀，别跨代复用（撞了会被当成同一条顶掉） */
  let seq = 0;
  /** clip 收尾表情的定时器；打断/退出时要一起清掉，别留残留 */
  const tailTimers = new Set<ReturnType<typeof setTimeout>>();

  /** 播一段音频（clip job）：气泡由 onStart 回调写，收尾统一在这里 */
  const runClip = async (spec: SpeakSpec, myEpoch: number): Promise<SpeakOutcome> => {
    if (spec.audio === undefined || spec.mime === undefined) return { ok: false, message: 'clip 缺音频' };
    const clipMs = spec.audioMs ?? deps.audioMs(spec.audio);
    const clipDur = Math.max(3000, clipMs + deps.tailMs);
    const bubbleSource = spec.bubbleSource ?? (spec.source === 'companion' || spec.source === 'look' ? 'companion' : 'chat');
    let shown = false;
    const show = (): void => {
      if (shown) return;
      shown = true;
      try {
        spec.onStart?.();
      } catch {
        /* 回调出错不该把播放搞挂 */
      }
      // clip（陪伴的自动出声）以前只有声音没有字：这里在「音频真的开始」这一刻写气泡，
      // 时长口径与对话那条一致（音频 + 尾巴）。
      if (spec.bubbleText !== undefined && spec.bubbleText.trim() !== '') {
        const text = spec.bubbleText.trim();
        deps.writeBubble(
          spec.petId,
          bubbleSource,
          spec.bubbleImage === undefined ? { text, duration: clipDur } : { text, image: spec.bubbleImage, duration: clipDur },
        );
        deps.noteBubble(`clip-write pet=${spec.petId} chars=${text.length} dur=${clipDur}ms image=${spec.bubbleImage ?? '-'}`);
      }
    };
    await deps.play(spec.audio, spec.mime, show, myEpoch);
    if (!shown) show();
    if (spec.tailImage !== undefined && myEpoch === deps.epoch()) {
      const tail = setTimeout(() => {
        tailTimers.delete(tail);
        if (myEpoch !== deps.epoch()) return;
        deps.writeBubble(spec.petId, bubbleSource, {
          text: spec.text,
          image: spec.tailImage?.image,
          // 表情包尾巴只留短时，别拿整句 clipDur 又把气泡续上
          duration: Math.max(3000, deps.tailMs),
        });
        deps.noteBubble(`clip-tail pet=${spec.petId} image=${spec.tailImage?.image ?? '-'}`);
      }, Math.max(0, spec.tailImage.delayMs));
      tailTimers.add(tail);
    }
    return myEpoch === deps.epoch() ? { ok: true } : { ok: false, interrupted: true };
  };

  /** 开念一条：合成 / 播放 / 保底闸都在这里；收尾一律回头交给 `pump.finish` */
  const runJob = (spec: SpeakSpec, myEpoch: number): void => {
    const startedAt = (deps.now ?? Date.now)();
    // 【汐儿 · 11-15 23:20】保底闸分两段（哥哥定）：合成阶段 30 秒；开始出声后改成音频时长 + 3 秒。
    let budget = (deps.guardMs ?? (() => SYNTH_GUARD_MS))();
    deps.issue(
      `start key=${spec.key} priority=${spec.priority} kind=${spec.kind} chars=${spec.text.length} epoch=${myEpoch} budget=${budget}ms`,
    );
    deps.note(
      `start key=${spec.key} priority=${spec.priority} kind=${spec.kind} chars=${Array.from(spec.text).length} epoch=${myEpoch} budget=${budget}ms`,
    );
    let settled = false;
    const done = (outcome: SpeakOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(guard);
      deps.markEnd();
      const cost = (deps.now ?? Date.now)() - startedAt;
      deps.issue(`finish key=${spec.key} ok=${outcome.ok} interrupted=${outcome.interrupted === true} cost=${cost}ms`);
      deps.note(
        `finish key=${spec.key} ok=${outcome.ok} interrupted=${outcome.interrupted === true} cost=${cost}ms message=${outcome.message ?? ''}`,
      );
      // 【11-18 缺口①】换卷检查放在这里，不是「聊天说完才查」——
      // 陪伴 / 一眼看 / 碎碎念的发言也进卷，只在聊天里查会漏掉它们，卷会一直涨。
      if (spec.kind === 'say') deps.roll();
      // 兑现这条的 Promise + 开下一条，都在泵里
      pump.finish(spec, outcome);
    };
    const onGuard = (): void => {
      const current = pump.active();
      if (current === null || current.key !== spec.key) return;
      deps.issue(`speak-stuck key=${spec.key} over ${budget}ms force-release`);
      deps.note(`drop key=${spec.key} reason=stuck budget=${budget}ms`);
      deps.stopLoud();
      done({ ok: false, message: 'stuck' });
    };
    let guard = setTimeout(onGuard, budget);
    /** 出声时重计保底闸（合成慢不该连累长句） */
    const armGuard = (audioMs: number): void => {
      budget = playGuardMs(audioMs);
      clearTimeout(guard);
      guard = setTimeout(onGuard, budget);
      deps.issue(`play-start key=${spec.key} audio=${Math.round(audioMs)}ms budget=${budget}ms`);
    };
    spec.onPlayStart = armGuard;
    const run = spec.kind === 'clip' ? runClip(spec, myEpoch) : deps.textJob(spec, myEpoch);
    void run.then(done).catch((error) => {
      done({ ok: false, message: error instanceof Error ? error.message : String(error) });
    });
  };

  /**
   * 排队 / 过期 / 插队 / 收尾这套状态机在 `say/pump.ts`（纯状态，好测）。
   * 泵只在轮到时调 `runJob`；念完、卡死、被打断都由这边回头调 `finish`。
   */
  const pump: SayPump<SpeakSpec> = createSayPump<SpeakSpec>({
    now: deps.now ?? Date.now,
    expireMs: () => deps.expireMs(),
    queueMax: () => deps.queueMax(),
    bumpEpoch: () => deps.bump(),
    start: (spec, myEpoch) => {
      runJob(spec, myEpoch);
    },
    onDrop: (spec, outcome, reason) => {
      deps.drop(spec, outcome, reason);
    },
    preempt: (spec, next) => {
      // 顶掉正在念的：先收声音和它挂着的气泡/尾巴，别让旧话拖到新话上。
      for (const timer of tailTimers) clearTimeout(timer);
      tailTimers.clear();
      deps.stopLoud();
      const bubbleSource = spec.bubbleSource ?? (spec.source === 'companion' || spec.source === 'look' ? 'companion' : 'chat');
      deps.clearBubble(spec.petId, bubbleSource);
      deps.issue(`preempt key=${spec.key} by=${next.key} priority=${next.priority} reason=newer`);
      deps.note(`preempt key=${spec.key} by=${next.key} priority=${next.priority} reason=newer`);
    },
    carry: (text) => {
      deps.carry(text);
    },
    note: (line) => {
      deps.note(line);
    },
  });

  /** 说一句（对话 / 陪伴 / 一眼看 / 碎碎念共用）：排队，不叠音；气泡跟着语音走 */
  const say = (req: SayRequest): Promise<SpeakOutcome> => {
    if (req.text.trim() === '') return Promise.resolve({ ok: true });
    // 在听 / 在想的时候，陪伴、一眼看、碎碎念都别出声（回话本身不受影响：那时状态已经撤了）
    if (deps.earMuted() && (req.priority ?? 'normal') !== 'urgent') return Promise.resolve({ ok: false, message: 'ear-busy' });
    const priority = req.priority ?? 'normal';
    const source = req.source ?? 'chat';
    // 上一句没轮到的，并到这一句前面一起说（urgent 是手动动作，不背旧账）；
    // 碎碎念是独立的一句，不背别人攒下的话。
    const carried = priority === 'urgent' || source === 'mutter' ? '' : deps.takeCarry();
    const text = carried === '' ? req.text : carried + ' ' + req.text;
    const prefix =
      priority === 'urgent' ? 'manual' : priority === 'high' ? 'look' : source === 'companion' ? 'watch' : 'chat';
    const spec: SpeakSpec = {
      key: `${prefix}:${++seq}`,
      priority,
      kind: 'say',
      text,
      ...(req.image === undefined ? {} : { image: req.image }),
      voice: req.voice !== false,
      fallbackMs: req.fallbackMs ?? 12_000,
      source,
      petId: req.petId ?? 'main',
      ...(req.level === undefined ? {} : { level: req.level }),
      ...(req.replacePrefix === undefined ? {} : { replacePrefix: req.replacePrefix }),
    };
    return pump.enqueue(spec);
  };

  /** 播一段已经合成好的音频（桥的 say-loud 走这里）：默认 urgent，先掐掉正在念的 */
  const playClip = (req: ClipRequest): Promise<SpeakOutcome> => {
    // 同一道闸：在听 / 在想的时候，别人（陪伴的自动出声）播的音频让路；urgent 照旧
    if (deps.earMuted() && (req.priority ?? 'urgent') !== 'urgent') return Promise.resolve({ ok: false, message: 'ear-busy' });
    const spec: SpeakSpec = {
      key: `clip:${++seq}`,
      priority: req.priority ?? 'urgent',
      kind: 'clip',
      text: req.text,
      voice: true,
      fallbackMs: 12_000,
      source: req.source ?? 'dsh',
      petId: req.petId ?? 'main',
      audio: req.audio,
      mime: req.mime,
      audioMs: deps.audioMs(req.audio),
      ...(req.onStart === undefined ? {} : { onStart: req.onStart }),
      ...(req.bubbleText === undefined || req.bubbleText === '' ? {} : { bubbleText: req.bubbleText }),
      ...(req.bubbleImage === undefined ? {} : { bubbleImage: req.bubbleImage }),
      ...(req.bubbleSource === undefined ? {} : { bubbleSource: req.bubbleSource }),
      ...(req.tailImage === undefined ? {} : { tailImage: req.tailImage }),
    };
    return pump.enqueue(spec);
  };

  /** 立刻闭嘴 + 清空队列（手动动作 / 卡死 / 退出）：同时收掉自己写的气泡 */
  const interrupt = (reason: SpeakInterruptReason): void => {
    deps.bump();
    deps.stopLoud();
    const active = pump.active();
    const dropped = pump.clear({ ok: false, interrupted: true, message: `interrupted:${reason}` });
    for (const timer of tailTimers) clearTimeout(timer);
    tailTimers.clear();
    // 声音停了，气泡也要一起收：不然「打断」之后头顶还挂着一句已经没人念的话。
    deps.clearBubble(active?.petId ?? 'main', active === null ? 'chat' : (active.bubbleSource ?? (active.source === 'companion' || active.source === 'look' ? 'companion' : 'chat')));
    deps.issue(`interrupt reason=${reason} dropped=${dropped}`);
    deps.note(`interrupt reason=${reason} dropped=${dropped}`);
  };

  return {
    say,
    playClip,
    interrupt,
    busy: () => pump.active() !== null,
    active: () => pump.active(),
    pendingCount: () => pump.pendingCount(),
  };
}