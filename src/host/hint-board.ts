/**
 * 副气泡的槽位账本：只记「现在该显示什么」，不管谁点灯、谁收灯。
 *
 * 干什么：按 id 保存一条提示（watch / ear / say / status …），同一 id 后写覆盖前写；
 *   set() 返回一枚租约 token，clear(id, token) 只有 token 还是当前那枚时才生效。
 * 什么时候用：宿主 index.ts 的提示层；所有点灯/收灯都走这里。
 * 什么时候别用：不要把截屏、说话、SSE 推送塞进来——那些仍归 held-shot / say / http。
 * 常见坑：
 *   · 旧 setTimeout 到点时必须带旧 token 来 clear，否则会把后来新点的灯删掉。
 *   · clear(id) 不传 token 是「强制收当前」，只给 lampTimer 这类兜底用。
 *   · list() 返回的是当前快照，调用方排序/截断，不要原地改条目。
 */

export type HintKind = 'task' | 'event';

export interface HintEntry {
  id: string;
  text: string;
  kind: HintKind;
  ttlMs: number;
  at: number;
  until: number;
  /** 租约：同一 id 每次 set 都换一枚，旧租约的 clear 自动失效。 */
  token: object;
}

export interface HintBoard {
  /** 写一条提示；同 id 覆盖旧条目，并返回这次写入的租约。 */
  set(id: string, text: string, kind: HintKind, ttlMs: number, now: number): object;
  /** 收一条提示；给了 token 时只有它仍是当前租约才收。返回是否真的删了。 */
  clear(id: string, token?: object): boolean;
  /** 清掉已经到期的条目；返回是否有变化。 */
  prune(now: number): boolean;
  /** 当前快照（按写入顺序，未排序）。 */
  list(): HintEntry[];
}

export function createHintBoard(): HintBoard {
  const items = new Map<string, HintEntry>();
  return {
    set(id, text, kind, ttlMs, now) {
      const token = {};
      items.set(id, {
        id,
        text,
        kind,
        ttlMs,
        at: now,
        until: ttlMs > 0 ? now + ttlMs : 0,
        token,
      });
      return token;
    },
    clear(id, token) {
      const current = items.get(id);
      if (current === undefined) return false;
      if (token !== undefined && current.token !== token) return false;
      items.delete(id);
      return true;
    },
    prune(now) {
      let changed = false;
      for (const [id, item] of items) {
        if (item.until > 0 && now >= item.until) {
          items.delete(id);
          changed = true;
        }
      }
      return changed;
    },
    list() {
      return [...items.values()];
    },
  };
}
