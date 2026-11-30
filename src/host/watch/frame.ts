/**
 * 看护的「一张图流水」：从截屏交出去到记账落盘的全过程（模块化第 52 步）。
 *
 * 为什么单独成文件：宿主里这一段 250 行，五个状态（在不在忙 / 说过没有 / 闸门在用没有 /
 * 宫格帧数 / 宫格耗时）全散在闭包里，而这里恰恰是最容易悄悄坏的地方——
 * 「准备段抛错要复位」「流式早开口只算一次」「说出口要标消耗」「没说也要记 drop」。
 * 收进工厂后每一拍都能用假的眼睛、假的闸门、假的备忘录跑一遍。
 */
import { buildDetailPrompt, buildWatchPrompt, mergeScene, mergeTopics, parseWatchReply, pickTopic, type TalkTopic } from '../game-talk';
import type { ForegroundInfo } from '../idle';
import { contextLine } from '../screen-context';
import type { WindowInfo } from '../screen-target';
import type { WatchSheetMeta } from '../watch-mode';
import type { WatchGate, WatchSpeakOutcome } from './gate';
import { topicKey, type WatchMemo } from './memo';
import { createEarlySpeak } from './stream';

/** 准备段拿到的一切（宿主负责读前台窗口 / 刷新目标 / 查 B 站剧情） */
export interface WatchPrep {
  fg: ForegroundInfo;
  window: WindowInfo | null;
  /** 窗口名（剥掉浏览器尾巴）；空串 = 整屏 */
  title: string;
  /** 提示词里那一行「他盯着哪个窗口」 */
  winLine: string;
  /** 提示词用的空闲时长（宿主记的 lastIdleMs，可能是上一张图的） */
  idleMs: number;
  /** B 站剧情梗概；没有就是 null */
  story: { summary: string; cached?: boolean } | null;
}

/** 这一拍尝试说话的结果：闸门那四种，外加「这一拍已经说过 / 重复调用」 */
export type WatchTryOutcome = WatchSpeakOutcome | 'dupe';

export interface WatchFrameDeps {
  trace(line: string): void;
  /** 挂上【在看】 */
  hint(): void;
  /** 撤掉【在看】 */
  dropHint(): void;
  eyes(): { ready: boolean; reason?: { message?: string } };
  /** 读前台窗口 + 刷新目标窗口 + 查剧情；抛错由本模块兜住（复位忙标 + 撤提示） */
  prepare(): Promise<WatchPrep>;
  noteLog(line: string): void;
  memo: WatchMemo;
  gate: WatchGate;
  persona(): string;
  templates(): { prompt: string; detail: string };
  rememberFrame(png: Buffer, at: number): void;
  composeGrid(): Promise<{ image: Buffer; frames: number; ms: number } | null>;
  look(ask: { image: Buffer; prompt: string; onDelta?: (chunk: string) => void }): Promise<{ text?: unknown }>;
  /** 拿最近那一帧的单张大图（细节回看用） */
  still(): Promise<Buffer>;
  /** 笔记进屏幕流水（写失败不用管） */
  saveScreen(entry: { at: number; app: string; title: string; note: string }): void;
  saveSheet(png: Buffer, meta: WatchSheetMeta): Promise<string>;
  mode(): string;
  speakEnabled(): boolean;
  /** 这一档节奏下「够不够格开口」的重要性门槛 */
  impNeed(): number;
  /** 说出口的话进对话历史 */
  remember(text: string): void;
  /** 日记里留一句亮点 */
  digest(line: string): void;
  appendLog(entry: Record<string, unknown>): void;
  now?(): number;
}

export interface WatchFrame {
  /** 一张图走完整条流水（自己挡重入） */
  run(png: Buffer, meta: WatchSheetMeta): Promise<void>;
  /** 上一张还在跑吗（测试 / 状态快照用） */
  busy(): boolean;
  /** 新一轮看护开始：把忙标清掉（上一轮若死在半路，不清就再也进不来） */
  reset(): void;
}

const clipped = (text: string): string => (text.length > 60 ? `${text.slice(0, 60)}…` : text);

/** 同一句话（或同一类「空屏」话）多久内不重说（11-27 m07979：屏幕不动时每 60 秒一张空屏，句句都是「没内容」） */
export const SAME_SAY_GAP_MS = 10 * 60 * 1000;

/** 认「这屏没什么可看」的说法：措辞会变，按类归成同一个键 */
const EMPTY_SCREEN_RE =
  /(没|无)(有)?(什么)?内容|一片空白|空(白|荡荡)的?(桌面|屏幕|窗口)?|没什么(可|好)看|没有(打开的)?窗口|桌面空/;

