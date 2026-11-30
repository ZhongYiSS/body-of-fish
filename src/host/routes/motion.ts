/**
 * 动作与实况路由：`/anim`、`/position`、`/throw`、`/pose`、`/pose/report`。
 *
 * 干什么：把「解析请求 → 校验与夹取 → 写宠物叶子」这三段从 src/host/index.ts 搬出来，宿主只留接线。
 * 什么时候用：handlePetRoute 里 rest 命中这五条时调 `handleMotionRoutes`；返回 `undefined` 表示不管这条。
 * 什么时候别用：别在渲染端 / 客户端引它——这是宿主侧路由实现。
 * 常见坑：
 *   1. **顺序不能改**：协议层错误（非法 JSON）→ body 校验 → pet 解析 → surface 门禁 → 锁门禁 →
 *      副作用。routes.test.ts 里「配置不可达」那组断言就是靠这个顺序钉住的。
 *   2. **动作端点只表示「受理了」**：与用户拖拽撞车时渲染端静默丢弃这一拍，宿主仍回 ok:true。
 *   3. `/pose` 是**读**端点，不要 `?surface=`；它只对 display 含 desktop 的宠物有意义。
 *
 * 纯逻辑（decideAnim / decidePosition / decideThrow / positionLeafData / normalizePoseInput）都在
 * ../anim、../motion-cue、../pose 里，本模块只做「拿配置、过门禁、写叶子」。
 */
import { decideAnim } from '../anim';
import { decidePosition, decideThrow, positionLeafData } from '../motion-cue';
import { normalizePoseInput, type PoseInput, type PoseSnapshot } from '../pose';
import { displayCovers } from '../surface';
import type { PetLeafName } from '../state';
import type { RouteResult } from './types';

/** requirePet 的成功形态（失败形态直接就是一条路由应答） */
export interface MotionPetOk {
  ok: true;
  petId: string;
  entry: string;
  conf: Record<string, unknown>;
  pet: Record<string, unknown>;
}

export interface MotionRouteDeps {
  /** readAllConfig(configPaths) 的合并成品 */
  cfg(): Record<string, Record<string, unknown>>;
  /** 显示端门禁：不匹配回应答，放行回 null */
  surfaceBlocked(
    cfg: Record<string, Record<string, unknown>>,
    petId: string,
    params: URLSearchParams,
  ): RouteResult | null;
  /** 占用门禁：持锁者自己放行，别人回应答 */
  lockBlocked(petId: string, params: URLSearchParams): RouteResult | null;
  /** 路由层的 pet 参数解析（必填且必须存在） */
  requirePet(
    params: URLSearchParams,
    cfg: () => Record<string, Record<string, unknown>>,
  ): MotionPetOk | { ok: false; res: RouteResult };
  /** 写宠物叶子（S 广播） */
  writePet(petId: string, leaf: PetLeafName, data: unknown): void;
  /** 建播放回执记录 */
  createPlayback(petId: string, name: string): { playbackId: string };
  /** 桌面端实况快照 */
  poseGet(petId: string): PoseSnapshot | undefined;
  poseSet(petId: string, pose: PoseInput): void;
}

const failJson = (status: number, obj: unknown): RouteResult => ({ kind: 'json', status, obj });

const invalidJson = (): RouteResult => failJson(400, { error: 'invalid JSON body' });

/** 解析 body：非法 JSON 回 undefined（调用方据此回 400）；空 body 当 null，与既有口径一致 */
const parseBody = (body: string | undefined): { ok: true; value: unknown } | { ok: false } => {
  try {
    return { ok: true, value: JSON.parse(body ?? 'null') };
  } catch {
    return { ok: false };
  }
};

const asObject = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' ? (v as Record<string, unknown>) : {};

/**
 * 处理动作 / 实况五条路由。不属于它们 → 返回 undefined（调用方继续往下走）。
 */
