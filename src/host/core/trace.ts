/**
 * 进程内 trace：只回答一个问题——这一轮到底走了旧路还是新路。
 *
 * 为什么不用日志文件：重构验收要的是 old=0 / new>0 的计数，不是又一本要人肉对时间的账。
 * 这里只留结构化事件，默认 500 条环形缓冲；不写盘、不发网络、不改变业务。
 */
export interface TraceEvent {
  at: number;
  kind: string;
  path: string;
  petId?: string;
  source?: string;
  level?: number;
  /** 文本长度，不记正文 */
  chars?: number;
  /** 供应商真实 token 用量；没拿到就不写，不用字符数估算 */
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

export interface TraceCount {
  kind: string;
  path: string;
  count: number;
}

export interface TraceStore {
  record(event: Omit<TraceEvent, 'at'>): TraceEvent;
  /** 不传 path = 这个 kind 的总数 */
  count(kind: string, path?: string): number;
  snapshot(): TraceEvent[];
  summary(): { total: number; counts: TraceCount[] };
  /** 一行摘要，给 noteBubble / 诊断日志用 */
  format(limit?: number): string;
  reset(): void;
}

function keyOf(kind: string, path: string): string {
  return kind + '\u0000' + path;
}

export function createTraceStore(options: { capacity?: number; now?: () => number } = {}): TraceStore {
  const capacity = Math.max(1, Math.floor(options.capacity ?? 500));
  const now = options.now ?? Date.now;
  const events: TraceEvent[] = [];
  const counts = new Map<string, number>();

  const add = (kind: string, path: string, delta: number): void => {
    const key = keyOf(kind, path);
    const next = (counts.get(key) ?? 0) + delta;
    if (next <= 0) counts.delete(key);
    else counts.set(key, next);
  };

  return {
    record(input) {
      const event: TraceEvent = { at: now(), ...input };
      if (events.length >= capacity) {
        const removed = events.shift();
        if (removed !== undefined) add(removed.kind, removed.path, -1);
      }
      events.push(event);
      add(event.kind, event.path, 1);
      return { ...event };
    },

    count(kind, path) {
      if (path !== undefined) return counts.get(keyOf(kind, path)) ?? 0;
      let total = 0;
      for (const [key, value] of counts) {
        if (key.startsWith(kind + '\u0000')) total += value;
      }
      return total;
    },

    snapshot() {
      return events.map((event) => ({ ...event }));
    },

    summary() {
      const list: TraceCount[] = [];
      let total = 0;
      for (const [key, count] of counts) {
        const split = key.indexOf('\u0000');
        const kind = key.slice(0, split);
        const path = key.slice(split + 1);
        list.push({ kind, path, count });
        total += count;
      }
      list.sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path));
      return { total, counts: list };
    },

    format(limit = 6) {
      const { total, counts: list } = this.summary();
      const parts = list.slice(0, Math.max(0, limit)).map((item) => item.kind + ' path=' + item.path + ' count=' + item.count);
      return 'trace total=' + total + (parts.length === 0 ? '' : ' ' + parts.join(' '));
    },

    reset() {
      events.length = 0;
      counts.clear();
    },
  };
}
