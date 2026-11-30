/**
 * 投喂与占用：`/broadcast`、`/bubble/clear`、`/lock`、`/lock/release`。
 *
 * 干什么：把「第三方喂一句话 / 收起气泡 / 取锁续期 / 放锁」从 src/host/index.ts 搬出来。
 * 什么时候用：handlePetRoute 里 rest 命中这四条时调 `handleSayRoutes`；返回 `undefined` = 不管。
 * 什么时候别用：别在渲染端引它；也不要在里面加生成逻辑——/broadcast **不生成**，只写外部给的文本。
 * 常见坑：
 *   1. `/broadcast` 要先过「在听 / 嘴忙」门禁（ear-busy 直接丢），再进 core.say；顺序反了会插嘴。
 *   2. `/lock/release` **不校验 surface**（宠物中途被隐藏也得撤得掉锁），取锁那一支才校验。
 *   3. `/bubble/clear` 只收说话气泡：余额、工作状态、anim/position/throw 三个叶子一概不动。
 *
 * 判定与写叶子仍在各自模块（./broadcast 的 decideBubbleClear、core.say、./lock 的 acquire/release），
 * 这里只做「请求 → 参数 → 状态码」。
 */
import type { LockStore } from '../lock';
import type { RouteResult } from './types';

/** requirePet 的成功形态（失败形态直接就是一条路由应答） */
export interface SayPetOk {
  ok: true;
  petId: string;
  entry: string;
  conf: Record<string, unknown>;
  pet: Record<string, unknown>;
}

export interface SayRouteDeps {
  cfg(): Record<string, Record<string, unknown>>;
  surfaceBlocked(
    cfg: Record<string, Record<string, unknown>>,
    petId: string,
    params: URLSearchParams,
  ): RouteResult | null;
  requirePet(
    params: URLSearchParams,
    cfg: () => Record<string, Record<string, unknown>>,
    opts?: { surface?: boolean },
  ): SayPetOk | { ok: false; res: RouteResult };
  /** 气泡收起的判定（./broadcast 的 decideBubbleClear） */
  decideBubbleClear(args: {
    cfg: Record<string, Record<string, unknown>>;
    requested: string;
  }): { ok: true; petId: string } | { ok: false; reason: string; message: string };
  /** 收气泡唯一入口（写 say 叶子的三个函数之一） */
  clearSayBubble(petId: string, source: 'chat' | 'companion'): void;
  /** 业务核心：投喂（唯一实现，含门禁与写叶子） */
  say(input: Record<string, unknown>, params: URLSearchParams): unknown;
  /** 耳朵当前相位（'listen' 时不许外面插嘴） */
  earPhase(): string;
  /** 嘴是否正忙（合成 / 播放中） */
  speakBusy(): boolean;
  /** 占用锁的门禁（无锁放行；带了失效 lock 回 lock-lost） */
  lockBlocked(petId: string, params: URLSearchParams): RouteResult | null;
  /** 占用锁：取锁 / 续期二合一，与释放 */
  lock: Pick<LockStore, 'acquire' | 'release'>;
}

const failJson = (status: number, obj: unknown): RouteResult => ({ kind: 'json', status, obj });

/**
 * 处理投喂 / 气泡 / 锁四条路由。不属于它们 → 返回 undefined（调用方继续往下走）。
 */
