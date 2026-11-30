import { createHash } from 'node:crypto';
import type { RouteResult } from './routes/types';

/**
 * 念之前的「剪句子」：超过 maxChars 就在**句末标点**处断，实在没有标点才硬切。
 * /say-loud 与摘要兜底都用它——哥哥 11-01：「原版输出不要直接发给语音」，语音只吃短句。
 */
export function clipForVoice(raw: string, maxChars: number): string {
  const text = String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= maxChars) return text;
  const head = text.slice(0, maxChars);
  const cut = Math.max(
    head.lastIndexOf('。'),
    head.lastIndexOf('！'),
    head.lastIndexOf('？'),
    head.lastIndexOf('；'),
    head.lastIndexOf('，'),
  );
  if (cut >= Math.floor(maxChars * 0.4)) return head.slice(0, cut + 1).trim();
  return head.trim() + '…';
}

/**
 * 把模型吐出来的摘要切成「最多两句、每句 ≤ maxChars」。
 * 先按句末标点切；单句超长就在逗号处断（断不动才硬切），保证气泡不会被撑爆。
 */
export function splitSummary(raw: string, maxChars: number): string[] {
  const cleaned = String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[*_`#>]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^["“”'‘’]+|["“”'‘’]+$/g, '')
    .trim();
  if (cleaned === '') return [];
  const queue = cleaned
    .split(/(?<=[。！？!?；;])/u)
    .map((s) => s.trim())
    .filter((s) => s !== '');
  const out: string[] = [];
  for (const seg of queue) {
    if (out.length >= 2) break;
    let rest = seg.replace(/[。！？!?；;]+$/u, '').trim();
    while (rest.length > maxChars && out.length < 2) {
      const comma = Math.max(rest.lastIndexOf('，'), rest.lastIndexOf('、'), rest.lastIndexOf(','));
      const at = comma >= Math.max(8, Math.floor(maxChars * 0.4)) ? comma : maxChars;
      const head = rest.slice(0, at).trim();
      if (head !== '') out.push(head);
      rest = rest.slice(at + 1).trim();
    }
    if (rest !== '' && out.length < 2) out.push(rest);
  }
  // 哥哥 11-01：「没有正常压缩」——原来每句都剥掉句末标点，join('') 之后是「A句B句」连成一片。
  // 摘要器本来就该是一句一句的，这里补回句号（最后一句也补），念出来才有停顿。
  return out
    .slice(0, 2)
    .map((s) => (/[。！？!?…]$/u.test(s) ? s : `${s}。`));
}

/** 兜底选句时的「信息量」信号：数字、结论词、代价/下一步这类能直接听懂的东西。 */
const KEY_HINTS = /(结论|原因|根因|所以|因此|改成|建议|风险|代价|下一步|问题|修好|失败|原因|毫秒|秒|%|倍)/;

function infoScore(seg: string): number {
  const digits = seg.match(/\d/g);
  let score = digits === null ? 0 : digits.length * 2;
  if (KEY_HINTS.test(seg)) score += 3;
  score += Math.min(6, Math.floor(seg.length / 20));
  return score;
}

/**
 * 本地兜底选句：第一句 + **信息量最大的一句**（每句 ≤ maxChars）。
 * 为什么不取「前两句」：多数回复的重头在中间和结尾，只取开头等于没听到重点
 * （哥哥 11-25 报「只读很多时候第一句，后面会被截断」）。
 * 为什么不再固定「首句 + 末句」（2026-11-26）：末句常是客套或反问，真正的数字和结论
 * 在中间那几句 —— 哥哥报「摘要只念第一段、关键词没念到」。现在按信息量挑第二句，
 * 末句只在它自己分最高时才被选中。
 */
export function pickTwoSentences(raw: string, maxChars: number): string[] {
  const segs = String(raw ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/(?<=[。！？!?；;…\n])/u)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s !== '');
  if (segs.length === 0) return [];
  const ensure = (s: string): string => (/[。！？!?…]$/u.test(s) ? s : `${s}。`);
  if (segs.length === 1) return [ensure(clipForVoice(segs[0], maxChars))];
  const head = clipForVoice(segs[0], maxChars);
  let best = '';
  let bestScore = -1;
  for (const seg of segs.slice(1)) {
    const clipped = clipForVoice(seg, maxChars);
    if (clipped === head || clipped === '') continue;
    const score = infoScore(seg);
    if (score > bestScore) {
      bestScore = score;
      best = clipped;
    }
  }
  if (best === '') return [ensure(head)];
  return [ensure(head), ensure(best)];
}

/**
 * 送模型之前先给超长原文减负：头 1600 + 尾 2000。
 * 为什么：几万字的回复整段塞进去，模型常只抓开头（哥哥 11-01 就报过「只总结前半段」）。
 */
export function trimForSummary(raw: string): string {
  const text = String(raw ?? '');
  if (text.length <= 4000) return text;
  return `${text.slice(0, 1600)}\n……（中间省略）……\n${text.slice(-2000)}`;
}

// ---- 摘要缓存：10 分钟内同一段原文直接复用（最多 64 条，超出淘汰最久未用的）
const SUMMARY_CACHE_TTL_MS = 10 * 60_000;
const SUMMARY_CACHE_MAX = 64;
const summaryCache = new Map<string, { at: number; sentences: string[] }>();

function summaryCacheRead(key: string): string[] | undefined {
  const hit = summaryCache.get(key);
  if (!hit) return undefined;
  if (Date.now() - hit.at > SUMMARY_CACHE_TTL_MS) {
    summaryCache.delete(key);
    return undefined;
  }
  // 命中即刷新位置：Map 的迭代顺序就是最近使用顺序，删了重插就挪到队尾。
  summaryCache.delete(key);
  summaryCache.set(key, hit);
  return hit.sentences;
}

function summaryCacheWrite(key: string, sentences: string[]): void {
  summaryCache.delete(key);
  summaryCache.set(key, { at: Date.now(), sentences });
  while (summaryCache.size > SUMMARY_CACHE_MAX) {
    const oldest = summaryCache.keys().next();
    if (oldest.done) break;
    summaryCache.delete(oldest.value);
  }
}

export interface SummarizeDeps {
  /** 配置里到底有没有这只宠物（没有就 404） */
  hasPet(petId: string): boolean;
  /** 摘专用的模型配置：已补过 AI 设置那一份，且**不含会话**（摘要走会话会把 DSH 又叫一遍） */
  summarizeConfig(petId: string): unknown;
  gateway(config: unknown): unknown;
  /** 叫一次模型：12 秒上限，原文已减负 */
  generate(gateway: unknown, system: string, source: string): Promise<{ ok: boolean; text?: string; reason?: string }>;
  /** mind.log 里留一行（送进来的原文长度/首尾，或兜底原因） */
  log(message: string): void;
}

/**
 * /summarize：把一段话压成「最多两句、每句 ≤60 字」。桥插件在回合结束时调，
 * 气泡和朗读都吃这一份；压不出来就给本地兜底（首句 + 末句），绝不让上游去截到 60 字。
 */
export async function handleSummarizeRoute(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: SummarizeDeps,
): Promise<RouteResult | undefined> {
  if (rest !== 'summarize') return undefined;
  if (method !== 'POST') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
  let parsedSum: Record<string, unknown>;
  try {
    parsedSum = JSON.parse(body ?? '') as Record<string, unknown>;
  } catch {
    return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
  }
  const source = typeof parsedSum.text === 'string' ? parsedSum.text.trim() : '';
  if (!source) return { kind: 'json', status: 400, obj: { ok: false, error: 'text 必填' } };
  // 【本鱼 · 11-01】摘要调试：哥哥报「只总结前半段」，先把送进来的原文长度和首尾记下来，
  // 好分清是上游把文本截了、还是模型自己只看了开头。
  deps.log(
    `chars=${source.length} head=${source.slice(0, 120).replace(/\s+/g, ' ')} | tail=${source.slice(-120).replace(/\s+/g, ' ')}`,
  );
  const maxChars = Math.min(120, Math.max(20, Number(parsedSum.maxChars) || 60));
  // 【汐儿 · 11-03】提速一：短文本不值得走一次模型往返（实测 0.6~2.8s），按句切一下就能用，
  // 也更忠于原文（模型面对一两句常会改写语气）。阈值取 maxChars*2：这正是摘要的目标长度。
  const directCut = splitSummary(source, maxChars);
  if (source.length <= maxChars * 2 && directCut.length > 0) {
    return {
      kind: 'json',
      status: 200,
      obj: { ok: true, sentences: directCut, text: directCut.join(''), source: 'short' },
    };
  }
  // 【汐儿 · 11-03】提速二：同一条回复会被重复摘（重连、重试、桥插件重放），10 分钟内直接复用。
  const cacheKey = `${maxChars}:${createHash('sha1').update(source).digest('hex')}`;
  const cached = summaryCacheRead(cacheKey);
  if (cached !== undefined) {
    return {
      kind: 'json',
      status: 200,
      obj: { ok: true, sentences: cached, text: cached.join(''), source: 'cache' },
    };
  }
  const petId = String(url.searchParams.get('pet') ?? 'main');
  if (!deps.hasPet(petId)) return { kind: 'json', status: 404, obj: { error: `unknown pet: ${petId}` } };
  // 对话后端可能选了「会话」——摘要不能走会话（那会把 DSH 又叫一遍、无递归尽头），
  // 所以 summarizeConfig 只认自己的远端/本地模型。
  const gateway = deps.gateway(deps.summarizeConfig(petId));
  // 【汐儿 · 11-03】哥哥说摘要「有点笨」：旧提示词还是书面语，模型会照抄
  // 「2807ms」「/say-loud」「src/host/...」这类念不出来也听不懂的东西，
  // 还常把最亮的数字丢掉（实测 381 字那条，「2807ms → 37ms」整段没被选上）。
  // 改成「说给耳朵听」的口径：先通读、第一句给最要紧的结论、第二句给最有用的
  // 对比数字或待办；明令禁掉路径/函数名/命令/网址/下划线/斜杠，数字念顺口。
  const system = [
    '你是「说给耳朵听」的转述器：把一段回复改成两句能直接念出来的家常话，不是说给人看的报告。',
    `长度：最多两句；每句不超过 ${maxChars} 字；两句合起来 ${maxChars}–${maxChars * 2 - 20} 字，别只留个零头。`,
    '先通读全文再动笔。多数回复的重头在中间或结尾（结论、前后对比的数字、风险、下一步），别照着开头抄。',
    '第一句说「最要紧的那件事」（修好了什么 / 结论是什么 / 有什么变化）；第二句补一个最有用的细节：前后对比的数字、要哥哥拿主意的事、下一步。',
    '口播忌讳：不要出现文件路径、函数名、命令、网址、下划线、斜杠、括号编号；变量名和布尔值换成中文说法。数字念得顺口（「从快三秒变成几十毫秒」比「2807ms 降成 37ms」好听）。',
    '语气自然，像妹妹跟哥哥说事：不要开头问候（气泡自己带语气），不要「已完成相关操作」「一切正常」这种空话，也不要编原文没有的数字。',
    '只输出这两句本身，不要引号、编号、解释。原文本来只有一两句就照原样说。',
  ].join('');
  // 【汐儿 · 11-25 哥哥报「只读很多时候第一句」】摘要失败绝不能再让上游去「截到 60 字」——
  // 那条退路就是「只剩第一句」的根。这里统一给一份本地兜底：首句 + 信息量最大的一句，永远两句可念。
  const fallback = pickTwoSentences(source, maxChars);
  // 【汐儿 · 11-26】哥哥问「摘要怎么老只念第一段」：先把每次的实际耗时记下来，
  // 好分清是模型慢（超时退兜底）还是兜底选句选得差。只多一行日志，行为不变。
  const started = Date.now();
  try {
    const result = await deps.generate(gateway, system, trimForSummary(source));
    if (!result.ok) {
      deps.log(`fallback ms=${Date.now() - started} reason=${String(result.reason ?? '')}`);
      return {
        kind: 'json',
        status: 200,
        obj: { ok: true, sentences: fallback, text: fallback.join(''), source: 'fallback', reason: result.reason },
      };
    }
    let sentences = splitSummary(result.text ?? '', maxChars);
    if (sentences.length === 0) {
      deps.log(`fallback ms=${Date.now() - started} reason=empty`);
      return {
        kind: 'json',
        status: 200,
        obj: { ok: true, sentences: fallback, text: fallback.join(''), source: 'fallback', reason: 'empty' },
      };
    }
    // 模型只给了一句（多半是照抄开头）：把原文结尾补上，别让耳朵只听到一半。
    if (sentences.length === 1 && fallback.length > 1 && fallback[1] !== sentences[0]) {
      sentences = [sentences[0], fallback[1]];
    }
    summaryCacheWrite(cacheKey, sentences);
    deps.log(`done source=model ms=${Date.now() - started} sentences=${sentences.length}`);
    return { kind: 'json', status: 200, obj: { ok: true, sentences, text: sentences.join(''), source: 'model' } };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log(`fallback ms=${Date.now() - started} reason=exception ${message.slice(0, 120)}`);
    return {
      kind: 'json',
      status: 200,
      obj: { ok: true, sentences: fallback, text: fallback.join(''), source: 'fallback', reason: 'failed' },
    };
  }
}
