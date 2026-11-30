/**
 * 对话生成（host 半侧）：用 DSH 的 LLM 统一抽象层（ctx.llm）按条目配置的 chatModel
 * （留空 = 当前对话用的 provider/model）生成一句回复。与碎碎念（generateWhisper）同构，区别是：
 *  - 输入带历史对话（memory.json 截取的最近 N 轮），历史以 user/assistant 消息进入请求；
 *  - user 消息 = 用户刚输入的话（不是"随便叨叨"指令）；
 *  - 回复放宽到 256 token（对话比碎碎念可说得稍多），超时放宽到 60s。
 *
 * 设计：
 *  - provider/model：条目配置的 chatModel 优先（留空 = 不指定），失败回落到
 *    agentDefaultModel.currentSelection()（当前对话的模型，与余额/碎碎念同源）重试一次——
 *    候选链见 model-selection.ts；
 *  - system = 用户配置的 whisperPrompt（人设：碎碎念与对话共用同一人设）；
 *  - reasoningEffort: 'off' —— 仅当模型声明支持 reasoning effort（含 "off"）时传，
 *    关闭深度思考：闲聊对话不需要推理。无 reasoning 元数据的模型（如
 *    reasoningEfforts: false）显式传 off 会被 dsh-llm 判为 UNSUPPORTED_REASONING_EFFORT
 *    并折叠成空流（表现为"模型未返回文本"），因此这类模型省略该字段（语义等价于不传）；
 *  - sessionId: PET_CALL_IDENTITY —— 调用身份（见 llm-call.ts）；
 *  - 无正文时读 BlockAssembler.finish 报真实失败原因（dsh-llm 把适配器抛错折进终止块）；
 *  - 历史 assistant 消息用 createAssistantMessage 构造（provider/model 记当前选择，
 *    仅作消息角色载体，不涉及适配器回放）；
 *  - 流式收集 + BlockAssembler 拼装文本；生成失败显式返回结构化原因，不伪造文案。
 *
 * 配图（可选，pool 非空时）：与碎碎念「随机抽」不同——对话有真实上下文（用户输入 + 历史），
 * 故把整张表情包清单交给模型由它**按语境选**一张；模型在末尾附标记 [图:名称]，
 * host 解析并**只在池内命中时**采纳（防幻觉出池外名称），未选/选错则不配图
 * （对话配图是点缀，不强制每句都带）。
 */

