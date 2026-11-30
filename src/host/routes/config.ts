/**
 * 配置与模型那一面：`/config`、`/model`、`/connection`、`/reload`、`/config/meta`、`/models`。
 *
 * 干什么：把「读/存整份配置」「模型能不能用」「桌宠在不在独立运行」「重载配置」
 * 「配置文件都在哪」「有哪些服务商和模型」这六条从 src/host/index.ts 搬出来。
 * 什么时候用：handlePetRoute 里 rest 命中这六条时调 `handleConfigRoutes`；`undefined` = 不管。
 * 什么时候别用：别在渲染端引它；**别把「试一下」塞进 GET /config**——那条会被高频轮询，
 * 真发请求的探测只能走自己的路由（这是 /model 与 /config 分家的原因）。
 * 常见坑：
 *   1. GET /config 必须带 `no-cache`：消费端靠「版本变了 → 重拉 /config」，命中缓存就整套失效。
 *   2. PUT /config 的现有配置**必须走 JSONC 容忍解析**（deps.readUser 已经那样读）：
 *      用严格 JSON.parse 会把带注释的 config.jsonc 读崩，existing 变 undefined → 白名单重建 → 用户高级字段全丢。
 *   3. 存盘前先查「文件坏了没」：坏了回 409 + needConfirm，让设置页弹窗；带 `?force=1` 才强行重建。
 *   4. /reload 的发起者就是即将被重启的桌面 Helper，**不许 await 重启**，立刻回 200。
 */
import { join } from 'node:path';
import type { RouteResult } from './types';

const NO_CACHE = { 'cache-control': 'no-cache, no-store' };
const json = (status: number, obj: unknown, headers?: Record<string, string>): RouteResult => ({
  kind: 'json',
  status,
  obj,
  ...(headers ? { headers } : {}),
});

export interface ConfigRouteDeps {
  /** 读成品聚合配置（{ main:{...}, test1:{...} }，字段已填满） */
  cfg(): unknown;
  /** 读用户层原文（JSONC 容忍；读不出 → undefined） */
  readUser(): unknown;
  /** 白名单重建：返回 null = 入参不合法（不能存） */
  saveUser(parsed: unknown, existing: unknown): unknown | null;
  /** 用户层存在但连 JSONC 都解析不了（真损坏） */
  unparsable(): boolean;
  /** 用户配置文件绝对路径（409 里回给设置页） */
  userFile(): string;
  /** 用户数据根目录（写盘前要确保存在） */
  userRoot(): string;
  packageRoot(): string;
  /** 把 JSON 文本落到用户配置文件（宿主负责 mkdir + writeFile） */
  writeUser(text: string): Promise<void>;
  /** 内置默认配置整份同步到用户层（POST /config = 恢复默认） */
  syncDefault(): void;
  /** 重解析桌面宠物并重启 Helper（异步，不阻塞响应） */
  syncDesktop(): void;
  /** 热键先落盘再重开小窗（/reload 专用） */
  writeHotkeys(): void;
  /** 模型状态卡的响应体：找不到宠物 → { ok:false, res } */
  modelStatus(petId: string): { ok: true; obj: unknown } | { ok: false; res: RouteResult };
  /** 「桌宠在不在独立运行」的响应体（只读文件 + 探一次，绝不起/杀进程） */
  connection(): Promise<unknown>;
  /** 「配置文件都在哪」的响应体 */
  meta(): unknown;
  /** 「有哪些服务商和模型」的响应体 */
  models(): Promise<unknown>;
}

