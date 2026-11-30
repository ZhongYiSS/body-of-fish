import { deflateSync } from 'node:zlib';
import { z } from 'zod';
import type { StandaloneLogger } from './context';
import { createAiConfig } from './ai-config';
import type { StandaloneAiPublicSettings } from './ai-config';
import { isAuthenticationFailure, isRateLimitFailure, sdkTextStream } from './ai-transport';
import { MAX_IMAGE_DATA_CHARS, MAX_IMAGE_PARTS } from './ai-transport';
import type { AiContentPart, AiFetch, AiImagePart, AiRequest, AiTransportEvent } from './ai-transport';

const PROVIDER = 'standalone';
const MAX_INPUT_CHARS = 32_768;
const MAX_OUTPUT_CHARS = 16_384;
const MAX_EVENTS = 4096;
const REQUESTS_PER_MINUTE = 6;
const RATE_WINDOW_MS = 60_000;
const textBlock = z.object({ type: z.literal('text'), text: z.string().max(MAX_INPUT_CHARS) });
/** 图片块（dsh 那边的 attachment 块没有字节，独立模式拿不到，只认自带 base64 的这种） */
const imageBlock = z.object({
  type: z.literal('image'),
  mediaType: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']),
  data: z.string().min(1).max(MAX_IMAGE_DATA_CHARS),
});
const messageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.union([z.string().max(MAX_INPUT_CHARS), z.array(z.unknown()).max(128)]),
});
const inputSchema = z.object({
  provider: z.literal(PROVIDER),
  model: z.string().max(200),
  system: z.string().max(MAX_INPUT_CHARS).optional(),
  messages: z.array(messageSchema).min(1).max(64),
  signal: z.custom<AbortSignal>((value) => value instanceof AbortSignal).optional(),
});

/** 「能不能看图」的探测结果：supportsImages 为 null = 这次没测出来（网络/鉴权等），不是「不支持」 */
export interface VisionProbeResult {
  ok: boolean;
  supportsImages: boolean | null;
  message: string;
}

