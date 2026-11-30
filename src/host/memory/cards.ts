/**
 * 长期卡片库（模块化第 26 步）：cards.json 的读写 + 换卷后叫她自己记卡片。
 *
 * 原来这三件事都长在 index.ts 里：一份 `cardCache` 缓存、两条读写（含溢出归档）、
 * 一段「叫模型从刚才那段对话里摘 1~2 条长期事实」。搬出来以后宿主只负责两件它才有的事：
 * 文件路径（userRoot 相关）与「用哪条模型路摘」（自带网关 / 借宿主聊天口）。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { makeCard, normalizeCardText, splitOverflow, type Card } from '../pipeline/cards';

export interface CardsDeps {
  /** 卡库文件（`<userRoot>/memory/cards.json`） */
  file: string;
  /** 溢出归档文件（`<userRoot>/memory/cards-archive.json`） */
  archiveFile: string;
  /**
   * 叫模型从一段对话里摘长期事实。两条模型路（自带网关 / 借宿主聊天口）是宿主的事，
   * 这里只要结果：摘出来的原文（可能带「-」表示没有），失败回 null。
   */
  extract(prompt: string): Promise<string | null>;
  /** 记一行日志（换卷后记了几张卡） */
  note(line: string): void;
}

export interface CardStore {
  /** 读卡库（第一次读盘，之后吃缓存；文件坏了当空库） */
  load(): Promise<Card[]>;
  /** 写卡库（超上限的进归档；写完更新缓存） */
  save(cards: Card[]): Promise<void>;
  /** 换完卷，叫她自己记 1~2 张长期卡（`by:'pet'`，11-18 待办第 11 条） */
  remember(turns: readonly { kind: string; text: string }[]): Promise<void>;
}

export function createCardStore(deps: CardsDeps): CardStore {
  let cache: Card[] | undefined;

  const load = async (): Promise<Card[]> => {
    if (cache !== undefined) return cache;
    try {
      const parsed = JSON.parse(await readFile(deps.file, 'utf8')) as { cards?: Card[] };
      cache = Array.isArray(parsed.cards) ? parsed.cards : [];
    } catch {
      cache = [];
    }
    return cache;
  };

  const save = async (cards: Card[]): Promise<void> => {
    const { keep, archive } = splitOverflow(cards);
    cache = keep;
    await mkdir(dirname(deps.file), { recursive: true });
    await writeFile(deps.file, JSON.stringify({ cards: keep }, null, 2) + '\n', 'utf8');
    if (archive.length > 0) {
      let old: Card[] = [];
      try {
        const parsed = JSON.parse(await readFile(deps.archiveFile, 'utf8')) as { cards?: Card[] };
        if (Array.isArray(parsed.cards)) old = parsed.cards;
      } catch {
        old = [];
      }
      await writeFile(deps.archiveFile, JSON.stringify({ cards: [...old, ...archive] }, null, 2) + '\n', 'utf8');
    }
  };

  /**
   * 换完卷，叫她自己记 1~2 张长期卡。
   *
   * 只挑「人、习惯、约定、梗」这类以后再聊会用到的；模型胡说或超时就算了，
   * 不阻塞换卷，也不往卡库里塞垃圾（同一句话已经在卡里就跳过）。
   */
  const remember = async (turns: readonly { kind: string; text: string }[]): Promise<void> => {
    const spoken = turns
      .filter((turn) => turn.kind !== 'heard')
      .map((turn) => (turn.kind === 'said' ? '你' : '他') + '：' + turn.text.replace(/\s+/gu, ' ').trim().slice(0, 80))
      .filter((line) => line.length > 4)
      .slice(-12);
    // 【11-18 缺口②】门槛从 4 句放宽到 2 句（哥哥：「条数放宽，限制字数即可」）——
    // 短聊也有值得记的东西，卡库大小交给 CARD_MAX / CARD_TOTAL_CHARS 去管。
    if (spoken.length < 2) return;
    const prompt =
      '下面是一段刚聊完的对话。请挑出最多两条以后再聊会用到的长期事实（他是谁、习惯、约定、梗），' +
      '每条一行、不超过 30 字、不要编号不要解释；没有值得记的就输出一个「-」。\n\n' +
      spoken.join('\n');
    const out = await deps.extract(prompt);
    if (out === null) return;
    const lines = out
      .split('\n')
      .map((line) => line.replace(/^[-\d.、*\s]+/gu, '').trim())
      .filter((line) => line !== '' && line !== '-')
      .slice(0, 2);
    if (lines.length === 0) return;
    const cards = await load();
    const known = new Set(cards.map((card) => normalizeCardText(card.text)));
    const fresh = lines
      .filter((line) => !known.has(normalizeCardText(line)))
      .map((line) => makeCard({ text: line, by: 'pet' }))
      .filter((card): card is NonNullable<typeof card> => card !== undefined);
    if (fresh.length === 0) return;
    await save([...cards, ...fresh]);
    deps.note('cards pet +' + fresh.length + ' ' + fresh.map((card) => card.text.slice(0, 12)).join(' / '));
  };

  return { load, save, remember };
}