import { BlockAssembler, createAssistantMessage, createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import { PET_CALL_IDENTITY, noTextReason } from './llm-call';
import { supportsReasoningOff } from './llm-reasoning';
import { extractChatImage, memeCatalog, type MemeEntry } from './memes';
import { modelCandidates, modelLabel, type ModelRef } from './model-selection';
import { takeReadySentences } from './say-split';
import type { ScreenImageBlock, ScreenImageDataBlock } from './screen-image';
import type { TokenUsage } from './core/token-usage';

/** 能随对话一起交给模型的图片块：插件模式带附件引用（attachment），独立模式带字节（data） */
export type ChatImagePart = ScreenImageBlock | ScreenImageDataBlock;

/** 看上去像「接口不收图」的失败（独立模式无法预先知道模型收不收图，只能照这个判据退纯文字） */
function looksLikeImageRejection(message?: string): boolean {
  if (message === undefined || message === '') return false;
  return /image|vision|modal|图片|不支持|400|422/iu.test(message);
}

/** 生成失败原因（与 shared/whisper.ts 的 WhisperState 失败分支同构） */
export type ChatGenerateResult =
  /** usage 只在网关拿到供应商真实 token 数时出现；DSH 会话后端没有，别补假数。 */
  | { ok: true; text: string; image?: string; usage?: TokenUsage }
  | { ok: false; reason: 'provider-missing' | 'generate-error'; message?: string };

/** 记忆中的一条消息（与 shared/chat.ts 的 ChatMessage 同构） */
export interface ChatMemoryMessage {
  role: 'user' | 'assistant';
  content: string;
  ts: number;
}

/** 单次生成超时（ms）：对话等 LLM 回复，60s 足够 */
const TIMEOUT_MS = 60_000;

/** 配图指令：**进 system**，绝不写进 user 正文。
 *  【汐儿 · 11-10】11-09 晚它被接在用户那句话尾巴上，小模型把「[配图]…[图:名称]」读成
 *  「哥哥这轮带了图」，答出「哥哥还配了图」「只看到图的占位」。指令属于系统口径，不是用户说的话。 */
function imageInstruction(pool: MemeEntry[]): string {
  return (
    '\n\n[可用表情包] 这是**你自己**可以附在回复里的表情包清单（哥哥并没有给你发图，也没有任何图片内容）。\n' +
    '想在回复结尾附一张给哥哥看，就从下列清单里挑最贴合当前语境的：\n' +
    memeCatalog(pool) +
    '\n挑中就在回复最后另起一行写 [图:名称]（名称原样照抄）；没有合适的就完全不要写这个标记。' +
    '\n不要向哥哥描述清单里的图，也不要问他发的是什么图。'
  );
}

/**
 * 生成一句对话回复。
 * @param ctx 宿主上下文（注入 agentDefaultModel / llm）
 * @param system 人设提示词（whisperPrompt）
 * @param history 最近记忆（按时间正序；user/assistant 交替）
 * @param userText 用户刚输入的话
 * @param pool 表情包候选池（开启对话配图时传入；空/缺省 = 纯文本，指令与解析都不介入）
 * @param preferred 条目配置单独指定的模型（chatModel）；缺省 / 留空 = 只用当前对话的模型
 * @returns 回复文本（+ 命中池内的配图名），或结构化失败（provider 缺失 / 生成错误）
 */
export async function generateChat(
  ctx: { agentDefaultModel: { currentSelection(): { provider: string; model: string } }; llm?: unknown },
  system: string,
  history: ChatMemoryMessage[],
  userText: string,
  pool: MemeEntry[] = [],
  preferred?: ModelRef,
  /**
   * 一起交给模型的图片（「真发图」开关打开时才有；空 = 纯文本，与旧行为逐字一致）。
   * 模型不支持看图时由 dsh-llm 自己过滤掉，文字照常到，所以这里不做能力判断。
   */
  images: readonly ChatImagePart[] = [],
): Promise<ChatGenerateResult> {
  // 候选链：配置的模型优先 → 当前对话的模型兜底（chatModel 留空时链上只有后者，与旧版逐字一致）
  const candidates = modelCandidates(ctx, preferred);
  if (candidates.length === 0) {
    return { ok: false, reason: 'provider-missing', message: '当前对话未配置模型' };
  }
  const llm = (ctx as { llm?: { stream(o: unknown): AsyncIterable<unknown> } }).llm;
  if (!llm || typeof llm.stream !== 'function') {
    return { ok: false, reason: 'generate-error', message: 'LLM 服务不可用' };
  }
  // 依次尝试：配置的模型失败（凭据被删 / 模型下架 / 该服务商没配 key）时**回落到当前对话的模型
  // 重试一次**，仍失败才抛出失败原因——最后一次是用户当前真正在用的模型，报错更有意义。
  // 兜底文案与失败分支同源，避免两处字面量漂移
  let last: ChatGenerateResult = { ok: false, reason: 'generate-error', message: noTextReason(undefined) };
  for (const [i, sel] of candidates.entries()) {
    const result = await generateWith(ctx, llm, sel, system, history, userText, pool, images);
    if (result.ok) return result;
    last = result;
    // 回落要留痕：配的模型没生效时能在日志里看到原因（否则"我明明配了 A，怎么还是用 B"没法查）
    if (i + 1 < candidates.length) {
      console.warn(
        `dsh-pet: 对话用 ${modelLabel(sel)} 生成失败（${result.message ?? result.reason}），回落到 ${modelLabel(candidates[i + 1])}`,
      );
    }
  }
  // 独立模式（自己填 key）不知道模型收不收图：带图那次被接口拒了，就**退成纯文字再跑一遍**——
  // 不能因为一张图把整句话丢掉。只在这种「像图片被拒」的失败上重试，鉴权/限流别瞎试。
  if (images.length > 0 && !last.ok && last.reason === 'generate-error' && looksLikeImageRejection(last.message)) {
    console.warn('dsh-pet: 模型不收图，退回纯文字重试一次');
    for (const sel of candidates) {
      const result = await generateWith(ctx, llm, sel, system, history, userText, pool, []);
      if (result.ok) return result;
      last = result;
    }
  }
  return last;
}

/** 用**一个**确定的 provider/model 跑一次对话生成（候选链的一环；失败原样返回结构化原因，不吞） */
async function generateWith(
  ctx: { llm?: unknown },
  llm: { stream(o: unknown): AsyncIterable<unknown> },
  sel: ModelRef,
  system: string,
  history: ChatMemoryMessage[],
  userText: string,
  pool: MemeEntry[],
  images: readonly ChatImagePart[] = [],
): Promise<ChatGenerateResult> {
  // 历史 → dsh-llm 消息：user 经 createUserMessage（plugin 来源），assistant 经 createAssistantMessage
  const historyMessages = history.map((m) =>
    m.role === 'user'
      ? createUserMessage({
          content: [{ type: 'text', text: m.content }],
          source: { kind: 'user' },
        })
      : createAssistantMessage({
          content: [{ type: 'text', text: m.content }],
          source: { provider: sel.provider, model: sel.model },
        }),
  );

  const deadline = AbortSignal.timeout(TIMEOUT_MS);
  // 仅当模型声明支持 reasoning effort（含 "off"）时才传，否则省略：
  // 无 reasoning 元数据的模型（如 reasoningEfforts: false）显式传 off 会被
  // dsh-llm 判为 UNSUPPORTED_REASONING_EFFORT 并折叠成空流（表现为"模型未返回文本"）。
  const supportsOff = await supportsReasoningOff(ctx, sel.provider, sel.model);
  // 配图：池非空才把清单与指令进 system（空池 = 关闭配图，与旧行为逐字一致）
  // 【汐儿 · 11-10】原先拼在 user 正文尾巴上，导致模型以为用户发了图 —— 改成系统口径。
  const wantImage = pool.length > 0;
  const options = {
    provider: sel.provider,
    model: sel.model,
    // 调用身份（见 llm-call.ts）：缺它时 opencode-go 回 400
    sessionId: PET_CALL_IDENTITY,
    messages: [
      ...historyMessages,
      createUserMessage({
        // 图挂在文字后面：文字是这次的话头（含「刚才看了一眼屏幕」那段描述），
        // 图是佐证。模型不支持看图时 dsh-llm 只丢图、文字照样进上下文。
        content: [{ type: 'text', text: userText }, ...images] as never,
        source: { kind: 'user' },
      }),
    ],
    system: wantImage ? system + imageInstruction(pool) : system,
    // 不显式限 maxTokens：与碎碎念同因——推理模型把思考计入预算，显式小上限会截断正文；
    // 不传由 dsh-llm 按适配器 defaultMaxTokens 兜底，对话短回复输出仍短。
    temperature: 1,
    // 统一关闭深度思考：闲聊对话不需要推理（与碎碎念同一约束；仅模型声明支持时传）
    ...(supportsOff ? { reasoningEffort: ReasoningEffortId('off') } : {}),
    signal: deadline,
  };

  const assembler = new BlockAssembler();
  try {
    for await (const chunk of llm.stream(options)) {
      assembler.push(chunk as Parameters<BlockAssembler['push']>[0]);
    }
  } catch (e) {
    return {
      ok: false,
      reason: 'generate-error',
      message: e instanceof Error ? e.message : String(e),
    };
  }
  const text = assembler
    .blocks()
    .filter((b) => b.type === 'text')
    .map((b) => ('text' in b ? (b as { text: string }).text : ''))
    .join('')
    .trim();
  if (!text) return { ok: false, reason: 'generate-error', message: noTextReason(assembler.finish) };
  // 配图解析：命中池内才采纳并剥离标记；未选/幻觉名称 → 原样返回纯文本
  if (!wantImage) return { ok: true, text };
  const picked = extractChatImage(text, pool);
  return picked.image ? { ok: true, text: picked.text, image: picked.image } : { ok: true, text: picked.text };
}

/**
 * 走**网关**生成一句对话回复（自己填 key / 本地模型；与走 dsh-llm 的那条并存）。
 *
 * 差异只在"怎么调"：系统人设、当天历史的拼装方式、配图指令与解析**逐字复用**这里的常量，
 * 保证两条后端说出来的话风格一致。
 */
export async function generateChatViaGateway(
  gateway: {
    chat(request: {
      /** 【11-25 任务 5】带图时给最后那条 user 消息一个本地绝对路径，网关会读成 data URL */
      messages: Array<{ role: 'system' | 'user' | 'assistant'; text: string; image?: string }>;
      signal?: AbortSignal;
    }): AsyncIterable<{ type: string; text?: string; usage?: TokenUsage; error?: { message: string } }>;
  },
  system: string,
  history: ChatMemoryMessage[],
  userText: string,
  pool: MemeEntry[] = [],
  timeoutMs = TIMEOUT_MS,
  /** 【汐儿 · 11-17 第 3 批】外面来的取消信号（他被新消息顶掉时，这一轮不必再算完） */
  externalSignal?: AbortSignal,
  /**
   * 【汐儿 · 11-20 半流式】每确定一句就报一次；调用方拿去提前合成嗓子（省掉「整段生成完才开口」）。
   * 不传 = 老行为，一字不差。
   */
  onSentence?: (line: string) => void,
  /**
   * 【11-25 任务 5】「真发图」：这一轮的提问要不要连着一张截图一起发（本地绝对路径）。
   * 后端不收图时网关自己会退成纯文本再发一次，这里不用管。
   */
  imagePath?: string,
): Promise<ChatGenerateResult> {
  const wantImage = pool.length > 0;
  // 【汐儿 · 11-10】配图清单进 system，user 正文保持纯文本（原先拼在用户那句尾巴上，
  // 小模型会读成「哥哥给我发了图」）。
  const systemContent = wantImage ? system + imageInstruction(pool) : system;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = externalSignal === undefined ? timeout : AbortSignal.any([timeout, externalSignal]);
  let text = '';
  /** 网关 done 帧带回来的真实 usage；没有就 undefined。 */
  let usage: TokenUsage | undefined;
  // 已经把哪几句报出去了（语气词并句会让边界后移，所以按「已报条数」而不是按内容去重）
  let emitted = 0;
  const report = (final: boolean): void => {
    if (onSentence === undefined) return;
    const ready = takeReadySentences(text, emitted, final);
    emitted += ready.length;
    for (const line of ready) {
      // 配图标记不是话，别拿去合成（`[图:可爱]` 会让嗓子念一句空气）
      if (/^\[图[:：][^\]]*\]$/u.test(line.trim())) continue;
      try {
        onSentence(line);
      } catch {
        // 预热失败只是一个优化没生效，绝不许影响正文
      }
    }
  };
  try {
    for await (const frame of gateway.chat({
      messages: [
        { role: 'system', text: systemContent },
        ...history.map((m) => ({ role: m.role, text: m.content })),
        {
          role: 'user',
          text: userText,
          ...(typeof imagePath === 'string' && imagePath !== '' ? { image: imagePath } : {}),
        },
      ],
      signal,
    })) {
      if (frame.type === 'text' && typeof frame.text === 'string') {
        text += frame.text;
        // 边收边报：末段不算（还会继续长），只看已经带句末标点的那几句
        report(false);
      }
      if (frame.type === 'done' && frame.usage !== undefined) usage = frame.usage;
      if (frame.type === 'error') {
        return { ok: false, reason: 'generate-error', message: frame.error?.message ?? '网关调用失败' };
      }
    }
  } catch (e) {
    return { ok: false, reason: 'generate-error', message: e instanceof Error ? e.message : String(e) };
  }
  report(true);
  text = text.trim();
  if (!text) return { ok: false, reason: 'generate-error', message: '模型回了空话' };
  const success = (resultText: string, image?: string): ChatGenerateResult => ({
    ok: true,
    text: resultText,
    ...(image === undefined ? {} : { image }),
    ...(usage === undefined ? {} : { usage }),
  });
  if (!wantImage) return success(text);
  const picked = extractChatImage(text, pool);
  return picked.image ? success(picked.text, picked.image) : success(picked.text);
}
