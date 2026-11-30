/**
 * 陪伴菜单的长轮询：进程内直接问 registry「有没有人点」，醒了立刻重挂。
 *
 * 为什么不用 HTTP 回环：同一进程自己请求自己只是绕远路，还多一份鉴权要维护。
 * 为什么搬出来：这 46 行里藏着一条「点了没反应」的老病——owner 被清掉时 `poll()` 回 null，
 * 必须**先 forget() 清签名再重注册**，否则 refresh 的「标签没变就早退」会让 owner 永远注册不回来、
 * 轮询空转；这条和菜单刷新那三条规矩是一条链，分开住就没人看得见。
 */
export interface MenuPollDeps {
  /** 菜单 owner（PET_MENU_OWNER） */
  owner: string;
  waitMaxMs: number;
  poll(owner: string, waitMaxMs: number): Promise<Record<string, string | null> | null>;
  /** owner 没了（被清掉 / 宿主重开）时清注册 */
  clear(owner: string): void;
  /** 清签名缓存（见文件头：不清就永远注册不回来） */
  forget(): void;
  refresh(): void;
  /** 处理一次点击（内部写配置可能抛错，错误由模块兜住） */
  action(label: string): Promise<void>;
  /** 一次点击做败了：留痕 + 告诉前端（由宿主决定文案） */
  onFail(label: string, message: string): void;
  /** 轮询本身抛错（桥/registry 异常），只告警不退出 */
  warn(line: string): void;
}

export interface MenuPoller {
  /** 起轮询；返回 stop（dispose 时调） */
  start(): () => void;
}

export function createMenuPoller(deps: MenuPollDeps): MenuPoller {
  const start = (): (() => void) => {
    let disposed = false;
    deps.refresh();
    void (async () => {
      while (!disposed) {
        let events: Record<string, string | null> | null = null;
        try {
          events = await deps.poll(deps.owner, deps.waitMaxMs);
        } catch (error) {
          deps.warn(
            `[dsh-pet] 陪伴菜单轮询异常：${error instanceof Error ? error.message : String(error)}`,
          );
        }
        if (disposed) break;
        // null = 这个 owner 已经不在了（被清掉/宿主重开）：重新注册再继续等。
        // 必须先清掉签名缓存 —— refresh 有「标签没变就不写」的早退，不清的话这里会拿着旧签名
        // 一直早退，owner 永远注册不回来、poll 空转。
        if (events === null) {
          deps.forget();
          deps.refresh();
          continue;
        }
        for (const [label, pet] of Object.entries(events)) {
          if (pet === null || disposed) continue; // 没点过的项是 null
          // 【汐儿 · 11-25 筛查】以前是裸 void：写配置是同步 writeFileSync，一抛（EPERM/只读盘/
          // 被占用）就成了未捕获拒绝，Node 22 默认直接退进程，用户只看到「点了没反应」。
          void deps.action(label).catch((error) => {
            const message = error instanceof Error ? error.message : String(error);
            deps.onFail(label, message);
          });
        }
        // 陪伴会在连续 idle / 识图连败时自己停（companion.ts 内部 stop()，不回调宿主）。
        // 每醒一次对一下真实状态：停掉了就把 ✓ 撤掉（refresh 内部有签名比对，没变化不写 S）。
        deps.refresh();
      }
    })();
    return () => {
      disposed = true;
      deps.clear(deps.owner);
    };
  };
  return { start };
}