/**
 * 探针图：64×64 纯色 PNG，现算。
 * 【11-26 教训】原先写死的「1×1 PNG」base64 其实是坏的——OCG 直接回
 * 「You have uploaded an unsupported image」→ 探针把能看图的模型误判成「不收图」，
 * 还把设置页的勾选锁死了。现算 + 用真 deflate，图必合法；尺寸也比 1×1 稳
 * （有的接口嫌 1×1 太小，也判不合法）。
 */
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const byte of buf) c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
export function makeVisionProbePng(size = 64): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // 位深
  ihdr[9] = 2; // 真彩色
  const stride = size * 3 + 1;
  const raw = Buffer.alloc(stride * size);
  for (let y = 0; y < size; y += 1) {
    const row = y * stride;
    raw[row] = 0; // 过滤方式：None
    for (let x = 0; x < size; x += 1) {
      const at = row + 1 + x * 3;
      raw[at] = 0x2f;
      raw[at + 1] = 0x6f;
      raw[at + 2] = 0xd6;
    }
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
const VISION_PROBE_PNG = makeVisionProbePng().toString('base64');
const VISION_PROBE_TIMEOUT_MS = 20_000;
/** 探测结果缓存：键 = 协议|地址|模型|密钥前 8 位（换配置就重探，不把结果带错模型） */
const visionProbes = new Map<string, VisionProbeResult>();

export interface StandaloneAiService {
  currentSelection(): { provider: string; model: string };
  listProviders(): Array<{ id: string; name: string }>;
  listModels(provider: string): Promise<Array<{ id: string; name: string }>>;
  resolveModelInfo(
    provider?: string,
    model?: string,
    signal?: AbortSignal,
  ): Promise<undefined | { id: string; name: string }>;
  stream(options: unknown): AsyncIterable<{ type: 'text'; text: string }>;
  getSettings(): StandaloneAiPublicSettings;
  saveSettings(input: unknown): Promise<StandaloneAiPublicSettings>;
  testConnection(input: {
    protocol?: string;
    baseUrl?: string;
    model?: string;
    apiKey?: string;
  }): Promise<{ ok: boolean; message: string; reply?: string }>;
  /**
   * 「检测一次」：真发一张小图，看这个模型收不收图片。
   * 独立模式拿不到模型的 inputModalities（resolveModelInfo 只有 id/name），只能试。
   * 同一套配置只探一次，结果缓存在进程里；换地址/模型/密钥会重新探。
   */
  probeVision(input?: {
    protocol?: string;
    baseUrl?: string;
    model?: string;
    apiKey?: string;
  }): Promise<VisionProbeResult>;
  isReady(): boolean;
  canWhisper(): boolean;
  /**
   * 当前对话模型的连接三件套（地址 / 模型 / 密钥），**只给宿主内部用**，不外泄给页面。
   * 看图与声音选「云端」时复用它：一个人在 AI 设置里填一次地址和密钥，
   * 不该为识图、TTS 再填两遍同样的东西（也就不会出现两处密钥不一致的怪事）。
   */
  connection(): { baseUrl: string; model: string; apiKey: string; extraHeaders: Record<string, string> };
  dispose(): void;
}
/** Optional third argument is an isolated transport/clock seam; production uses official SDKs. */
export interface StandaloneAiDependencies {
  fetch?: AiFetch;
  now?: () => number;
}

function parseRequest(options: unknown, model: string): { request: AiRequest; signal?: AbortSignal } {
  const parsed = inputSchema.safeParse(options);
  if (!parsed.success || parsed.data.model !== model)
    throw new Error('Invalid standalone AI model selection or input.');
  const { data } = parsed;
  const messages = data.messages
    .map((message): { role: 'user' | 'assistant'; content: string | AiContentPart[] } => {
      if (typeof message.content === 'string') return { role: message.role, content: message.content };
      const texts: string[] = [];
      const images: AiImagePart[] = [];
      for (const block of message.content) {
        // Unknown blocks and DSH source metadata never cross the API boundary.
        if (typeof block !== 'object' || block === null || !('type' in block)) continue;
        if (block.type === 'image') {
          // 形状不对（没有字节的 attachment 块、不认识的 mediaType）一律**丢掉**：
          // 历史里可能混着宿主那套块，不能让一条旧消息把整次请求顶掉。
          const image = imageBlock.safeParse(block);
          if (!image.success) continue;
          if (images.length >= MAX_IMAGE_PARTS) throw new Error('Standalone AI input is empty or exceeds limits.');
          images.push({ type: 'image', mediaType: image.data.mediaType, data: image.data.data });
          continue;
        }
        if (block.type !== 'text') continue;
        const result = textBlock.safeParse(block);
        if (!result.success) throw new Error('Invalid standalone AI text input.');
        texts.push(result.data.text);
      }
      const text = texts.join('');
      // 没有图就还原成纯字符串：老路径的请求形状逐字不变
      if (images.length === 0) return { role: message.role, content: text };
      return { role: message.role, content: [{ type: 'text', text }, ...images] };
    })
    .filter((message) =>
      typeof message.content === 'string'
        ? message.content.trim().length > 0
        : message.content.some((part) => part.type === 'image' || part.text.trim().length > 0),
    );
  const system = data.system ?? '';
  // 图不算字符数（一张 4 MB 的图 base64 就几百万字符，按字符算会误判为超长）
  const size =
    system.length +
    messages.reduce(
      (sum, message) =>
        sum +
        (typeof message.content === 'string'
          ? message.content.length
          : message.content.reduce((n, part) => (part.type === 'text' ? n + part.text.length : n), 0)),
      0,
    );
  if (
    size > MAX_INPUT_CHARS ||
    messages.length === 0 ||
    messages[0].role !== 'user' ||
    messages[messages.length - 1]?.role !== 'user'
  ) {
    throw new Error('Standalone AI input is empty or exceeds limits.');
  }
  return { request: { system, messages }, signal: data.signal };
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error('Standalone AI request cancelled.'));
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error('Standalone AI request cancelled.'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

export function createStandaloneAi(
  home: string,
  logger: StandaloneLogger,
  dependencies: StandaloneAiDependencies = {},
): StandaloneAiService {
  let store: ReturnType<typeof createAiConfig>;
  try {
    store = createAiConfig(home);
  } catch (error) {
    logger.error('Cannot securely load standalone AI settings.');
    // 把真实原因单独记一行（不含路径之外的敏感信息），否则用户只看到一句笼统的话、无从下手
    const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
    if (cause) logger.error(`原因：${cause}`);
    // Corrupt/insecure persistence must never enable ambient or old credentials.
    throw new Error('Cannot securely load standalone AI settings.', { cause: error });
  }
  const fetcher = dependencies.fetch ?? globalThis.fetch.bind(globalThis);
  const now = dependencies.now ?? Date.now;
  let disposed = false;
  let paused = false;
  let saving = false;
  let requests: ReadonlyArray<number> = [];
  let active: AbortController | undefined;
  const ready = () =>
    !disposed &&
    !paused &&
    !saving &&
    store.current().enabled &&
    !!store.current().model &&
    !!store.current().baseUrl &&
    !!store.current().apiKey;
  const selection = () => ({ provider: PROVIDER, model: ready() ? store.current().model : '' });

  async function* stream(options: unknown): AsyncIterable<{ type: 'text'; text: string }> {
    if (!ready()) throw new Error('Standalone AI is not ready. Configure and enable the model first.');
    const settings = store.current();
    const { request, signal: callerSignal } = parseRequest(options, settings.model);
    if (callerSignal?.aborted) throw new Error('Standalone AI request cancelled.');
    if (active) throw new Error('Standalone AI is busy. Please wait.');
    const recent = requests.filter((time) => now() - time < RATE_WINDOW_MS);
    if (recent.length >= REQUESTS_PER_MINUTE) throw new Error('Standalone AI rate limit reached. Please wait.');
    requests = [...recent, now()];
    const controller = new AbortController();
    active = controller;
    const abort = () => controller.abort();
    callerSignal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(abort, settings.timeoutMs);
    const iterator = sdkTextStream(settings, request, controller.signal, fetcher)[Symbol.asyncIterator]();
    let emitted = 0;
    let events = 0;
    try {
      while (true) {
        const part: IteratorResult<AiTransportEvent> = await abortable(iterator.next(), controller.signal);
        if (controller.signal.aborted || !ready()) throw new Error('Standalone AI request cancelled.');
        if (part.done) break;
        if (++events > MAX_EVENTS) throw new Error('Standalone AI response exceeds limits.');
        if (part.value.refusal) throw new Error('Standalone AI could not answer this request.');
        const text = part.value.text;
        if (!text) continue;
        emitted += text.length;
        if (emitted > MAX_OUTPUT_CHARS) throw new Error('Standalone AI response exceeds limits.');
        yield { type: 'text', text };
      }
      if (emitted === 0) throw new Error('Standalone AI returned no text.');
    } catch (error) {
      if (isAuthenticationFailure(error)) {
        paused = true;
        logger.warn('Standalone AI authentication failed; save settings again to resume.');
        throw new Error('Standalone AI authentication failed. Check credentials and save settings again.', {
          cause: error,
        });
      }
      if (controller.signal.aborted) {
        throw new Error('Standalone AI request cancelled or timed out.', { cause: error });
      }
      if (isRateLimitFailure(error)) {
        throw new Error('Standalone AI provider rate limit reached. Please wait.', { cause: error });
      }
      // Only our fixed messages are safe; never propagate SDK errors, URLs, headers, or bodies.
      if (
        error instanceof Error &&
        [
          'Standalone AI could not answer this request.',
          'Standalone AI returned no text.',
          'Standalone AI response exceeds limits.',
        ].includes(error.message)
      )
        throw error;
      logger.warn('Standalone AI request failed.');
      throw new Error('Standalone AI request failed. Check the endpoint and model settings.', { cause: error });
    } finally {
      clearTimeout(timer);
      callerSignal?.removeEventListener('abort', abort);
      controller.abort();
      if (active === controller) active = undefined;
      // return() may await a pending transport read. Observe it, but never block cancellation.
      void iterator.return?.().catch(() => logger.debug('Standalone AI transport closed.'));
    }
  }

  return {
    currentSelection: selection,
    listProviders: () => (ready() ? [{ id: PROVIDER, name: 'Standalone AI' }] : []),
    listModels: async (provider) =>
      ready() && provider === PROVIDER ? [{ id: settingsModel(), name: settingsModel() }] : [],
    resolveModelInfo: async (provider = PROVIDER, model = settingsModel(), signal) =>
      ready() && !signal?.aborted && provider === PROVIDER && model === settingsModel()
        ? { id: model, name: model }
        : undefined,
    stream,
    getSettings: () => store.publicSettings(),
    async saveSettings(input) {
      if (disposed) throw new Error('Standalone AI is disposed.');
      if (saving) throw new Error('Standalone AI settings are being saved.');
      saving = true;
      active?.abort();
      try {
        const result = await store.save(input);
        if (!disposed) paused = false;
        return result;
      } catch (error) {
        paused = true;
        throw error;
      } finally {
        saving = false;
      }
    },
    isReady: ready,
    connection() {
      const current = store.current();
      // 自定义头也交出来：识图/嗓子走的是宿主侧的网关，它自己拼请求头，
      // 不给这份的话接 opencode Go 时那两个接口会 400 MissingSessionID（哥哥 11-09 报）。
      return {
        baseUrl: current.baseUrl,
        model: current.model,
        apiKey: current.apiKey,
        extraHeaders: current.extraHeaders ?? {},
      };
    },
    async testConnection(input: { protocol?: string; baseUrl?: string; model?: string; apiKey?: string }) {
      if (disposed) return { ok: false, message: '服务已关闭' };
      const current = store.current();
      const protocol = input.protocol === 'anthropic' ? 'anthropic' : (input.protocol ?? current.protocol);
      const baseUrl = (input.baseUrl !== undefined ? input.baseUrl : current.baseUrl).trim();
      const model = (input.model !== undefined ? input.model : current.model).trim();
      const apiKey = (input.apiKey !== undefined && input.apiKey !== '' ? input.apiKey : current.apiKey).trim();

      if (!baseUrl) {
        return { ok: false, message: '请先填写接口地址（Base URL）' };
      }
      if (!model) {
        return { ok: false, message: '请先填写模型名称' };
      }
      if (!apiKey) {
        return { ok: false, message: '请先填写 API 密钥' };
      }

      const testSettings = {
        protocol: protocol as 'openai-compatible' | 'anthropic',
        baseUrl,
        model,
        apiKey,
        enabled: true,
        automaticWhispers: false,
        whisperIntervalSec: 300,
        maxTokens: 32,
        timeoutMs: 15_000,
        // 设置页看不到 extraHeaders（像 apiKey 一样藏着），测试连接得沿用配置里那份，
        // 否则网关要求自定义头的接口永远测不过（哥哥 11-09 接 opencode Go 踩到）
        extraHeaders: current.extraHeaders,
      };

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15_000);
      try {
        const testStream = sdkTextStream(
          testSettings,
          { system: '', messages: [{ role: 'user', content: 'hi' }] },
          controller.signal,
          fetcher,
        );
        let reply = '';
        for await (const chunk of testStream) {
          if (chunk.refusal) {
            return { ok: false, message: '模型拒绝回答该测试请求' };
          }
          if (chunk.text) {
            reply += chunk.text;
            if (reply.length >= 40) break;
          }
        }
        if (!reply.trim()) {
          return { ok: true, message: '连接成功！接口已成功响应。', reply: '(模型返回了空白内容)' };
        }
        return { ok: true, message: '连接成功！模型响应正常。', reply: reply.trim() };
      } catch (error) {
        if (controller.signal.aborted) {
          return { ok: false, message: '连接超时（15 秒未响应）：请检查网络连通性或服务器状态' };
        }
        if (isAuthenticationFailure(error)) {
          return { ok: false, message: '身份验证失败 (HTTP 401/403)：请检查 API 密钥是否正确' };
        }
        if (isRateLimitFailure(error)) {
          return { ok: false, message: '请求受限或配额超限 (HTTP 429)：请检查 API 账户余额或调用频率' };
        }
        const rawMsg = error instanceof Error ? error.message : String(error);
        if (rawMsg.includes('404')) {
          return { ok: false, message: '接口路径或模型不存在 (HTTP 404)：请检查接口地址（通常以 /v1 结尾）与模型名称' };
        }
        if (rawMsg.includes('ECONNREFUSED') || rawMsg.includes('fetch failed')) {
          return { ok: false, message: '无法连接到目标服务器：请检查地址与端口是否正确、服务器是否正在运行' };
        }
        return { ok: false, message: `连接失败：${rawMsg}` };
      } finally {
        clearTimeout(timer);
      }
    },
    // 【11-25 任务 5】真发图之前先问一句「这个模型收图吗」——手动点，结果只缓存不落盘。
    // 判断依据只有真发一次：独立模式的模型元数据里没有 inputModalities。
    async probeVision(input: {
      protocol?: string;
      baseUrl?: string;
      model?: string;
      apiKey?: string;
    } = {}): Promise<VisionProbeResult> {
      if (disposed) return { ok: false, supportsImages: null, message: '服务已关闭' };
      const current = store.current();
      const protocol = input.protocol === 'anthropic' ? 'anthropic' : (input.protocol ?? current.protocol);
      const baseUrl = (input.baseUrl !== undefined ? input.baseUrl : current.baseUrl).trim();
      const model = (input.model !== undefined ? input.model : current.model).trim();
      const apiKey = (input.apiKey !== undefined && input.apiKey !== '' ? input.apiKey : current.apiKey).trim();
      if (!baseUrl) return { ok: false, supportsImages: null, message: '请先填写接口地址（Base URL）' };
      if (!model) return { ok: false, supportsImages: null, message: '请先填写模型名称' };
      if (!apiKey) return { ok: false, supportsImages: null, message: '请先填写 API 密钥' };
      const cacheKey = [protocol, baseUrl, model, apiKey.slice(0, 8)].join('|');
      const cached = visionProbes.get(cacheKey);
      if (cached !== undefined) return cached;

      const probeSettings = {
        protocol: protocol as 'openai-compatible' | 'anthropic',
        baseUrl,
        model,
        apiKey,
        enabled: true,
        automaticWhispers: false,
        whisperIntervalSec: 300,
        maxTokens: 32,
        timeoutMs: VISION_PROBE_TIMEOUT_MS,
        extraHeaders: current.extraHeaders,
      };
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), VISION_PROBE_TIMEOUT_MS);
      let result: VisionProbeResult;
      try {
        const probeStream = sdkTextStream(
          probeSettings,
          {
            system: '',
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: '这张图你能看到吗？只回答「看到了」或「看不到」。' },
                  { type: 'image', mediaType: 'image/png', data: VISION_PROBE_PNG },
                ],
              },
            ],
          },
          controller.signal,
          fetcher,
        );
        let reply = '';
        for await (const chunk of probeStream) {
          if (chunk.refusal) break;
          if (chunk.text) {
            reply += chunk.text;
            if (reply.length >= 40) break;
          }
        }
        result = {
          ok: true,
          supportsImages: true,
          message: reply.trim()
            ? `这个模型收图（它回了：${reply.trim()}）`
            : '接口收下了这张图（模型没回话，但没报错）',
        };
      } catch (error) {
        if (controller.signal.aborted) {
          result = { ok: false, supportsImages: null, message: '检测超时（20 秒没响应），这次不算数' };
        } else if (isAuthenticationFailure(error)) {
          result = { ok: false, supportsImages: null, message: '身份验证失败 (401/403)：先检查密钥，跟能不能看图无关' };
        } else if (isRateLimitFailure(error)) {
          result = { ok: false, supportsImages: null, message: '请求受限或配额超限 (429)：等会儿再试' };
        } else {
          const raw = error instanceof Error ? error.message : String(error);
          const status = (error as { status?: number } | null)?.status;
          // 【11-26】先排掉「图本身不合法」：接口说我们的图坏了，不等于模型不收图。
          // 探针图当年写死过一张坏 PNG，OCG 回 "unsupported image ... image is valid and has
          // one of the following formats"，被误判成「不收图」还把设置页勾选锁死了。
          // 这种结论不算数、不缓存，让他再点一次。
          if (/unsupported image[\s\S]{0,200}(valid|format)/iu.test(raw)) {
            return {
              ok: false,
              supportsImages: null,
              message: '接口说这张探针图不合法（跟模型收不收图无关）——再点一次试试',
            };
          }
          // 400/422 或者报错里提到 image/vision/模态：基本就是「不收图」
          const rejected =
            status === 400 ||
            status === 422 ||
            /image|vision|modal|image_url|图片|不支持/u.test(raw);
          result = rejected
            ? { ok: true, supportsImages: false, message: '这个模型不收图片：接口把带图的那次请求拒了' }
            : { ok: false, supportsImages: null, message: `没测出结果：${raw}` };
        }
      } finally {
        clearTimeout(timer);
      }
      visionProbes.set(cacheKey, result);
      return result;
    },
    // 用户的「开启自动碎碎念」总开关，**不含**云端是否就绪：
    // 碎碎念现在只抽本地池，配不配 key 都与它无关；云端就绪与否由 whisper-policy 单独
    // 用 isReady() 判断，只在池子为空、真要回模型时才需要。
    canWhisper: () => store.current().automaticWhispers,
    dispose() {
      disposed = true;
      active?.abort();
    },
  };
  function settingsModel(): string {
    return store.current().model;
  }
}
