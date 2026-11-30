/**
 * 看护的「流式早开口」：模型一条条吐的时候，第一行「要说的话」够了就先让她开口，
 * 不必等「现况 / 游戏名」那几行也生成完。
 *
 * 为什么单独搬出来（11-26 模块化第 47 步）：这段 30 行的行解析夹在 `watchSheet`（296 行）正中间，
 * 一条断言都没有，而它决定的正是「她会不会抢话 / 会不会同一张图说两遍 / 会不会把 `-` 念出来」。
 * 现在它只认增量文本，开不开口交给宿主注入的 fire。
 */

/** 一行「说 / 重要 / 关键点」的槽位：1 关键点、2 重要性、3 要说的话 */
const SLOT_LINE = /^([1-7])\s*[|｜]\s*(.*)$/u;
/** 说完那一行常带「要说的话：」这种前缀，剥掉再念 */
const SAY_PREFIX = /^(要说的话|说话|say)\s*[:：]?\s*/i;
/** 模型用来表示「这一拍没话」的占位符 */
const PLACEHOLDER = /^[-－—]+$/u;

export interface EarlySpeakDeps {
  /** 到点了：话、重要性、关键点、以及「第几毫秒拿到的」 */
  fire(say: string, imp: number, note: string, waitMs: number): void;
  /** 这张图开始处理的时刻（算「几毫秒拿到话」用） */
  startedAt: number;
  now?(): number;
}

export interface EarlySpeak {
  /** 喂一段增量文本 */
  push(chunk: string): void;
  say(): string;
  imp(): number;
  note(): string;
  fired(): boolean;
}

export function createEarlySpeak(deps: EarlySpeakDeps): EarlySpeak {
  const now = deps.now ?? Date.now;
  let streamed = '';
  let consumedUpTo = 0;
  let said = '';
  let imp = 0;
  let note = '';
  let done = false;
  return {
    push(chunk: string): void {
      streamed += chunk;
      for (;;) {
        const nl = streamed.indexOf('\n', consumedUpTo);
        if (nl < 0) break;
        const line = streamed.slice(consumedUpTo, nl).trim();
        consumedUpTo = nl + 1;
        const hit = SLOT_LINE.exec(line);
        if (!hit) continue;
        const slot = hit[1];
        const body = (hit[2] ?? '').trim();
        if (slot === '3') {
          const saidLine = body.replace(SAY_PREFIX, '').trim();
          if (saidLine !== '' && !PLACEHOLDER.test(saidLine)) said = saidLine;
        } else if (slot === '2') {
          const digit = Number((/\d/.exec(body) ?? ['2'])[0]);
          imp = digit >= 1 && digit <= 3 ? digit : 2;
        } else if (slot === '1') {
          note = body;
        }
        if (!done && said !== '' && imp > 0) {
          done = true;
          deps.fire(said, imp, note, now() - deps.startedAt);
        }
      }
    },
    say: () => said,
    imp: () => imp,
    note: () => note,
    fired: () => done,
  };
}
