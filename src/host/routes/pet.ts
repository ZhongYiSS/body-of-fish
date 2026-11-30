import type { RouteResult } from './types';

export interface PetLayer {
  path: string;
  dir: string;
  /** 该层的原始配置（透传给 saveLayer，保住非白名单字段） */
  existing: Record<string, unknown> | undefined;
}

export type PetLayerLookup = { ok: true; layer: PetLayer; hit: { entry: string; conf: Record<string, unknown> } } | { ok: false; reason: string; message: string };

export interface PetRouteDeps {
  /** 热键「说一句」那条直路：先算一次用户动作，再走 speakOnce */
  touchUser(): void;
  speakOnce(): Promise<{ ok: boolean }>;
  /** 独立版托盘的退出句柄；插件模式没有 */
  trayQuit(): (() => void) | undefined;
  /** 合并后的配置（读失败会抛） */
  readMerged(): Record<string, Record<string, unknown>>;
  /** 定位"这只宠物在哪个文件的哪一层"；找不到 / 条目文件丢了都从这儿失败 */
  findLayer(merged: Record<string, Record<string, unknown>>, petId: string): PetLayerLookup;
  /** 白名单重建 + existing 透传；非法返回 null */
  saveLayer(input: { pets: Record<string, unknown>[] }, existing: Record<string, unknown> | undefined): Record<string, unknown> | null;
  /** 落盘（mkdir + writeFile） */
  writeLayer(layer: PetLayer, clean: Record<string, unknown>): Promise<void>;
  /** 配置变更信号：只有这个信号能让"不是发起方"的浏览器发现别处改过配置 */
  configChanged(): void;
  /** 改成 none = 用户主动隐藏，撤销本轮占用（preempted） */
  releaseLock(petId: string): void;
  /** 不 await：发起者很可能就是即将被换掉的桌面 Helper */
  syncDesktop(): void;
}

const methodNotAllowed: RouteResult = { kind: 'json', status: 405, obj: { error: 'method not allowed' } };

/** 只有 405（方法错）与 400（JSON 坏了）是协议层错误码，业务失败一律 200 + ok:false */
const fail = (reason: string, message: string): RouteResult => ({
  kind: 'json',
  status: 200,
  obj: { ok: false, reason, message },
});

/**
 * 宠物本体的三条：/say（热键「说一句」的直路）、/quit（托盘退出，独立版专用）、
 * /pet-display（单只宠物的显示位置，桌面端右键「关闭桌面显示」走这条）。
 */
export async function handlePetRoutes(
  rest: string,
  method: string,
  body: string | undefined,
  displayValues: ReadonlySet<string>,
  deps: PetRouteDeps,
): Promise<RouteResult | undefined> {
  // 热键「说一句」的直路：菜单项按哥哥要求删掉了，但 Alt+S/Alt+C 还留着——
  // 走菜单点不到项会回 delivered:false，所以给热键一条直路。
  if (rest === 'say') {
    if (method !== 'POST') return methodNotAllowed;
    deps.touchUser();
    const said = await deps.speakOnce();
    return { kind: 'json', status: said.ok ? 200 : 500, obj: said };
  }

  // 托盘「退出」：真正把**整个桌宠**收掉（不是只关桌面小窗——那正是以前"点了退出鱼还在"的来源）。
  // 插件模式如实回 unsupported：那边退出由 DSH 决定，不归我们管。
  if (rest === 'quit') {
    if (method !== 'POST') return methodNotAllowed;
    const quit = deps.trayQuit();
    if (!quit) {
      return { kind: 'json', status: 200, obj: { ok: false, reason: 'unsupported', message: '只有独立版支持从这里退出' } };
    }
    // 先回响应再退出：反过来的话连接会被掐断，壳那边只会看到"请求失败"
    setTimeout(() => quit(), 50).unref?.();
    return { kind: 'json', status: 200, obj: { ok: true, stopping: true } };
  }

  if (rest !== 'pet-display') return undefined;
  if (method !== 'POST') return methodNotAllowed;
  let payload: { id?: unknown; display?: unknown };
  try {
    payload = JSON.parse(body ?? '') as { id?: unknown; display?: unknown };
  } catch {
    return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
  }
  const petId = typeof payload.id === 'string' ? payload.id.trim() : '';
  const nextDisplay = String(payload.display ?? '');
  // id **必填**（与 9 条 `?pet=` 路由同一对词汇：没给 → pet-required；不存在 → unknown-pet）
  if (!petId) return fail('pet-required', 'pet 必填：要指定操作哪只桌宠');
  if (!displayValues.has(nextDisplay)) {
    return fail('bad-request', `display 必须是 web / desktop / both / none：${nextDisplay}`);
  }
  let merged: Record<string, Record<string, unknown>>;
  try {
    merged = deps.readMerged();
  } catch (e) {
    return fail('generate-error', e instanceof Error ? e.message : String(e));
  }
  const found = deps.findLayer(merged, petId);
  if (!found.ok) return fail(found.reason, found.message);
  const { layer, hit } = found;
  // 整段替换语义：重建的是整个 pets 数组，必须带上该层全部宠物，只把目标那只的 display 换掉
  // （漏掉别的 = 把它们从配置里删掉）。
  const layerPets = Array.isArray(hit.conf.pets) ? (hit.conf.pets as Record<string, unknown>[]) : [];
  const pets = layerPets.map((p) => (String(p.id) === petId ? { ...p, display: nextDisplay } : p));
  const clean = deps.saveLayer({ pets }, layer.existing);
  if (!clean) return fail('bad-request', '宠物配置非法');
  try {
    await deps.writeLayer(layer, clean);
  } catch (e) {
    return fail('generate-error', e instanceof Error ? e.message : String(e));
  }
  // 配置变更信号：**只在写盘成功之后**（失败时不该动版本号，否则浏览器白重拉一次 /config）。
  deps.configChanged();
  // 改成 none = 用户主动隐藏/关闭，属于**抢占**：撤销本轮占用（cause: preempted）。
  // 不这么做宠物会被锁到 TTL 到点，而用户明明已经把它藏了。只认 none：web/desktop/both 是换位置。
  if (nextDisplay === 'none') deps.releaseLock(petId);
  deps.syncDesktop();
  // 响应体 = 改动后的**成品聚合**（与 PUT / POST /config 同形）：调用方直接交给 petBridge.reload，
  // 不必再发一次 GET /config（不返回聚合时浏览器端要刷新才生效）。
  return { kind: 'json', status: 200, obj: deps.readMerged() };
}
