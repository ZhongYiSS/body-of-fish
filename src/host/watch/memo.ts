/**
 * 看护的「备忘录」：场景档案（滚动现况 + 话题池）、最近几条笔记、窗口时间线。
 *
 * 为什么单独搬出来（11-26 模块化第 48 步）：这三份状态以前散在 index.ts 里——
 * 一个 `let watchScene` 带一个节流时间戳、一个 `let watchNotes` 带一条 prune、
 * 一个 `let watchTimeline` 只在拼宫格时清空。谁都能改、改完没人知道，
 * 而且 `scene.json` **只写不读**（`loadWatchScene` 写了却没人调用）。
 * 现在读盘 / 夹取 / 节流 / 过期 / 重置都住在这儿，宿主只问「现在是什么」「记一笔」。
 */
import { emptyScene, type SceneArchive } from '../game-talk';
import { pushTimeline, type TimelineEntry } from '../screen-context';

/** 一条识图笔记 */
export interface WatchNote {
  at: number;
  note: string;
  imp: number;
}

export interface WatchMemoDeps {
  /** scene.json 的完整路径 */
  scenePath: string;
  /** scene.json 所在目录（写盘前先建出来） */
  sceneDir: string;
  /** 笔记留多久（超过就丢） */
  noteTtlMs: number;
  /** 写盘节流：两次写至少隔这么久，默认 60 秒 */
  saveGapMs?: number;
  now?(): number;
  readText?(path: string): Promise<string>;
  writeText?(path: string, text: string): Promise<void>;
  mkdirp?(path: string): Promise<void>;
}

export interface WatchMemo {
  /** 从盘上读回场景档案（没有就当空档案；坏文件也不炸） */
  load(): Promise<void>;
  scene(): SceneArchive;
  setScene(next: SceneArchive): void;
  notes(): readonly WatchNote[];
  /** 记一条笔记，顺手把过期的丢掉 */
  addNote(note: WatchNote, nowMs: number): void;
  /** 新一轮看护开始前清空（跨轮记忆靠 memory，不靠内存） */
  clearNotes(): void;
  timeline(): readonly TimelineEntry[];
  /** 窗口换了才记一条（空白不记） */
  pushWindow(at: number, label: string): void;
  resetWindow(): void;
  /** 节流写盘；写不进去就算了（档案是辅助不是命脉） */
  save(): void;
}

/** 话题主题：同一款游戏里的同一件事才算一条（用来合并池子里的重复） */
export function topicKey(game: string, event: string, note: string): string {
  return `${game}|${event.trim() === '' ? note.slice(0, 10) : event.trim()}`;
}

const DEFAULT_SAVE_GAP_MS = 60_000;

export function createWatchMemo(deps: WatchMemoDeps): WatchMemo {
  const now = deps.now ?? Date.now;
  const saveGapMs = deps.saveGapMs ?? DEFAULT_SAVE_GAP_MS;
  let scene: SceneArchive = emptyScene();
  /** null = 还没写过；第一次一定写得下去（别拿 0 当「刚写过」） */
  let savedAt: number | null = null;
  let notes: WatchNote[] = [];
  let timeline: TimelineEntry[] = [];
  return {
    async load(): Promise<void> {
      if (deps.readText === undefined) return;
      try {
        const parsed = JSON.parse(await deps.readText(deps.scenePath)) as Partial<SceneArchive>;
        scene = {
          ...emptyScene(),
          ...parsed,
          events: Array.isArray(parsed.events) ? parsed.events.slice(-5) : [],
          talked: Array.isArray(parsed.talked) ? parsed.talked.slice(-5) : [],
          lookedUp: Array.isArray(parsed.lookedUp) ? parsed.lookedUp.slice(-8) : [],
          topics: Array.isArray(parsed.topics) ? parsed.topics.slice(-12) : [],
        } as SceneArchive;
      } catch {
        /* 第一次跑没有档案，或者文件坏了：都当空档案，别因此连带她也不说话 */
      }
    },
    scene: () => scene,
    setScene(next: SceneArchive): void {
      scene = next;
    },
    notes: () => notes,
    addNote(note: WatchNote, nowMs: number): void {
      notes.push(note);
      const kept = notes.filter((n) => nowMs - n.at <= deps.noteTtlMs);
      if (kept.length !== notes.length) notes = kept;
    },
    clearNotes(): void {
      notes = [];
    },
    timeline: () => timeline,
    pushWindow(at: number, label: string): void {
      timeline = pushTimeline(timeline, { at, label });
    },
    resetWindow(): void {
      timeline = [];
    },
    save(): void {
      const at = now();
      if (savedAt !== null && at - savedAt < saveGapMs) return;
      savedAt = at;
      void (async () => {
        try {
          if (deps.mkdirp !== undefined) await deps.mkdirp(deps.sceneDir);
          if (deps.writeText !== undefined) await deps.writeText(deps.scenePath, JSON.stringify(scene, null, 2));
        } catch {
          /* 写不进去就算了 */
        }
      })();
    },
  };
}

