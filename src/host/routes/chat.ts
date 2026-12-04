import type { RouteResult } from './types';

export interface PetWho {
  ok: true;
  petId: string;
  conf: Record<string, unknown>;
}
export interface PetWhoFail {
  ok: false;
  res: RouteResult;
}

export interface ChatRouteDeps {
  /** pet 必填且必须真实存在；surface 只在 POST 时校验 */
  requirePet(
    params: URLSearchParams,
    cfg: () => Record<string, Record<string, unknown>>,
    opts?: { surface?: boolean },
  ): PetWho | PetWhoFail;
  cfg(): Record<string, Record<string, unknown>>;
  /** 这只宠物配的记忆轮数（1 轮 = 1 问 1 答） */
  memoryRounds(conf: Record<string, unknown>): number;
  /** 今天的回声，截尾 rounds 轮（与 chatWithPet 同一份来源） */
  recentMessages(source: 'chat', rounds: number): Promise<unknown[]>;
  /** 走完一整轮聊天（提示词/桥接/记忆/出声都在 mind/chat.ts）。voice=true 表示这串是语音转写 */
  chat(petId: string, text: string, opts?: { voice?: boolean }): Promise<unknown>;
  /** 手动「看一眼」；useHeld=true 时优先用 keydown 存下的那张 */
  lookNow(useHeld?: boolean): Promise<unknown>;
  /** 按下 Alt+G 就截一张先存着（短按 /look-now、长按 /chat 共用这一张） */
  captureLook(): Promise<unknown>;
  /** 陪伴一拍：没在陪伴就临时起一拍、跑完就停，不把她留在「开着」的状态 */
  companionTick(): Promise<{ ok: boolean; tick?: string; temporary?: boolean; reason?: string; message?: string }>;
}

/** 语音转写的前缀：ASR 同音错字多，标一句让模型（本地或 DSH 那边）按意思理解、自己纠错。
 *  【2026-11-26 哥哥 m07447】只贴在 POST /chat 且 `voice:true` 的正文前面——打字进来的消息一个字不动。 */
export const VOICE_PREFIX = '【语音·转写可能有错别字，按意思理解】';

const methodNotAllowed: RouteResult = { kind: 'json', status: 405, obj: { error: 'method not allowed' } };

/**
 * 跟宠物互动一次的四条：/chat（读记忆窗口 + 说一句）、/look-capture（按下 Alt+G 先截图）、
 * /look-now（手动看一眼）、/companion-tick（陪伴一拍）。四条都是「写操作要令牌」，
 * 也都把异常折成 ok:false。
 */
