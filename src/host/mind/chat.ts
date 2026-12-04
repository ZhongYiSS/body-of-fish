/**
 * 想 · 听到一句话之后怎么回（聊天那一轮的主干）。
 *
 * 干什么：收话 → 记「听见」→ 取记忆/人设/现场拼 system → 该投桥就投桥 → 否则叫模型（查资料最多一轮）
 *   → 写记忆（照念屏幕的不要写）→ 撤「在想」→ 出声。返回这一轮说的话（桥模式返回占位）。
 * 什么时候别用：陪伴 / 一眼看那两条路各有自己的流程（见 `mind/speak-screen.ts` 等），别拿这里硬套。
 * 常见坑：
 *   - 「在想」必须在出声**之前**撤掉，否则 `sayWithVoice` 会被耳朵闸挡回来（ear-busy），永远不出声；
 *   - 模型失败也要撤 ear 相位，不然接下来 45 秒她一句都说不出来；
 *   - 她照念屏幕上的字（清单、报错）**不写进"她说的话"**，否则下一轮会自己喂自己；
 *   - 桥接成功时**不写 pet 记忆、也不出声**（DSH 那边自己记、自己回）。
 */
import { chatQuestion } from './chat-prompt';

export interface ChatHeld {
  shot: string;
  description: string;
  attachImage: boolean;
  /** 这一眼没被用上时的补做（投 DSH / 退回识图那条老路）；宿主给的，模块只管在失败时叫一次 */
  fallback: () => Promise<void>;
}

/** 宠物条目：宿主解析出来的成品配置，模块不解读、只原样递回宿主回调 */
export type ChatPeer = unknown;

export type ChatOutcome =
  | { ok: true; text: string; image?: string }
  | { ok: false; reason: 'provider-missing' | 'generate-error' | 'unknown-pet'; message?: string };

export interface AskInput {
  system: string;
  question: string;
  /** 表情池（配图指令与解析都在宿主那侧） */
  pool: unknown[];
  /** DSH 那一路要传给模型的图（自己填 key 那一路用 shot） */
  images: unknown[];
  /** 这一轮定的等级（想每问一次就开一轮，上一轮没算完的作废） */
  level: number;
  /** 自己填 key 的那条路带图（网关不认图会自己退成纯文本） */
  shot: string | undefined;
  /** 首句预热（半流式）；实现里只该真跑一次 */
  warm(line: string): void;
}

export interface AskOutcome {
  ok: boolean;
  /** 失败时宿主可能不给正文 */
  text?: string;
  image?: string;
  reason?: 'provider-missing' | 'generate-error';
  message?: string;
}

export interface ChatDeps {
  /** 记一次"人来过"（活动计数） */
  touchUser(): void;
  /** 把这句话当"听见"交给引擎并定级；返回等级（想和嘴都不许改） */
  hear(text: string): { level: number };
  /** 「记住：…」这种口头的要不要收成长期卡片 */
  rememberFrom(text: string): string | undefined;
  saveRemember(text: string): void;
  appendHeard(text: string): void;
  memoryBlock(text: string): Promise<string>;
  setEarPhase(phase: 'idle' | 'think'): void;
  findPet(petId: string): ChatPeer | undefined;
  /** 取出刚按下的那一张（可能是截图还在路上，等它一下；没有就 null） */
  takeHeld(): Promise<ChatHeld | null>;
  /** 「真发图」总闸（设置里那条） */
  sendImageEnabled(): boolean;
  /** 把截图变成模型能吃的一格；不认图 / 读不到就给一句提示 */
  imagePart(peer: ChatPeer, shot: string): Promise<{ ok: true; block: unknown } | { ok: false; message: string }>;
  hint(text: string, ms: number): void;
  dropThink(): void;
  /** 接入 DSH 时把这句话（和按着的图）投过去；true = 已经交给会话 */
  toBridge(text: string, held: ChatHeld | null): Promise<boolean>;
  searchOn(): boolean;
  /** 这一轮的 system（人设 + 记忆 + 说话规矩 + 为什么开口 + 现场；search 开着才拼工具说明） */
  system(peer: ChatPeer, memoryBlock: string, search: boolean): Promise<string>;
  /** 表情池（关着就是空数组） */
  pool(peer: ChatPeer): unknown[];
  ask(peer: ChatPeer, input: AskInput): Promise<AskOutcome>;
  /** 首句预热（半流式）：只预热第一句，后面的播放时再串 */
  warmFirst(line: string): void;
  /** 她回的那行是不是「要点名查资料」；不是就 null */
  toolCall(text: string): { query: string } | null;
  /** 她点名要查时的搜索（2 秒封顶）；拿不到就回 null */
  search(query: string): Promise<{ note: string } | null>;
  followSystem(base: string, note: string): string;
  rememberUser(text: string): Promise<void>;
  rememberPet(text: string): Promise<void>;
  /** 最近 10 分钟"看到"的笔记（判断是不是照念屏幕） */
  sightNotes(): Promise<string[]>;
  looksLikeEcho(text: string, notes: string[]): boolean;
  noteBubble(line: string): void;
  say(petId: string, text: string, image: string | undefined, level: number): void;
}

