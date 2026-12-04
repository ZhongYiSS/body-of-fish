/**
 * 说话的三条门：`/stop-loud`、`/say-loud`、`/whisper`。
 *
 * 干什么：把「立刻闭嘴 / 念一句给定的文本 / 立刻生成一句碎碎念」从 src/host/index.ts 搬出来。
 * 什么时候用：handlePetRoute 里 rest 命中这三条时调 `handleVoiceRoutes`；`undefined` = 不管。
 * 什么时候别用：别在渲染端引它；也**别把「说什么」的思考塞进来**——/whisper 走 publishWhisper，
 * /say-loud 是外面给文本，两条都不在这里决定内容。
 * 常见坑：
 *   1. `/say-loud` **不按「在听/在想」让路**（m24524）：听.py 的回话就走这条，挡了就是「说了没声音」。
 *      会插嘴的第三方走 /broadcast，那边才让路。
 *   2. 合成期间哥哥可能已经按了听键/看了图 —— 所以念完要拿 `epoch()` 对一次，变了就别再冒表情。
 *   3. /say-loud 的气泡由这里自己写（record 里的 onStart + 兜底各一次），**不是**让调用方再写一遍。
 */
import { createLoudOrder } from '../say/loud-order';
import type { RouteResult } from './types';

/** 合成出来的一段音频（services.voice.speak 的产物） */
export interface VoiceClip {
  audio: Uint8Array;
  mime: string;
}

export interface VoiceServices {
  voice: {
    speak(req: { text: string; voice?: string }): Promise<VoiceClip>;
  };
  bubble: {
    say(req: { petId: string; text: string; duration: number; source: 'dsh' }): Promise<unknown>;
  };
}

export interface WhisperResult {
  ok: boolean;
  text?: string;
  image?: string;
  reason?: string;
  message?: string;
}

export interface VoiceRouteDeps {
  /** 立刻闭嘴（仲裁中心收口） */
  interrupt(reason: 'manual' | 'user-input' | 'stuck' | 'shutdown'): void;
  cfg(): Record<string, Record<string, unknown>>;
  /** 找宠物实例；没找到 = 404（/say-loud 的口径，与 requirePet 的 200+ok:false 不同） */
  findPet(cfg: Record<string, Record<string, unknown>>, petId: string): unknown;
  requirePet(
    params: URLSearchParams,
    cfg: () => Record<string, Record<string, unknown>>,
    opts?: { surface?: boolean },
  ): { ok: true; petId: string } | { ok: false; res: RouteResult };
  touchUser(): void;
  noteCommand(source: 'menu' | 'hotkey' | 'bridge', text: string): void;
  /** say-loud 专用日志（照旧单独一个文件） */
  sayLoudLog(line: string): void;
  services(petId: string): VoiceServices;
  /** 音频时长（ms），用来定气泡要挂多久 */
  audioMs(audio: Uint8Array): number;
  /** 气泡比声音多挂一会儿 */
  voiceTailMs(): number;
  /** 过仲裁念一段（同一时刻只有一张嘴） */
  playClip(req: {
    audio: Uint8Array;
    mime: string;
    text: string;
    priority: 'urgent';
    petId: string;
    source?: 'chat' | 'companion' | 'dsh' | 'look' | 'mutter';
    bubbleText?: string;
    bubbleSource?: 'chat' | 'companion';
    tailImage?: { image: string; delayMs: number };
    onStart: () => void;
  }): Promise<{ interrupted?: boolean }>;
  /**
   * 这一句真念出去了，记进当天回声（哥哥 11-27 报的 5.4：接入 DSH 期间她说的话一个字都不进本地记忆）。
   * 只在「没被打断」时调：被打断 = 没真说出口，记了反而污染上下文。
   */
  rememberSaid?(petId: string, text: string): void;
  /** 说话代编号：每次被打断就 +1，用来判断「这句还该不该冒表情」 */
  epoch(): number;
  pickMeme(petId: string): string | undefined;
  memeTailDelayMs(): number;
  /** 只念短句：原样交回宿主的 clipForVoice（去掉代码块、句末断句、超长补 …） */
  clip(raw: string, maxChars: number): string;
  /** 服务层错误码（ServiceError 在宿主侧判，模块不认那个类） */
  serviceErrorCode(error: unknown): string;
  /** 立刻生成一句碎碎念（./whisper 的 publishWhisper） */
  whisper(petId: string): Promise<WhisperResult>;
}

