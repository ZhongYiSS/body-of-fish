/**
 * 宿主侧的气泡策略：耳闸、占位权、chat/companion 分流。
 *
 * 真正的叶子写入在 core/say-bubble.ts；这一层只决定“这句话该不该写、写哪条路”。
 * 这样 index.ts 不再持有 sayBubbleGuard，也不用知道 state.writePet。
 */
import type { TraceStore } from '../core/trace.ts';

export type SayBubbleSource = 'chat' | 'companion';
export type SayEarPhase = 'idle' | 'listen' | 'think';

export interface SayBubblePayload {
  text: string;
  image?: string;
  duration?: number;
  imageDuration?: number;
  /** 谁写的：3 = 对话，2 = 陪伴/一眼看，1 = 碎碎念（默认按 source 推） */
  level?: number;
  /** 第三方投喂用：常驻气泡 / 配一段动画 */
  sticky?: boolean;
  anim?: string;
}

export interface SayCompanionPayload {
  text: string;
  duration?: number;
}

export interface SayBubbleDeps {
  /** 唯一叶子写入口，来自 core */
  writeSay(petId: string, payload: Record<string, unknown>, path: string): void;
  clearSay(petId: string, path: string): void;
  companionSay(petId: string, payload: SayCompanionPayload): Promise<unknown>;
  companionClear(petId: string): Promise<unknown>;
  earPhaseNow(): SayEarPhase;
  now(): number;
  note(line: string): void;
  trace?: TraceStore;
}

export interface SayBubble {
  writeSayBubble(petId: string, source: SayBubbleSource, payload: SayBubblePayload): void;
  writeSayNow(petId: string, payload: Record<string, unknown>, level?: number): void;
  clearSayBubble(petId: string, source: SayBubbleSource): void;
  /** setEarPhase 进入听/想时收头顶气泡 */
  clearMain(): void;
}

export function createSayBubble(deps: SayBubbleDeps): SayBubble {
  let guard: { level: number; until: number } | null = null;

  const markGuard = (level: number, duration: number | undefined): void => {
    guard = { level, until: deps.now() + Math.max(1_500, duration ?? 6_000) };
  };

  return {
    writeSayBubble(petId, source, payload) {
      const level = payload.level ?? (source === 'companion' ? 2 : 3);
      // 碎碎念（1 级）不许盖掉她刚说的话：和 writeSayNow 同一条占位规则。
      if (level < 2 && guard !== null && deps.now() < guard.until && guard.level > level) {
        deps.note('skip-write pet=' + petId + ' level=' + level + ' busy=' + guard.level);
        deps.trace?.record({ kind: 'say.skip', path: 'host.guard', petId, level });
        return;
      }
      // 主气泡只装她说的话：只在正在录音那几秒让位。等待反馈是状态，交给副气泡【在想】。
      if (deps.earPhaseNow() === 'listen') {
        deps.trace?.record({ kind: 'say.skip', path: 'host.ear', petId, source });
        return;
      }
      if (source === 'companion') {
        void deps
          .companionSay(petId, {
            text: payload.text,
            ...(payload.duration === undefined ? {} : { duration: payload.duration }),
          })
          .catch(() => {});
        markGuard(level, payload.duration);
        deps.trace?.record({ kind: 'say.companion', path: 'host.companion', petId, source, level });
        return;
      }
      deps.writeSay(petId, payload as unknown as Record<string, unknown>, 'host.chat');
      markGuard(level, payload.duration);
    },

    writeSayNow(petId, payload, level = 1) {
      // 碎碎念不许盖掉她刚说的话：低级别让位给还在显示的高级别气泡
      if (level < 2 && guard !== null && deps.now() < guard.until && guard.level > level) {
        deps.note('skip-now pet=' + petId + ' level=' + level + ' busy=' + guard.level);
        deps.trace?.record({ kind: 'say.skip', path: 'host.guard', petId, level });
        return;
      }
      deps.writeSay(petId, payload, 'host.now');
      deps.note('write-now pet=' + petId + ' text=' + String(payload.text ?? '').slice(0, 20));
    },

    clearSayBubble(petId, source) {
      try {
        if (source === 'chat') deps.clearSay(petId, 'host.clear');
        else void deps.companionClear(petId).catch(() => {});
      } catch {
        /* 收不掉就算了，不能因为收气泡把嗓子搞挂 */
      }
    },

    clearMain() {
      try {
        deps.clearSay('main', 'host.ear-clear');
      } catch {
        /* 收不掉就算了，不能因为收气泡把嗓子搞挂 */
      }
    },
  };
}