/** 处理配置与模型六条。不属于它们 → undefined。 */
export async function handleConfigRoutes(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: ConfigRouteDeps,
): Promise<RouteResult | undefined> {
  if (rest === 'config') {
    if (method === 'GET') {
      // 唯一配置入口：readAllConfig 返回绝对正确的完成品聚合，浏览器/桌面/设置页直接消费
      try {
        // 动态配置必须杀缓存（与 /state 同口径）：消费端会「发现配置版本变化 → 重拉 /config」
        return json(200, deps.cfg(), NO_CACHE);
      } catch (e) {
        return json(500, { error: e instanceof Error ? e.message : String(e) });
      }
    }
    if (method === 'PUT') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(body ?? '');
      } catch {
        return json(400, { error: 'invalid JSON body' });
      }
      // 透传保留：读当前磁盘上的用户文件原对象，把非白名单顶层字段（physics/whisperPrompt/chatMemoryRounds/...）
      // 带回给 saveUser——设置页保存不再抹掉用户手改的精调配置。
      const clean = deps.saveUser(parsed, deps.readUser());
      if (clean === null) {
        return json(400, {
          error:
            'invalid pet config: expected { pets:[{name?,id,size,balanceEnabled,display,position:{corner,marginX,marginY}}] }（display 为 web/desktop/both/none 之一；可选顶层 notificationsEnabled / whisperImageEnabled / chatImageEnabled 布尔；可选宠物布尔 whisperEnabled / workStatusEnabled / fixedEnabled）',
        });
      }
      // 损坏预检：用户层存在但连 JSONC 都解析不了（真损坏）→ **先不写盘**。
      // 保存是白名单重建，existing 读不出来就等于把文件里剩下的内容整份丢掉，而且静默——
      // 所以回 409 让设置页弹窗（取消 = 不动文件；确认 = 带 ?force=1 强行重建）。
      if (url.searchParams.get('force') !== '1' && deps.unparsable()) {
        return json(409, { error: 'user config is unparsable', needConfirm: true, userFile: deps.userFile() });
      }
      try {
        await deps.writeUser(JSON.stringify(clean, null, 2));
      } catch (e) {
        return json(500, { error: e instanceof Error ? e.message : String(e) });
      }
      deps.syncDesktop(); // display/size 等可能变化：重解析桌面宠物并重启 Helper（异步，不阻塞保存响应）
      // 响应体 = 保存后的**成品聚合**（与 GET /config 同一份，字段已填满）：
      // 设置页把它直接交给容器的 flattenConfigPets 拍平渲染——客户端的条目级字段
      // （动画池/权重/物理参数/工作状态文案）只有这一处填充，不再有第二份补吹实现。
      return json(200, deps.cfg());
    }
    if (method === 'POST') {
      // 同步：把内置默认配置（assets/config.jsonc 原文，含注释）整份写入用户配置——
      // 既是「恢复默认」（合并结果 = 内置默认），又给用户留下一份可直接编辑的完整配置。
      try {
        deps.syncDefault();
      } catch (e) {
        // 默认文件缺失 / 用户目录不可写：显式 500，绝不静默留下半个配置文件
        return json(500, { error: e instanceof Error ? e.message : String(e) });
      }
      deps.syncDesktop();
      return json(200, deps.cfg());
    }
    return json(405, { error: 'method not allowed' });
  }

  // 【本鱼改造 · 模型网关】设置页的三张卡：状态（读）与「测一下」（试）。
  // 为什么不塞进 /config：/config 是"整份配置"，这里是"能不能用 + 试一下"，
  // 后者要真发一次请求，绝不能混进一个会被高频轮询的 GET 里。
  if (rest === 'model') {
    if (method !== 'GET') return json(405, { error: 'method not allowed' });
    const petId = String(url.searchParams.get('pet') ?? 'main');
    const status = deps.modelStatus(petId);
    if (!status.ok) return status.res;
    return json(200, status.obj, NO_CACHE);
  }

  // ===================== 双模式连接：DSH 后开也能接上独立桌宠 =====================
  // 哥哥 m00722 第 3 条：桌宠独立跑着，再开 DSH，用「检测连接」把会话接上。
  // 这里只**读文件 + 探一次**，绝不因此起/杀进程（谁拥有壳谁跑 core，见接口设计 §4）。
  if (rest === 'connection') {
    if (method !== 'GET') return json(405, { error: 'method not allowed' });
    return json(200, await deps.connection(), NO_CACHE);
  }

  // 桌面端「重载配置」（右键菜单 → POST /reload）：重启桌面 Helper，全部桌面宠物窗口按最新配置重建。
  // 与保存走**同一条**重启路径（syncDesktop：串行队列 + 等旧进程真正退出再起新的）。
  // 注意：发起者就是**即将被重启的那个 helper**，本响应不保证送达，因此不 await 重启、立刻回 200。
  if (rest === 'reload') {
    if (method !== 'POST') return json(405, { error: 'method not allowed' });
    // 热键先落盘再重开小窗：设置页刚改的那几个键要赶在壳启动前写进 hotkeys.json
    deps.writeHotkeys();
    deps.syncDesktop();
    return json(200, { reloading: true });
  }

  // 配置文件路径 + 存储位置清单（设置页「高级配置」与「卸载与存储」展示用）
  if (rest === 'config/meta') {
    return json(200, deps.meta());
  }

  if (rest === 'models') {
    if (method !== 'GET') return json(405, { error: 'method not allowed' });
    try {
      return json(200, await deps.models());
    } catch (e) {
      return json(500, { error: e instanceof Error ? e.message : String(e) });
    }
  }

  return undefined;
}