const failJson = (status: number, obj: unknown): RouteResult => ({ kind: 'json', status, obj });

/** /say-loud 的先后票：并发进来的按「请求到达」入队，后发先合成完也不许插队（2.14①） */
const loudOrder = createLoudOrder();

/** 处理 `/stop-loud` / `/say-loud` / `/whisper`。不属于它们 → undefined。 */
export async function handleVoiceRoutes(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: VoiceRouteDeps,
): Promise<RouteResult | undefined> {
  // /stop-loud：立刻闭嘴（哥哥 11-01 要「新输入打断语音」——听.py 开始录音、新的看一眼都会调它）
  if (rest === 'stop-loud') {
    if (method !== 'POST') return failJson(405, { error: 'method not allowed' });
    deps.interrupt('user-input');
    return failJson(200, { ok: true });
  }

  // /say-loud：念一句（念完就回；气泡由这里自己写，避免两套节奏打架）
  if (rest === 'say-loud') {
    if (method !== 'POST') return failJson(405, { error: 'method not allowed' });
    let parsedSay: Record<string, unknown>;
    try {
      parsedSay = JSON.parse(body ?? '') as Record<string, unknown>;
    } catch {
      return failJson(400, { error: 'invalid JSON body' });
    }
    const text = typeof parsedSay.text === 'string' ? parsedSay.text.trim() : '';
    if (!text) return failJson(400, { ok: false, error: 'text 必填' });
    // 只念「短句子」：超过 150 字就在句末标点处截断（哥哥 11-01：「原版输出不要直接发给语音」）
    // 150 是给「两句、每句 ≤60」的口播摘要留的余量，120 会正好把第二句尾巴切掉。
    const clipped = deps.clip(text, 150);
    const petId = String(url.searchParams.get('pet') ?? 'main');
    const found = deps.findPet(deps.cfg(), petId);
    if (!found) return failJson(404, { error: `unknown pet: ${petId}` });
    deps.touchUser();
    // 【11-18】第 4 级：桥/听.py 让他「说一句」，屏幕想先让路
    deps.noteCommand('bridge', clipped.slice(0, 20));
    // 【汐儿 · 11-16 晚 m24524】这里**不再**按「在听/在想」让路。
    // 让路本意是挡「外面的声音」，可 听.py 的回话走的正是 /say-loud：
    // 它 emit reply 与这条请求几乎同刻，ear.js 的 idle 消息常晚一拍 →
    // 她的回话被自己刚设的状态挡掉，表现就是「说了但没声音」。
    // 真正插嘴的第三方走 /broadcast，那条继续在「正在录音」时让路。
    deps.sayLoudLog(`收到 ${text.length} 字 → 念 ${clipped.length} 字：${clipped.slice(0, 40)}`);
    // servicesProvider 里已经做了 fillCloudBackend（云端留空 → 沿用 AI 设置那一份）
    const services = deps.services(petId);
    // 合成期间（系统语音/SoVITS 要一两秒）如果哥哥已经按了听键/看了图，这句就别再冒出来了。
    const t0 = Date.now();
    // 【2.14①】进门先领票：后发的那句哪怕合成更快，也要等先发那句开念之后才入队。
    // 合成与等票并行——先发那句合成慢，不会拖住后发那句的合成，只拖住它的「入队」。
    const ticket = loudOrder.reserve();
    let ticketReleased = false;
    const releaseTicket = (): void => {
      if (ticketReleased) return;
      ticketReleased = true;
      ticket.release();
    };
    try {
      const result = await services.voice.speak({
        text: clipped,
        voice: typeof parsedSay.voice === 'string' ? parsedSay.voice : undefined,
      });
      deps.sayLoudLog(`timing synth=${Date.now() - t0}ms chars=${clipped.length}`);
      // 收尾表情先挑好，交给仲裁中心跟着这条 clip 一起收；路由不再直写气泡。
      const meme = deps.pickMeme(petId);
      const memeName = meme === undefined ? '' : (meme.split(/[\\/]/).pop()?.replace(/\.[a-z0-9]+$/i, '') ?? '');
      deps.sayLoudLog(`meme=${meme ?? 'NONE'}`);
      // 合成完了才排队：轮到我（前一张已开念或已放弃）才进仲裁中心。
      await ticket.turn;
      if (ticket.timedOut()) deps.sayLoudLog('排队超时：前一句还没开念，先入队');
      // 【汐儿 · 11-15】走仲裁：urgent = 先掐掉正在念的那句，再念这条（同一时刻只有一张嘴）。
      // 气泡也归中心：音频真的开始才写，打断时由中心一起收掉。
      const outcome = await deps.playClip({
        audio: result.audio,
        mime: result.mime,
        text: clipped,
        priority: 'urgent',
        petId,
        source: 'dsh',
        bubbleText: clipped,
        bubbleSource: 'chat',
        ...(memeName === '' ? {} : { tailImage: { image: memeName, delayMs: deps.memeTailDelayMs() } }),
        onStart: () => {
          deps.sayLoudLog(`timing first=${Date.now() - t0}ms`);
          // 真的开念了才放行下一张票：开念之前一直占着「先发」的位置。
          releaseTicket();
        },
      });
      deps.sayLoudLog(`timing done=${Date.now() - t0}ms interrupted=${outcome.interrupted === true}`);
      if (outcome.interrupted === true) return failJson(200, { ok: true, skipped: true });
      // 【汐儿 · 11-27】念出去了就记一笔：桥（接入 DSH 时她的话）以前只出声不留痕，
      // 结果本地回声里缺掉一整天的话，她下一轮就「忘了自己刚说过什么」。
      deps.rememberSaid?.(petId, clipped);
      return failJson(200, { ok: true, text: clipped });
    } catch (error) {
      const code = deps.serviceErrorCode(error);
      const message = error instanceof Error ? error.message : String(error);
      const status = code === 'bad-request' ? 400 : code === 'not-configured' ? 400 : 500;
      return failJson(status, { ok: false, reason: code, error: message });
    } finally {
      // 合成失败 / 被抢占 / 抛异常：都要交票，否则后面的 /say-loud 全卡住。
      releaseTicket();
    }
  }

  // /whisper：立刻让桌宠新说一句
  // 文本**照旧**写进 S 的 pets.<id>.say（碎碎念/命令气泡/对话回复同一个叶子），同时随响应带回——
  // 两条出口给的是同一份文本；其它消费端（网页/桌面/第三方监听）仍从 /state 读。
  // 手动语义不受 whisperEnabled 门控：那个字段只关自动周期（与改造前一致）。
  if (rest === 'whisper') {
    if (method !== 'POST') return failJson(405, { error: 'method not allowed' });
    try {
      // pet **必填**且必须真实存在：收紧前这里是 `?? ''`——空串会让人设/配图按 main 条目取、
      // 生成结果写进没人消费的 `pets[""].say`，还回 ok:true（钱花了、话丢了、调用方以为成功）。
      const who = deps.requirePet(url.searchParams, deps.cfg, { surface: true });
      if (!who.ok) return who.res;
      const r = await deps.whisper(who.petId);
      if (r.ok) {
        return failJson(200, { ok: true, text: r.text, ...(r.image ? { image: r.image } : {}) });
      }
      // 真实 reason 原样透出（独立模式是 `provider-missing`，见 ./whisper 的联合体）——
      // 不再把一切失败糊成 generate-error，调用方据此能分清"没配模型"与"生成炸了"。
      const obj: Record<string, unknown> = { ok: false, reason: r.reason };
      if (r.message) obj.message = r.message;
      return failJson(200, obj);
    } catch (e) {
      return failJson(200, {
        ok: false,
        reason: 'generate-error',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return undefined;
}