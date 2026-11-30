import { join } from 'node:path';
import type { PetServices } from '../core/pet-services';
import type { RouteResult } from './types';

/** 写气泡的形状：与 POST /broadcast 的入参同一套（跳过 undefined，让默认值生效）。 */
export interface ServiceBubbleInput {
  text: string;
  image?: string;
  duration?: number;
  sticky?: boolean;
  anim?: string;
}

export interface ServicesRouteDeps {
  /** 这只宠物的配置（读不到/没有就 undefined）；/services/asr 只问 ear.resident */
  petConf(petId: string): Record<string, unknown> | undefined;
  /** 配置里到底有没有这只宠物（没有就 404，别拿空配置瞎造一个） */
  hasPet(petId: string): boolean;
  /** 陪伴（看护）正开着吗——与「常驻耳朵」同开同关 */
  watchRunning(): boolean;
  /** 按当前配置现造的对外服务（每次请求造一份，设置页改完立刻生效） */
  services(petId: string): PetServices;
  /** 写主气泡（走 writeSayBubble，受「在听」闸；叶子还是同一片） */
  writeBubble(petId: string, input: ServiceBubbleInput): void;
  /** 念出来的音频落在哪（调用方传目录，模块拼文件名） */
  voiceDir(): string;
  mkdirp(dir: string): void;
  writeFile(file: string, data: Uint8Array): void;
  /** ServiceError.code 或 'failed' */
  errorCode(error: unknown): string;
}

/**
 * 对外服务五条：听.py / DSH / 别家程序借她冒话、出声、看图。
 * 与进程内的 core/create-pet-services 是同一份实现，只是入口不同——
 * 失败原因也是同一句中文，两边不各写一套。
 */
export async function handleServicesRoutes(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: ServicesRouteDeps,
): Promise<RouteResult | undefined> {
  const methodNotAllowed: RouteResult = { kind: 'json', status: 405, obj: { error: 'method not allowed' } };

  // 听.py 问：「这一句要不要走常驻的耳朵？」常驻 = 用户自己开的（ear.resident）或陪伴正开着。
  if (rest === 'services/asr') {
    if (method !== 'GET') return methodNotAllowed;
    const petId = String(url.searchParams.get('pet') ?? 'main');
    // 读不到配置（源码形态 / 安装损坏）就当「没开」，别把听.py 卡在 500 上：
    // 这条路由是内部小问询，退化成老路（每句重起）也不会出错。
    const conf = deps.petConf(petId) ?? {};
    const earConf = conf.ear as Record<string, unknown> | undefined;
    const manual = earConf?.resident === true;
    const watch = deps.watchRunning();
    // 听.py 每次问这一句时顺便把「怎么听」带回：模式、本地模型、联网地址/模型/key、麦克风。
    // 这是本机回环 + 宿主令牌下的内部问询；不写日志，也不回给页面（页面只拿 has 标记）。
    const asr = (conf.asr && typeof conf.asr === 'object' && !Array.isArray(conf.asr))
      ? conf.asr as Record<string, unknown>
      : {};
    return {
      kind: 'json',
      status: 200,
      obj: {
        ok: true, resident: manual || watch, manual, watch,
        inputDevice: typeof earConf?.inputDevice === 'string' ? earConf.inputDevice : '',
        asr,
      },
      headers: { 'cache-control': 'no-cache, no-store' },
    };
  }

  if (
    rest !== 'services/snapshot' &&
    rest !== 'services/bubble' &&
    rest !== 'services/voice' &&
    rest !== 'services/eyes'
  ) {
    return undefined;
  }

  const petId = String(url.searchParams.get('pet') ?? 'main');
  if (!deps.hasPet(petId)) return { kind: 'json', status: 404, obj: { error: `unknown pet: ${petId}` } };
  const services = deps.services(petId);

  if (rest === 'services/snapshot') {
    if (method !== 'GET') return methodNotAllowed;
    return {
      kind: 'json',
      status: 200,
      obj: { ok: true, state: services.snapshot() },
      headers: { 'cache-control': 'no-cache, no-store' },
    };
  }
  if (method !== 'POST') return methodNotAllowed;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body ?? '') as Record<string, unknown>;
  } catch {
    return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
  }
  const failed = (error: unknown): RouteResult => {
    const code = deps.errorCode(error);
    const message = error instanceof Error ? error.message : String(error);
    const status = code === 'bad-request' ? 400 : code === 'busy' ? 409 : code === 'not-configured' ? 400 : 500;
    return { kind: 'json', status, obj: { ok: false, reason: code, error: message } };
  };

  if (rest === 'services/bubble') {
    try {
      deps.writeBubble(petId, {
        text: typeof parsed.text === 'string' ? parsed.text : '',
        ...(typeof parsed.image === 'string' ? { image: parsed.image } : {}),
        ...(parsed.duration === undefined ? {} : { duration: Number(parsed.duration) }),
        ...(parsed.sticky === true ? { sticky: true } : {}),
        ...(typeof parsed.anim === 'string' ? { anim: parsed.anim } : {}),
      });
      return { kind: 'json', status: 200, obj: { ok: true, id: `say-${Date.now()}` } };
    } catch (error) {
      return failed(error);
    }
  }

  if (rest === 'services/voice') {
    try {
      const result = await services.voice.speak({
        text: typeof parsed.text === 'string' ? parsed.text : '',
        voice: typeof parsed.voice === 'string' ? parsed.voice : undefined,
      });
      // 路由只回文件路径（音频不过管道，与素材同一约定）；落在用户目录下的 voice 缓存里
      const dir = deps.voiceDir();
      deps.mkdirp(dir);
      // 扩展名跟真实格式走：GPT-SoVITS 回 wav，写 .mp3 会让播放器按错格式解
      const ext = result.mime === 'audio/wav' ? '.wav' : '.mp3';
      const file = join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
      deps.writeFile(file, result.audio);
      return { kind: 'file', file, contentType: result.mime };
    } catch (error) {
      return failed(error);
    }
  }

  // services/eyes
  try {
    const result = await services.eyes.look({
      image: typeof parsed.image === 'string' ? parsed.image : new Uint8Array(),
      prompt: typeof parsed.prompt === 'string' ? parsed.prompt : undefined,
    });
    return { kind: 'json', status: 200, obj: { ok: true, text: result.text, backend: result.backend } };
  } catch (error) {
    return failed(error);
  }
}
