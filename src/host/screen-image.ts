/**
 * 屏幕截图 → 模型：两个小工具，管「真发图」这一路。
 *
 * 1. `screenImageBlock`：把落盘的截图交给宿主附件服务，换成 dsh-llm 认的 image 块
 *    （`{ type: "image", attachment: ref }`）。附件是内容寻址的，同一张图重复保存不会长两份。
 * 2. `modelSeesImages`：问模型元数据「声明不声明图片输入」。
 *    DSH 自己的图片准入就是看 `inputModalities` 里有没有 `"image"`（见 app.asar 里
 *    「model does not declare image input」那条校验），这里跟它同一口径。
 *
 * 为什么单独一个文件：index.ts 已经太长了，而这两件事都不依赖宿主的其它状态，
 * 纯读文件 + 纯调服务，测试里塞假 ctx 就能验。
 */
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';

/** dsh-llm 的 image 块（只保证形状，具体 ref 由宿主附件服务给） */
export interface ScreenImageBlock {
  type: 'image';
  attachment: unknown;
}

/** 存图结果：失败带一句能直接念给哥哥听的话 */
export type ScreenImageResult =
  | { ok: true; block: ScreenImageBlock }
  | { ok: false; message: string };

/**
 * 独立模式（自己填 key）用的图片块：**带字节**的 base64。
 * 那边没有宿主附件服务，给不出 attachmentId；代价是请求体大（一张 1080p 截图约 1~2 MB base64）。
 */
export interface ScreenImageDataBlock {
  type: 'image';
  mediaType: string;
  data: string;
}

/** 单张图的上限（base64 前的字节数）：太大就只发描述，别把请求撑爆 */
export const SCREEN_IMAGE_MAX_BYTES = 4 * 1024 * 1024;

/**
 * 把一张截图读成 base64 图片块（独立模式的 AI 通路用）。
 * @param file 截图绝对路径
 * @param read 读文件（测试里换掉）
 */
export function screenImageDataBlock(
  file: string,
  read: (path: string) => Uint8Array = readFileSync,
): { ok: true; block: ScreenImageDataBlock } | { ok: false; message: string } {
  const mediaType = imageMediaTypeOf(file);
  if (mediaType === '') return { ok: false, message: '这张图的格式模型不认（只认 png/jpg/webp/gif）' };
  let data: Uint8Array;
  try {
    data = read(file);
  } catch (e) {
    return { ok: false, message: '截图读不出来：' + (e instanceof Error ? e.message : String(e)) };
  }
  if (data.byteLength === 0) return { ok: false, message: '截图是空文件' };
  if (data.byteLength > SCREEN_IMAGE_MAX_BYTES) {
    return { ok: false, message: `截图太大（${Math.round(data.byteLength / 1024 / 1024)} MB），只发描述` };
  }
  return { ok: true, block: { type: 'image', mediaType, data: Buffer.from(data).toString('base64') } };
}

/** 扩展名 → 图片 MIME（dsh 只认这四种） */
export function imageMediaTypeOf(file: string): string {
  switch (extname(file).toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.gif':
      return 'image/gif';
    default:
      return '';
  }
}

/** 宿主附件服务（独立模式没有，返回 undefined） */
function attachmentStore(ctx: unknown): {
  saveImage?(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<unknown>;
} | undefined {
  const get = (ctx as { get?: (name: string, required?: boolean) => unknown } | undefined)?.get;
  if (typeof get !== 'function') return undefined;
  const store = get.call(ctx, 'attachments', false);
  if (store === null || typeof store !== 'object') return undefined;
  return store as { saveImage?(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<unknown> };
}

/**
 * 把一张截图换成 image 块。
 * @param ctx 宿主上下文（要有 `get("attachments")`；没有 = 独立模式，直接说不行）
 * @param file 截图绝对路径
 * @param read 读文件（测试里换掉）
 */
export async function screenImageBlock(
  ctx: unknown,
  file: string,
  read: (path: string) => Uint8Array = readFileSync,
): Promise<ScreenImageResult> {
  const mediaType = imageMediaTypeOf(file);
  if (mediaType === '') return { ok: false, message: '这张图的格式模型不认（只认 png/jpg/webp/gif）' };
  const store = attachmentStore(ctx);
  if (store === undefined || typeof store.saveImage !== 'function') {
    return { ok: false, message: '这个模式没有附件服务，发不了图' };
  }
  let data: Uint8Array;
  try {
    data = read(file);
  } catch (e) {
    return { ok: false, message: '截图读不出来：' + (e instanceof Error ? e.message : String(e)) };
  }
  if (data.byteLength === 0) return { ok: false, message: '截图是空文件' };
  try {
    const ref = await store.saveImage({ data, mediaType, name: file.split(/[\\/]/u).pop() ?? 'screen.png' });
    if (ref === null || ref === undefined) return { ok: false, message: '附件服务没给出引用' };
    return { ok: true, block: { type: 'image', attachment: ref } };
  } catch (e) {
    return { ok: false, message: '存图失败：' + (e instanceof Error ? e.message : String(e)) };
  }
}

/**
 * 这个模型声明不声明「能看图」。
 * @returns true = 声明能看；false = 明确不支持；null = 问不出来（没有元数据 / 没这个接口）
 */
export async function modelSeesImages(ctx: unknown, provider: string, model: string): Promise<boolean | null> {
  const llm = (ctx as { llm?: { resolveModelInfo?: (p?: string, m?: string) => Promise<unknown> } } | undefined)?.llm;
  if (llm === undefined || typeof llm.resolveModelInfo !== 'function') return null;
  const resolve = llm.resolveModelInfo;
  // 【11-26 漏洞 4】这条探测每拍都要问一次（陪伴 30 秒一拍、一眼看每眼一次），
  // 问的是模型元数据，一个进程里同一个 provider/model 的答案几乎不会变。
  // 所以按 provider/model 记 10 分钟；并发的几拍共用同一次查询（in-flight 去重）。
  // 只缓存 true/false：「问不出来」（null）可能是接口临时抽风，不落缓存，下次再问。
  const key = `${provider}\u0000${model}`;
  const hit = modelSeesCache.get(key);
  if (hit !== undefined && Date.now() - hit.at < MODEL_SEES_TTL_MS) return hit.value;
  const pending = modelSeesInFlight.get(key);
  if (pending !== undefined) return pending;
  const ask = (async (): Promise<boolean | null> => {
    try {
      const info = (await resolve(provider, model)) as
        | { inputModalities?: unknown }
        | undefined
        | null;
      if (info === null || info === undefined || typeof info !== 'object') return null;
      const modalities = (info as { inputModalities?: unknown }).inputModalities;
      if (!Array.isArray(modalities)) return null;
      const value = modalities.includes('image');
      modelSeesCache.set(key, { at: Date.now(), value });
      return value;
    } catch {
      return null;
    } finally {
      modelSeesInFlight.delete(key);
    }
  })();
  modelSeesInFlight.set(key, ask);
  return ask;
}

/** 缓存存活时间：模型元数据在运行期基本不变，10 分钟足够省掉那些重复查询 */
const MODEL_SEES_TTL_MS = 10 * 60 * 1000;
const modelSeesCache = new Map<string, { at: number; value: boolean }>();
const modelSeesInFlight = new Map<string, Promise<boolean | null>>();

/** 测试用：清掉缓存（换模型、或想在测试里重放同一场景时） */
export function resetModelSeesImagesCache(): void {
  modelSeesCache.clear();
  modelSeesInFlight.clear();
}