export async function chatWithPet(deps: ChatDeps, petId: string, text: string): Promise<ChatOutcome> {
  deps.touchUser();
  // 等级由「听」这里定好交出去，想和嘴都不许改（哥哥批注三）
  const heard = deps.hear(text);
  // 「记住：…」收进长期卡片；听到的话进这一卷
  const remember = deps.rememberFrom(text);
  if (remember !== undefined) deps.saveRemember(remember);
  deps.appendHeard(text);
  const memoryBlock = await deps.memoryBlock(text).catch(() => '');
  // 从「收到话」到「开口」之间是空窗（模型要几秒）：先挂【在想】，开口那一刻撤
  deps.setEarPhase('think');
  const found = deps.findPet(petId);
  // 宠物在"校验那次读"与这里之间被删了——这里还要先排记忆锁的串行队列（可能是秒级），这一支真会命中。
  // **明确失败：不生成、不写记忆也不写叶子**，否则 memory.json 里会永久留下一个已删宠物的分桶。
  if (!found) return { ok: false, reason: 'unknown-pet', message: '没有这只桌宠：' + petId };
  // 刚按住的「一眼看」：接 DSH 时图 + 这句拼成一条发过去；本地模式把描述并进提问
  const held = await deps.takeHeld();
  const question = chatQuestion(text, held);
  // 「真发图」：开关开着（或这一眼要求带图）、模型能吃图、截图还在，才把图交给模型
  const images: unknown[] = [];
  const attach = held !== null && (deps.sendImageEnabled() || held.attachImage);
  if (held !== null && attach) {
    const img = await deps.imagePart(found, held.shot);
    if (img.ok) images.push(img.block);
    else deps.hint(img.message, 2_600);
  }
  // 「接入 DSH」开着：话交给会话，回复由桥在回合结束时送回气泡——这边不生成、也不写 pet 记忆
  if (await deps.toBridge(text, held)) {
    await deps.rememberUser(text);
    // 回一句占位话：/chat 的调用方拿空文本会当成"她没回话"报错
    deps.hint('转给 DSH 了，等她回话', 2_200);
    deps.dropThink();
    // 状态也要一起撤：不撤的话接下来 45 秒里非 urgent 的声音全被挡
    deps.setEarPhase('idle');
    return { ok: true, text: '（已转给本鱼，等她回话）' };
  }
  // 「上网查」：把搜索当工具交给她，需要查时只回一行 [[web_search: 词]]
  const searchOn = deps.searchOn();
  const system = await deps.system(found, memoryBlock, searchOn);
  const pool = deps.pool(found);
  let warmed = false;
  const warm = (line: string): void => {
    if (warmed) return;
    warmed = true;
    deps.warmFirst(line);
  };
  const ask = (sys: string): Promise<AskOutcome> =>
    deps.ask(found, {
      system: sys,
      question,
      pool,
      images,
      level: heard.level,
      shot: attach && held !== null ? held.shot : undefined,
      warm,
    });
  let generated = await ask(system);
  if (!generated.ok) {
    deps.dropThink();
    // 生成失败也要撤 ear 状态，否则接下来 45 秒里她一句都说不出来
    deps.setEarPhase('idle');
    // 【11-26 漏洞 2】takeHeld 在开口之前就把那一眼取走了：这里生成不出来的话，
    // 图就白白丢了——他等来的只有沉默。既然这一眼还热着，补做掉（投 DSH 或退回识图那条老路）。
    // 失败只留痕，不影响本次返回。
    if (held !== null) {
      await held.fallback().catch((error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        deps.noteBubble(`held-fallback-fail ${message}`);
      });
    }
    return {
      ok: false,
      reason: generated.reason === 'provider-missing' ? 'provider-missing' : 'generate-error',
      ...(generated.message === undefined ? {} : { message: generated.message }),
    };
  }
  // 她点名要查：搜一次（2 秒封顶），把资料塞回去请她用自己的话答。最多查一轮，防死循环。
  let reply = generated.text ?? '';
  if (searchOn) {
    const call = deps.toolCall(reply);
    if (call !== null) {
      const outcome = await deps.search(call.query).catch(() => null);
      if (outcome !== null) {
        const second = await ask(deps.followSystem(system, outcome.note));
        if (second.ok) generated = second;
      }
    }
  }
  // 查一轮之后正文以第二次为准（第一次那行只是「我要查」的指令）
  reply = generated.text ?? '';
  // 记忆只存正文（配图属展示层，不进上下文——否则下次请求会把标记当历史读回去）
  await deps.rememberUser(text);
  // 如果这句基本是在照念屏幕上的字（验收清单、报错、测试结果），不存进「她说的话」
  const sightNotes = await deps.sightNotes().catch(() => [] as string[]);
  if (deps.looksLikeEcho(reply, sightNotes)) deps.noteBubble('echo-skip memory');
  else await deps.rememberPet(reply);
  // **回话本身就是等待的结束**：先把「在听 / 在想」撤掉再说话，否则会被 earMuted() 的闸挡回来
  deps.setEarPhase('idle');
  deps.dropThink();
  deps.say(petId, reply, generated.image, heard.level);
  if (generated.image === undefined) return { ok: true, text: reply };
  return { ok: true, text: reply, image: generated.image };
}