export function handleMotionRoutes(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: MotionRouteDeps,
): RouteResult | undefined {
  // ---- 动画点播：/anim ----
  if (rest === 'anim') {
    if (method !== 'POST') return failJson(405, { error: 'method not allowed' });
    const parsed = parseBody(body);
    if (!parsed.ok) return invalidJson();
    const o = asObject(parsed.value);
    try {
      const cfg = deps.cfg();
      const d = decideAnim({
        cfg,
        requested: String(url.searchParams.get('pet') ?? ''),
        name: o.name,
        url: o.url,
        facing: o.facing,
      });
      if (!d.ok) return failJson(200, { ok: false, reason: d.reason, message: d.message });
      // 显示端对齐：不满足 → pet-not-displayed（+ 实际 display），早于锁门禁
      const noSurface = deps.surfaceBlocked(cfg, d.petId, url.searchParams);
      if (noSurface) return noSurface;
      // 占用门禁：持锁者自己的点播照放行（那是它的演出），别人一律拒
      const blocked = deps.lockBlocked(d.petId, url.searchParams);
      if (blocked) return blocked;
      // 播放回执：受理时建记录（accepted），并把编号随叶子一起下发——渲染端据此上报。
      // 记录里的标识：name 形态是动画名，url 形态就是那个地址（纯记录，不参与任何判定）。
      // 叶子形状：name 与 url **恰好一个**（判定层保证），消费端按字段名决定走不走菜单语义
      // ——url 是裸地址，没有"文字类要镜像修正 / 移动类走真实位移"这些属性。
      // `facing` 只在调用方**显式给了**时才进叶子：没给 = 不动朝向，叶子里连字段都没有
      //（消费端据此区分"没要求"和"要求 left"，不会把缺省当成 left）。
      const record = deps.createPlayback(d.petId, d.url ?? d.name ?? '');
      deps.writePet(d.petId, 'anim', {
        ...(d.url !== undefined ? { url: d.url } : { name: d.name }),
        playbackId: record.playbackId,
        ...(d.facing === undefined ? {} : { facing: d.facing }),
      });
      return failJson(200, { ok: true, playbackId: record.playbackId });
    } catch (e) {
      // 配置读取失败等（安装损坏）→ 显式失败，不静默
      return failJson(200, {
        ok: false,
        reason: 'generate-error',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // ---- 位置与抛掷：/position 与 /throw（POST）——两条**运动指令** ----
  //
  // 与 /anim 同族：受理后写进 S 的宠物叶子（pets.<id>.position / pets.<id>.throw），由渲染端消费。
  // 位置**不引入任何新运动学**：`mode` 三选一（instant 一帧到位 / spring 拖拽那套过阻尼弹簧 /
  // line 按 duration 毫秒直线走到），三条路都是渲染端已经有的；抛掷复用已有的 startThrow
  // （角度/力度换算成初速度），下游的重力/反弹/摩擦/落地 Q 弹/宠物间碰撞一概照旧。
  // 所以这里只做校验与夹取（纯逻辑在 ../motion-cue，可离线单测）。
  //
  // 位置：x/y 是宠物**中心**的归一化坐标（0~1），越界**夹取**并把实际生效值回给调用方。
  // 抛掷：angle 单位度（0 = 正右，逆时针为正）；power 是力度倍率（1.0 = 1200 px/s 软钳速前）。
  //
  // 与用户拖拽撞车时**静默丢弃**：渲染端发现手指正按在宠物身上就丢掉这一拍，但仍然回 ok:true
  // （动作端点只表示"受理了"，不表示"生效了"，与 /anim 同一契约）。宿主判不了拖拽状态——
  // 那只有渲染端知道（见两端的 active 标志），所以这里不做拒绝。
  if (rest === 'position' || rest === 'throw') {
    const isPosition = rest === 'position';
    if (method !== 'POST') return failJson(405, { error: 'method not allowed' });
    const parsed = parseBody(body);
    if (!parsed.ok) return invalidJson();
    const o = asObject(parsed.value);
    try {
      const cfg = deps.cfg();
      const requested = String(url.searchParams.get('pet') ?? '');
      if (isPosition) {
        const d = decidePosition({
          cfg,
          requested,
          x: o.x,
          y: o.y,
          mode: o.mode,
          duration: o.duration,
        });
        if (!d.ok) return failJson(200, { ok: false, reason: d.reason, message: d.message });
        const noSurface = deps.surfaceBlocked(cfg, d.petId, url.searchParams);
        if (noSurface) return noSurface;
        const blocked = deps.lockBlocked(d.petId, url.searchParams);
        if (blocked) return blocked;
        // 叶子按模式收敛成最小形状：非 line 模式不带 duration（见 positionLeafData）
        deps.writePet(d.petId, 'position', positionLeafData(d));
        // 回**夹取后**的实际生效值：调用方不必自己算边界，也不会误以为越界值被照单全收
        return failJson(200, { ok: true, x: d.x, y: d.y });
      }
      const d = decideThrow({ cfg, requested, angle: o.angle, power: o.power });
      if (!d.ok) return failJson(200, { ok: false, reason: d.reason, message: d.message });
      const noSurface = deps.surfaceBlocked(cfg, d.petId, url.searchParams);
      if (noSurface) return noSurface;
      const blocked = deps.lockBlocked(d.petId, url.searchParams);
      if (blocked) return blocked;
      deps.writePet(d.petId, 'throw', { angle: d.angle, power: d.power });
      return failJson(200, { ok: true });
    } catch (e) {
      // 配置读取失败等（安装损坏）→ 显式失败，不静默（与 /anim 同一口径）
      return failJson(200, {
        ok: false,
        reason: 'generate-error',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  // ---- 实况：/pose（GET 第三方读桌面端快照）/ /pose/report（POST 桌面渲染端上报，内部通道）----
  //
  // 为什么只有桌面端走这条路：桌面宠物**一窗一只**，位置全局唯一一份 → 宿主快照语义干净；
  // 而网页端的位置**天生每个页面一份**（开两个标签页时两边本来就不同），塞进宿主快照必然是
  // 错的（后写者覆盖先写者）。所以网页端走**页面内**的 Cordis 只读服务 `petApi7340`
  // （src/client/pose.ts）——两边**字段名与坐标口径完全一致**（中心点归一化 0~1，与 /position
  // 同源），只是"取"的方式不同。
  //
  // 上报是**变化时推 + 节流**（拖拽 / 走位 / 抛掷 / position 指令 / turn 转身），不是轮询。
  //
  // 本端点**不要求 surface**：它是**读**端点（GET /chat、GET /playback 同样不带），而且它
  // 的定义域本身只有一个面。宠物配置上就不在桌面显示时用 pet-not-displayed 明说。
  if (rest === 'pose' || rest === 'pose/report') {
    const isReport = rest === 'pose/report';
    if (isReport && method !== 'POST') return failJson(405, { error: 'method not allowed' });
    if (!isReport && method !== 'GET') return failJson(405, { error: 'method not allowed' });
    // 协议层错误（非法 JSON）先报：与 /anim 同一顺序
    let parsedPose: unknown;
    if (isReport) {
      const parsed = parseBody(body);
      if (!parsed.ok) return invalidJson();
      parsedPose = parsed.value;
    }
    try {
      const who = deps.requirePet(url.searchParams, deps.cfg);
      if (!who.ok) return who.res;
      if (isReport) {
        const p = normalizePoseInput(parsedPose);
        if (!p.ok) return failJson(200, { ok: false, reason: p.reason, message: p.message });
        deps.poseSet(who.petId, p.pose);
        return failJson(200, { ok: true });
      }
      // 桌面端实况只对"显示在桌面"的宠物有意义：配置上就不在桌面 → 明确不可用（附实际 display）
      const display = String(who.pet.display ?? '');
      if (!displayCovers('desktop', display)) {
        return failJson(200, {
          ok: false,
          reason: 'pet-not-displayed',
          message: who.petId + ' 的显示模式是 ' + display + '；桌面端实况只对 display 含 desktop 的宠物有',
          display,
        });
      }
      const snap = deps.poseGet(who.petId);
      if (snap === undefined) {
        return failJson(200, {
          ok: false,
          reason: 'pose-unavailable',
          message: '还没收到过这只宠物的桌面端实况（桌面端没起来，或刚重启还没来得及上报）',
        });
      }
      return failJson(200, { ok: true, petId: who.petId, ...snap });
    } catch (e) {
      // 配置读取失败等（安装损坏）→ 显式失败，不静默（与其他端点同一口径）
      return failJson(200, {
        ok: false,
        reason: 'generate-error',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }

  return undefined;
}