export function handleSayRoutes(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: SayRouteDeps,
): RouteResult | undefined {
  // ---- 占用锁：/lock（取锁或续期）/ /lock/release（释放）----
  //
  // issue #122 第 4 项「独立动作/气泡占用」。一把锁、**全有全无**：拿锁 → 回 lockId；占用期间
  // 除持锁者外全静音（5 个动作端点要带 `?lock=`，内部自动来源各自让路）；释放 → 一切复原。
  //
  // 与 /playback 的分工：那个是"这一次点播播完没有"的**回执**，这个是"这段时间归谁控制"的**租约**。
  // 锁自己占一个叶子（`pets.<id>.lock`）：渲染端必须能读到它才能冻结自己——宿主停不掉一段
  // 正在播的视频，"完全静止"最终是渲染端执行的。
  //
  // 取锁 / 续期**二合一**（`lockId` 给了 = 续期）：续期是持锁者每隔几秒就要做一次的**心跳**，
  // 而这一次调用同时就是"我的锁还在吗"的探测器——丢了会回 lock-lost + cause，所以不需要
  // 单独的"查锁"端点。真值表与墓碑语义见 ../lock 的 acquire。
  //
  // 失败一律 HTTP 200 + ok:false（与其他动作端点口径一致）；只有 405 / 400 不是 200。
  if (rest === 'lock' || rest === 'lock/release') {
    const isRelease = rest === 'lock/release';
    if (method !== 'POST') return failJson(405, { error: 'method not allowed' });
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? 'null');
    } catch {
      return failJson(400, { error: 'invalid JSON body' });
    }
    const o = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    try {
      // pet **必填**且必须真实存在（与 /anim、/broadcast 同一口径，见 requirePet）
      // surface 只对**取锁**这一支校验：`/lock/release` 必须永远能成功（否则宠物中途被隐藏就撤不掉锁）
      const who = deps.requirePet(url.searchParams, deps.cfg, { surface: !isRelease });
      if (!who.ok) return who.res;
      const petId = who.petId;
      if (isRelease) {
        const d = deps.lock.release({ petId, lockId: o.lockId, force: o.force });
        if (!d.ok) {
          const obj: Record<string, unknown> = { ok: false, reason: d.reason, message: d.message };
          if (d.reason === 'lock-lost') obj.cause = d.cause;
          return failJson(200, obj);
        }
        // 幂等：当前没有锁同样回 ok（"让锁消失"这个意图在空状态下已经成立）
        return failJson(200, { ok: true });
      }
      const d = deps.lock.acquire({ petId, lockId: o.lockId, ttl: o.ttl });
      if (!d.ok) {
        const obj: Record<string, unknown> = { ok: false, reason: d.reason, message: d.message };
        if (d.reason === 'locked') obj.expiresAt = d.expiresAt; // 让对方知道何时能重试
        if (d.reason === 'lock-lost') obj.cause = d.cause;
        return failJson(200, obj);
      }
      return failJson(200, { ok: true, lockId: d.lockId, petId: d.petId, expiresAt: d.expiresAt });
    } catch (e) {
      // 配置读取失败等（安装损坏）→ 显式失败，不静默（与其他动作端点同一口径）
      return failJson(200, {
        ok: false,
        reason: 'generate-error',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // ---- 第三方投喂：/broadcast ----
  // 把一段**外部给定的**文本写进桌宠气泡；与 /whisper 的区别是这里**不生成**。
  // 写入 S 的 pets.<id>.say —— 与碎碎念/对话回复**同一个叶子**，两端 1s 内自动显示，前端零改动。
  // 动作端点，只回 {ok}；文本本身从 /state 读。
  // 校验（不通过一律 HTTP 200 + ok:false，与 /chat 的失败口径一致）：
  //   text 必填、trim 后非空（**不设长度限制，也不限频**：内容与频率由调用方自己负责）；
  //   pet **必填**（空串 → pet-required），且须真实存在（否则 unknown-pet）；
  //   image / url **配图的两种形态，二选一**（两个都给 = bad-request）：
  //     image 只认**该条目表情包池内的名称**（池内命中即用其规范名）；
  //     url 是第三方自带的完整地址，不查池（issue #122 第 1 条：素材由第三方自己托管），
  //     scheme 由宿主卡在 http/https。**宿主不做代理**：跨域由浏览器强制，插件绕不过去。
  //   duration 可选，气泡显示时长（ms）；缺省 10s，`0` = 字面意思「不显示」，负数/非有限数拒绝；
  //   anim 可选，是否联动 events.whisper 动画；只有严格 false 才关闭（宽松口径）。
  if (rest === 'broadcast') {
    if (method !== 'POST') return failJson(405, { error: 'method not allowed' });
    let parsed: unknown;
    try {
      parsed = JSON.parse(body ?? 'null');
    } catch {
      return failJson(400, { error: 'invalid JSON body' });
    }
    const o = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    // 【11-18】在听 / 嘴忙都不许从外面插进来（文档 9.10：嘴忙就丢）
    if (deps.earPhase() === 'listen' || deps.speakBusy()) {
      return failJson(200, { ok: false, reason: 'ear-busy', skipped: true });
    }
    // 判定 + 门禁 + 写叶子全在 core（唯一实现）；这里只负责把请求翻成 SayInput、回状态码。
    return failJson(
      200,
      deps.say(
        {
          petId: String(url.searchParams.get('pet') ?? ''),
          text: o.text,
          image: o.image,
          url: o.url,
          duration: o.duration,
          anim: o.anim,
          surface: String(url.searchParams.get('surface') ?? ''),
        },
        url.searchParams,
      ),
    );
  }

  // ---- 清空气泡：/bubble/clear ----
  // 与 /broadcast 的关系：投喂写气泡，这个收气泡；两者共用同一个叶子（pets.<id>.say）。
  // 清空靠叶子里的 `{ clear: true }` 标记——**空文本表达不了这个动作**：消费端的 readSay
  // 会把空文本判成非法、整拍跳过，所以必须有一个独立的形态（见 src/shared/state.ts 的 SayCue）。
  // 只收说话气泡：余额气泡、工作状态气泡、以及 anim/position/throw 三个叶子**都不动**
  // （气泡与动作是两把锁，分别释放——issue #122 第 5 条）。
  // 幂等：当前没有气泡也回 { ok: true }（"让气泡消失"这个意图在空状态下已经成立）。
  // 无请求体；动作端点，只回 {ok}。
  if (rest === 'bubble/clear') {
    if (method !== 'POST') return failJson(405, { error: 'method not allowed' });
    try {
      const cfg = deps.cfg();
      const d = deps.decideBubbleClear({ cfg, requested: String(url.searchParams.get('pet') ?? '') });
      if (!d.ok) return failJson(200, { ok: false, reason: d.reason, message: d.message });
      const noSurface = deps.surfaceBlocked(cfg, d.petId, url.searchParams);
      if (noSurface) return noSurface;
      const blocked = deps.lockBlocked(d.petId, url.searchParams);
      if (blocked) return blocked;
      // 收气泡也走唯一入口（契约测试要求写 say 叶子只许三个函数）
      deps.clearSayBubble(d.petId, 'chat');
      return failJson(200, { ok: true });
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
