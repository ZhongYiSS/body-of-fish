/**
 * 主气泡的唯一底层写者：只有这里能碰 state.writePet(..., 'say')。
 *
 * 这里不做耳闸、级别、陪伴分支 —— 那些是宿主策略（say/bubble.ts）。
 * 这样 core 的 broadcast、services 的 clear、宿主的 chat/now 都走同一个叶子出口，
 * 以后再搬 mouth/queue，只需要换这一层的实现。
 */
import type { TraceStore } from './trace.ts';

/** say 叶子允许的 payload（原始字段；归一化由调用方负责） */
export type SayBubblePayload = Record<string, unknown>;

export interface SayBubbleStoreDeps {
  writePet(petId: string, leaf: 'say', data: unknown): void;
  trace?: TraceStore;
}

export interface SayBubbleStore {
  write(petId: string, payload: SayBubblePayload, path: string): void;
  clear(petId: string, path: string): void;
}

export function createSayBubbleStore(deps: SayBubbleStoreDeps): SayBubbleStore {
  return {
    write(petId, payload, path) {
      deps.writePet(petId, 'say', payload);
      deps.trace?.record({
        kind: 'say.write',
        path,
        petId,
        chars: typeof payload.text === 'string' ? payload.text.length : 0,
      });
    },

    clear(petId, path) {
      deps.writePet(petId, 'say', { clear: true });
      deps.trace?.record({ kind: 'say.clear', path, petId });
    },
  };
}