export async function handleChatRoutes(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: ChatRouteDeps,
): Promise<RouteResult | undefined> {
  // 陪伴一拍
  if (rest === 'companion-tick') {
    if (method !== 'POST') return methodNotAllowed;
    try {
      const who = deps.requirePet(url.searchParams, () => deps.cfg());
      if (!who.ok) return who.res;
      const ticked = await deps.companionTick();
      if (!ticked.ok) {
        return {
          kind: 'json',
          status: 200,
          obj: { ok: false, reason: ticked.reason ?? 'companion-not-ready', message: ticked.message },
        };
      }
      return { kind: 'json', status: 200, obj: { ok: true, tick: ticked.tick, temporary: ticked.temporary === true } };
    } catch (e) {
      return {
        kind: 'json',
        status: 200,
        obj: { ok: false, reason: 'companion-tick-error', message: e instanceof Error ? e.message : String(e) },
      };
    }
  }

  // 按下 Alt+G 那一下先截一张存着：短按的 /look-now 用这张，长按的语音 /chat 也带走这张
  if (rest === 'look-capture') {
    if (method !== 'POST') return methodNotAllowed;
    try {
      const who = deps.requirePet(url.searchParams, () => deps.cfg());
      if (!who.ok) return who.res;
      const result = await deps.captureLook();
      return { kind: 'json', status: 200, obj: result };
    } catch (e) {
      return {
        kind: 'json',
        status: 200,
        obj: { ok: false, reason: 'look-capture-error', message: e instanceof Error ? e.message : String(e) },
      };
    }
  }

  // 一眼看：名字不能叫 look——桥插件那条 /look 是「看一张本地图片」，同一条链上会先匹配到它
  if (rest === 'look-now') {
    if (method !== 'POST') return methodNotAllowed;
    try {
      const who = deps.requirePet(url.searchParams, () => deps.cfg());
      if (!who.ok) return who.res;
      const result = await deps.lookNow(url.searchParams.get('held') === '1');
      return { kind: 'json', status: 200, obj: result };
    } catch (e) {
      return {
        kind: 'json',
        status: 200,
        obj: { ok: false, reason: 'look-error', message: e instanceof Error ? e.message : String(e) },
      };
    }
  }

  // 对话：GET 读最近记忆窗口；POST 携带历史生成回复并写入记忆
  // 记忆唯一读写方 = host（memory.json；浏览器/桌面两端都只是客户端）
  if (rest !== 'chat') return undefined;
  if (method !== 'GET' && method !== 'POST') return methodNotAllowed;
  try {
    // `?rounds=`：GET 专属的查看参数——只决定这次读多少轮（不写记忆，也不改变后续对话
    // 往上下文里带多少，所以 POST 不认它）。与 surface 同一处境：参数级校验放在读盘之前。
    const roundsRaw = method === 'GET' ? url.searchParams.get('rounds') : null;
    let roundsOverride: number | null = null;
    if (roundsRaw !== null && roundsRaw.trim() !== '') {
      const n = Number(roundsRaw);
      if (!Number.isInteger(n) || n < 0 || n > 200) {
        return {
          kind: 'json',
          status: 200,
          obj: { ok: false, reason: 'bad-request', message: 'rounds 必须是 0–200 的整数（不传则用配置）' },
        };
      }
      roundsOverride = n;
    }
    // pet **必填**且必须真实存在：收紧前这里是 `?? ''`——人设/配图按 main 条目取，记忆会以那个
    // （不存在的）id 新建一个分桶，回复写进没人消费的 `pets[""].say`，还回 ok:true。
    // 惰性 + 记忆化：pet 空串时完全不读配置；GET 分支复用同一次读取。
    let cfgCache: Record<string, Record<string, unknown>> | undefined;
    const cfg = (): Record<string, Record<string, unknown>> => (cfgCache ??= deps.cfg());
    // surface 只对 POST 校验：GET 是读记忆，跟宠物显示在哪一端无关
    const who = deps.requirePet(url.searchParams, cfg, { surface: method === 'POST' });
    if (!who.ok) return who.res;
    const petId = who.petId;
    if (method === 'GET') {
      // 传了 ?rounds= 就用传的（含 0 = 空历史），没传才回落到配置。
      // 历史只来自**今天**的回声（跨天即清零），与 chatWithPet 同一份来源。
      const rounds = roundsOverride ?? deps.memoryRounds(who.conf);
      const messages = await deps.recentMessages('chat', rounds);
      return { kind: 'json', status: 200, obj: { ok: true, messages, rounds } };
    }
    const parsed = (JSON.parse(body ?? 'null') as Record<string, unknown> | null) ?? {};
    const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
    if (!text) {
      return { kind: 'json', status: 200, obj: { ok: false, reason: 'bad-request', message: '消息为空' } };
    }
    if (text.length > 2000) {
      return {
        kind: 'json',
        status: 200,
        obj: { ok: false, reason: 'bad-request', message: '消息过长（限 2000 字）' },
      };
    }
    // 语音转写才贴前缀（听.py 会带 voice:true），打字进来的原样交出去：
    // 前缀同时进记忆与桥，所以 DSH 那边也看得见「这是语音、可能错字」。
    const voice = parsed.voice === true;
    const result = await deps.chat(petId, voice ? VOICE_PREFIX + text : text, voice ? { voice: true } : undefined);
    return { kind: 'json', status: 200, obj: result };
  } catch (e) {
    // 配置已由 readAllConfig 保证正确（不再有 config-error 分支）；其余（IO/LLM）→ generate-error
    return {
      kind: 'json',
      status: 200,
      obj: { ok: false, reason: 'generate-error', message: e instanceof Error ? e.message : String(e) },
    };
  }
}
