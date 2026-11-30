import type { PetServices } from '../core/pet-services';
import type { RouteResult } from './types';

export interface LookRouteDeps {
  /** 配置里到底有没有这只宠物（没有就 404） */
  hasPet(petId: string): boolean;
  /** 按当前配置现造的对外服务（eyes.look 与 /services/eyes 同一份实现） */
  services(petId: string): PetServices;
  /** 记一笔「看一眼」（4 级，手动） */
  noteCommand(source: 'hotkey', text: string): void;
  /** 识图要几秒，先冒状态；失败要说清哪里坏了（别静默） */
  statusBubble(text: string, ms: number): Promise<unknown>;
  /** 本地图片存在吗 */
  exists(file: string): boolean;
  /** 「请把这张图看清」那段要求（宿主里那份 LOOK_DETAIL_PROMPT） */
  detailPrompt: string;
  errorCode(error: unknown): string;
}

/**
 * /look：借眼睛看一张**本地图片路径**（DSH 把会话里的图按附件仓库路径喂过来），
 * 与 services/eyes 同一份实现，只是入参从「字节/路径」统一成本地路径 + 文件名提示。
 */
export async function handleLookRoute(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: LookRouteDeps,
): Promise<RouteResult | undefined> {
  if (rest !== 'look') return undefined;
  if (method !== 'POST') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
  let parsedLook: Record<string, unknown>;
  try {
    parsedLook = JSON.parse(body ?? '') as Record<string, unknown>;
  } catch {
    return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
  }
  const petId = String(url.searchParams.get('pet') ?? 'main');
  if (!deps.hasPet(petId)) return { kind: 'json', status: 404, obj: { error: `unknown pet: ${petId}` } };
  // servicesProvider 里已经做了 fillCloudBackend（云端留空 → 沿用 AI 设置那一份）
  const services = deps.services(petId);
  // 【11-18】手动看一眼 = 4 级：先把正在跑的屏幕想掐掉，免得一会儿两句一起冒
  deps.noteCommand('hotkey', '看一眼');
  const file = typeof parsedLook.file === 'string' ? parsedLook.file.trim() : '';
  if (!file) return { kind: 'json', status: 400, obj: { ok: false, error: 'file 必填（本地图片的绝对路径）' } };
  if (!deps.exists(file)) return { kind: 'json', status: 404, obj: { ok: false, error: `图片不存在：${file}` } };
  try {
    // 哥哥 11-01：识图要几秒，先冒状态；失败要说是哪里坏了（别静默）。
    // 【汐儿 · 11-15】看一眼不打断语音，这里不再 centerInterrupt。
    await deps.statusBubble('本鱼正在偷看这张图…', 30_000);
    const result = await services.eyes.look({
      image: file,
      prompt:
        typeof parsedLook.prompt === 'string'
          ? parsedLook.prompt
          : typeof parsedLook.name === 'string' && parsedLook.name
            ? `这是一张图片（${parsedLook.name}）。${deps.detailPrompt}`
            : deps.detailPrompt,
    });
    return { kind: 'json', status: 200, obj: { ok: true, text: result.text, backend: result.backend } };
  } catch (error) {
    const code = deps.errorCode(error);
    const message = error instanceof Error ? error.message : String(error);
    await deps.statusBubble(`识图失败：${message}（请检查识图接口）`, 18_000);
    const status = code === 'bad-request' ? 400 : code === 'not-configured' ? 400 : 500;
    return { kind: 'json', status, obj: { ok: false, reason: code, error: message } };
  }
}