/** 一句话的去重键：空屏类话统一归成 empty-screen，别的话按去标点后的前 24 字 */
export function sayKeyOf(text: string): string {
  const flat = text.replace(/[\s，。！？、,.!?~…·—\-"'“”‘’（）()【】\[\]]+/g, '');
  if (EMPTY_SCREEN_RE.test(flat)) return 'empty-screen';
  return flat.slice(0, 24);
}

export function createWatchFrame(deps: WatchFrameDeps): WatchFrame {
  const clock = (): number => (deps.now ?? Date.now)();
  let busy = false;
  /** 上次真说出口的那句（去重键）与时间；翻到新一轮看护也不清——重复话跨轮更烦人 */
  let lastSayKey = '';
  let lastSayAt = 0;

  const run = async (png: Buffer, meta: WatchSheetMeta): Promise<void> => {
    const eyes = deps.eyes();
    if (!eyes.ready) {
      deps.trace('[watch] 识图没就绪：' + String(eyes.reason?.message ?? ''));
      return;
    }
    if (busy) {
      deps.trace('[watch] 上一张还没处理完，跳过 #' + meta.index);
      return;
    }
    busy = true;
    const t0 = clock();
    deps.hint();
    // 准备段以前在 try 外面：任何一步抛错，忙标就永远是 true（之后每张图都被挡掉）。
    // 现在全部圈进来，出错走同一个出口。
    let prep: WatchPrep;
    try {
      prep = await deps.prepare();
    } catch (error) {
      deps.trace('[watch] 取景准备失败：' + (error instanceof Error ? error.message : String(error)));
      busy = false;
      deps.dropHint();
      return;
    }
    const { fg, window, title, winLine, story } = prep;
    if (title !== '') deps.memo.pushWindow(t0, title);
    deps.noteLog(`win=${title === '' ? '-' : title}`);
    const screenCtx = contextLine({
      timeline: [...deps.memo.timeline()],
      idleMs: fg.idleMs,
      rect: window?.rect ?? fg.rect,
      screen: fg.screen,
      now: t0,
    });
    let spoke = '';
    let gridFrames = 0;
    let gridMs = 0;
    /** 同时间只许一次尝试（流式与整段共用这个口子，否则两处会各说一句） */
    let gateBusy = false;
    const trySpeak = async (text: string, imp: number, note: string): Promise<WatchTryOutcome> => {
      if (spoke !== '') return 'said';
      if (gateBusy) return 'dupe';
      const line = clipped(text);
      if (line === '') return 'empty';
      // 【汐儿 · 11-27 m07979】同一句（或同类空屏话）10 分钟内不重说：屏幕几乎不动时，
      // 每 60 秒一张空屏、模型每次都说「屏幕没内容」，不挡就成了刷屏。
      const key = sayKeyOf(line);
      if (key === lastSayKey && clock() - lastSayAt < SAME_SAY_GAP_MS) {
        deps.trace(`[watch] 这句 ${Math.round((clock() - lastSayAt) / 1000)} 秒前说过，先不重说：${line}`);
        return 'dupe';
      }
      gateBusy = true;
      try {
        const outcome = await deps.gate.open(line, note);
        if (outcome === 'said') {
          spoke = line;
          lastSayKey = key;
          lastSayAt = clock();
        }
        return outcome;
      } finally {
        gateBusy = false;
      }
    };

    try {
      const persona = deps.persona();
      const tpl = deps.templates();
      // 攒够就拼一张 3×2 送识图，比单帧更能看出「刚才在干嘛」
      deps.rememberFrame(png, t0);
      const grid = await deps.composeGrid();
      gridFrames = grid === null ? 0 : grid.frames;
      gridMs = grid === null ? 0 : grid.ms;
      const prompt = buildWatchPrompt({
        scene: deps.memo.scene(),
        notes: [...deps.memo.notes()],
        lastSaid: deps.gate.lastSaid(),
        lastSaidAgoMs: deps.gate.sinceLast(),
        idleMs: prep.idleMs,
        persona,
        cropped: meta.cropped,
        window: winLine,
        context: screenCtx,
        ...(grid === null ? {} : { grid: true }),
        ...(story !== null ? { bili: story.summary } : {}),
        impNeed: deps.impNeed(),
        template: tpl.prompt,
      });
      // 流式：一句一句收，第一行「要说的话」够了就先开口，剩下的边生成边看
      const early = createEarlySpeak({
        startedAt: t0,
        fire: (say, imp, note, wait) => {
          void trySpeak(say, imp, note).then((result) => {
            deps.trace(`[watch] 流式开口（${wait}ms 时拿到话）：${result} ${say}`);
          });
        },
        now: deps.now,
      });
      const onDelta = (chunk: string): void => early.push(chunk);
      const seen = await deps.look({ image: grid === null ? png : grid.image, prompt, onDelta });
      const noteMs = clock() - t0;
      const reply = parseWatchReply(String(seen.text ?? ''));
      if (reply.note === '') return;
      // 她要看细节：拿「最近那一帧」的单张大图再问一次（每张最多一次）
      let detailText = '';
      let detailMs = 0;
      if (reply.detail !== '' && meta.cropped) {
        const d0 = clock();
        try {
          const still = await deps.still();
          const ask = await deps.look({ image: still, prompt: buildDetailPrompt(reply.detail, tpl.detail, title) });
          detailText = String(ask.text ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
        } catch (error) {
          deps.trace('[watch] 回看失败：' + (error instanceof Error ? error.message : String(error)));
        }
        detailMs = clock() - d0;
        if (detailText !== '') deps.trace(`[watch] 回看「${reply.detail}」→ ${detailText}`);
      }
      const nowMs = clock();
      const noteText = detailText === '' ? reply.note : `${reply.note}（细看：${detailText}）`;
      deps.memo.addNote({ at: nowMs, note: noteText, imp: reply.imp }, nowMs);
      deps.memo.setScene(
        mergeScene(deps.memo.scene(), {
          nowMs,
          kind: reply.kind,
          game: reply.game,
          brief: reply.brief,
          note: noteText,
        }),
      );
      deps.trace(`[watch] 笔记 #${meta.index} ${reply.imp}|${noteText}${reply.say === '' ? '' : ` 想说「${reply.say}」`}`);
      // 笔记落进屏幕流水（那本记「看到了什么」，对话记忆记「说了什么」）
      deps.saveScreen({ at: nowMs, app: fg.exe, title: title === '' ? fg.title : title, note: noteText });
      const sheetName = await deps.saveSheet(png, meta);
      const staleAt = clock() - meta.shotAtMs;
      const logBase = {
        t: new Date(nowMs).toISOString(),
        reason: meta.reason,
        kind: meta.kind,
        score: Math.round(meta.score),
        sheet: sheetName,
        grid: gridFrames === 0 ? null : { frames: gridFrames, ms: gridMs },
        note: noteText,
        imp: reply.imp,
        noteMs,
        idleMs: fg.idleMs,
        detailMs,
        staleMs: staleAt,
        window: fg.title,
        exe: fg.exe,
        mode: deps.mode(),
        url: fg.url,
        target: {
          title,
          cropped: meta.cropped,
          hwnd: window?.hwnd ?? 0,
          rect: window?.rect ?? null,
        },
        bili: { ok: story !== null, chars: story?.summary.length ?? 0, cached: story?.cached ?? false },
      };
      // 攒话题（放弃同话题硬冷却，改成攒着、同主题合并、说完标记消耗）
      if (reply.say !== '') {
        deps.memo.setScene({
          ...deps.memo.scene(),
          topics: mergeTopics(deps.memo.scene().topics, {
            key: topicKey(reply.game, reply.event, reply.note),
            text: reply.say,
            at: nowMs,
            imp: reply.imp,
          }),
        });
      }
      // 流式那步已经把话说了，这里只补账；没说成就从池子里挑一条再过一遍闸门
      let outcome: WatchTryOutcome | 'nothing' = spoke === '' ? 'nothing' : 'said';
      let spokenKey = '';
      if (spoke === '') {
        const topic = pickTopic(deps.memo.scene().topics, nowMs);
        if (topic) {
          outcome = await trySpeak(topic.text, topic.imp, reply.note);
          if (outcome === 'said') spokenKey = `${topic.key}@${topic.at}`;
        }
      }
      if (spoke !== '') {
        const at = deps.gate.lastAt();
        deps.memo.setScene({
          ...mergeScene(deps.memo.scene(), { nowMs: at, said: spoke }),
          topics: deps.memo.scene().topics.map((topic) =>
            topic.text === spoke || `${topic.key}@${topic.at}` === spokenKey
              ? ({ ...topic, consumed: true } satisfies TalkTopic)
              : topic,
          ),
        });
        deps.remember(spoke);
        deps.digest(`${hhmm(clock())} 看到他${noteText}`);
        deps.appendLog({ ...logBase, said: spoke, voice: deps.speakEnabled(), totalMs: clock() - meta.shotAtMs });
      } else {
        deps.appendLog({ ...logBase, said: '', drop: outcome === 'nothing' ? 'nothing' : outcome });
      }
      deps.memo.save();
    } catch (error) {
      deps.trace('[watch] 看护失败：' + (error instanceof Error ? error.message : String(error)));
    } finally {
      busy = false;
      deps.dropHint();
    }
  };

  return { run, busy: () => busy, reset: () => { busy = false; } };
}

function hhmm(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
