/**
 * 看一眼（【看】这一类的入口）。
 *
 * 干什么：截一张屏 → 拿到「眼下」的窗口信息 → 决定这一眼怎么变成话：
 *   · 合并模式（look.visionWithChat）：不跑识图，截图直接交给对话模型，描述为空、图随话走；
 *   · 老路：先识图出描述，再让对话模型接话（或按接入 DSH 交给会话）。
 * 然后先试着「按住」这张图等他接话，按不住就照老路走（投 DSH 或本地自己说）。
 *
 * 什么时候用：右键菜单「看一眼」、/look-now 验收端点、定时一眼看那一拍（宿主自己接线）。
 * 什么时候别用：陪伴（startWatch）是另一套节奏，别拿这个顶；它有指纹变化检测和取景。
 *
 * 常见坑：
 *   · 这里只做「顺序与分支」，所有本事（截屏、识图、说话、投桥）都由 deps 传进来——
 *     别在这里 import 宿主的东西，否则又搬回 index.ts 了。
 *   · 失败一律走 fail()（先冒 18 秒气泡再返回），别直接 throw：灯（watch）由 finally 收。
 *   · 合并模式没有描述，按住时必须 described:false + attachImage:true，否则会被当成空图拒收。
 */

export interface LookLive {
  /** 当前窗口名（只用来拼识图提示和日志；具体形状由宿主决定） */
  title: string;
}

export interface LookHoldOptions {
  /** 他接话时这张图要不要一起交给模型（合并模式恒 true） */
  attachImage?: boolean;
  /** 这一眼有没有文字描述（合并模式 false） */
  described?: boolean;
}

export interface LookDeps<L extends LookLive = LookLive> {
  /** 记一行进度（宿主接 noteLog('mind.log','look', …)） */
  note(step: string, elapsedMs: number): void;
  /** 按下那一刻的现场：撤「在听/在想」、亮「在看」灯 */
  onBegin(): void;
  /** 收灯（无论成败都会调一次） */
  onEnd(): void;
  /** 有没有聊天模型：没有就别开看一眼（只复读识图原文没意义） */
  chatModelReady(): boolean;
  /** 截一张屏（结果由 lastShot 取） */
  capture(): Promise<unknown>;
  /** 刚截的那张绝对路径；没截到就是空 */
  lastShot(): string | undefined | null;
  /** 眼下的窗口等现场信息 */
  liveContext(): Promise<L>;
  /** 「看图直接用对话模型」开关 */
  mergeFlag(): boolean;
  /** 模型声明能看图吗（问不出来按 false，走识图老路） */
  modelSeesImages(): Promise<boolean>;
  /** 识图服务可用性 */
  eyesReady(): { ready: boolean; reason?: { message: string } };
  /** 跑识图（提示词由宿主按窗口名拼） */
  eyesLook(input: { image: string; windowTitle: string }): Promise<{ text?: string | null }>;
  /** 按住这张图等他接话；true = 已经按住了，这一拍别再说 */
  hold(
    shot: string,
    description: string,
    fallback: () => Promise<void>,
    options: LookHoldOptions,
  ): Promise<boolean>;
  /** 交给 DSH 会话；true = 已投出去 */
  handoff(detail: string, shot?: string): Promise<boolean>;
  /** 让本鱼自己说（本地模型 / 网关） */
  speak(description: string, live: L, shot?: string): Promise<{ ok: boolean; message?: string }>;
  /** 冒一句状态气泡 */
  bubble(text: string, ms: number): Promise<void>;
}

export type LookResult = { ok: boolean; message?: string };

/** 走完一眼：截屏 → （识图 | 合并）→ 按住 / 说 / 投桥 */
export async function runLook<L extends LookLive = LookLive>(deps: LookDeps<L>): Promise<LookResult> {
  const t0 = Date.now();
  const mark = (step: string): void => deps.note(step, Date.now() - t0);
  mark('begin');
  deps.onBegin();
  const fail = async (message: string): Promise<LookResult> => {
    await deps.bubble(`看一眼失败：${message}`, 18_000);
    return { ok: false, message };
  };
  try {
    // 哥哥 10-30：没接聊天模型就别给开「看一眼」——识图原文直接念出来只是机械复读
    // 【11-26】这条闸放进 try 里：原来它在 try 外面直接 return，finally 不跑，「在看」那盏灯就留着不灭。
    if (!deps.chatModelReady()) return fail('未接入聊天模型');
    await deps.capture();
    const shot = deps.lastShot();
    mark('shot');
    if (!shot) return fail('还没截到图');
    const live = await deps.liveContext();
    // 【汐儿 · 11-22 m35769】窗口名只进提示词、不落日志，事后查不出来——这里记一行
    deps.note(`win=${live.title === '' ? '-' : live.title}`, Date.now() - t0);
    // 【11-26 任务 5 合并】开着「看图直接用对话模型」就不跑识图那一路：
    // 截图直接交给对话模型，一次调用、一份钱，描述由它自己看。
    const merge = deps.mergeFlag() && (await deps.modelSeesImages());
    let description = '';
    if (merge) {
      mark('eyes-skip');
    } else {
      const eyes = deps.eyesReady();
      if (!eyes.ready) return fail(`识图接口没配好：${eyes.reason?.message ?? '未知原因'}`);
      const seen = await deps.eyesLook({ image: shot, windowTitle: live.title });
      mark('eyes');
      description = (seen.text ?? '').trim();
      if (!description) return fail('识图没说出画面');
    }
    const mergeShot = merge ? shot : undefined;
    // 接入 DSH 开着：身体只说"我看到了什么"，说什么交给会话（哥哥 11-09 选 A）
    // 【11-25 任务 2】先按住这张图：他紧接着说话，就把图和他那句一起发
    // 【11-25 任务 5】按住不再只服务 DSH：本地模式同样等他说话，超时才按老路自己说
    const fallback = async (): Promise<LookResult> => {
      if (await deps.handoff(description, mergeShot)) {
        await deps.bubble('（看一眼交给 DSH 了，等她回话）', 6_000);
        return { ok: true };
      }
      mark('gen');
      return deps.speak(description, live, mergeShot);
    };
    // 合并模式没有描述可拼，按住的是「图 + 他这句话」，attachImage 恒开
    const holdOptions: LookHoldOptions = merge ? { attachImage: true, described: false } : {};
    if (await deps.hold(shot, description, async () => void (await fallback()), holdOptions)) {
      await deps.bubble('（这张图先记着，你说话就一起说）', 6_000);
      return { ok: true };
    }
    const done = await fallback();
    if (!done.ok) return fail(done.message ?? '模型没接上');
    return { ok: true };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  } finally {
    // 兜底：成功时这盏已经在 show() 里灭了，这里只负责失败/提前 return 不留灯
    deps.onEnd();
  }
}
