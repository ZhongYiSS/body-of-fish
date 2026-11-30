/**
 * 余额刷新（原来 index.ts 里的 accountClientMetadata + refreshBalance）。
 *
 * 干什么：拿「当前服务商」去查余额，成功/失败都写进 state 的 balance 段；manual 时多带一个 manual:true，
 *   好让提示层区分「用户主动敲的」和周期刷新。
 * 什么时候用：宿主 /balance 路由（命令与菜单）、启动后第一次刷新、配置里 balanceEnabled 的宠物。
 * 什么时候别用：别在这里决定要不要弹提示（那是 decideBalanceNotice），也别在这里做服务商匹配
 *   （那是 balance/index.ts 的 queryBalance）。
 * 常见坑：
 *   - deepseek-account 没有 API Key，凭证是 DSH 账号服务；账号服务是**可选**服务（软取），
 *     所以 resolveAccount 这个函数永远传、里面返回 undefined —— 别改成「没装就不传」，
 *     那样错误码语义会变（queryBalance 里 resolveAccount 在不在场是一条独立判断）。
 *   - 查询本身抛错（不是返回失败）一律落 fetch-error / provider=unknown，绝不伪造数字。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { queryBalance, type BalanceResult } from './index';

/** 账号服务要求的调用方身份（只影响来源标识与服务端文案，不参与数值与币种）。 */
export interface ClientMetadata {
  version: string;
  locale: string;
  timezoneOffsetSeconds: number;
}

export interface BalanceDeps {
  /** 插件根目录（读自身 package.json 的 version）。 */
  packageRoot: string;
  /** 当前会话选的服务商。 */
  selection(): { provider: string };
  /** 凭证解析：ref 名 → key。 */
  resolveCredential(ref: string): Promise<string | undefined>;
  /** 账号余额查询；账号服务不在场时返回 undefined（函数本身仍然要传）。 */
  accountBalance(meta: ClientMetadata): Promise<unknown>;
  /** 写 state 的 balance 段。 */
  write(result: BalanceResult | (BalanceResult & { manual: true })): void;
}

/** version / locale / 时区偏移：读不到 package.json 就回落 0.0.0（该字段只是标识）。 */
export function clientMetadata(packageRoot: string): ClientMetadata {
  let version = '0.0.0';
  try {
    const raw = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as { version?: unknown };
    if (typeof raw.version === 'string' && raw.version.length > 0) version = raw.version;
  } catch {
    /* 读不到不影响查询：version 只是平台侧的来源标识 */
  }
  return { version, locale: 'zh-CN', timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60 };
}

export async function refreshBalance(deps: BalanceDeps, manual = false): Promise<void> {
  const mark = <T>(v: T): T | (T & { manual: true }) => (manual ? { ...v, manual: true } : v);
  try {
    const sel = deps.selection();
    const result = await queryBalance(
      sel.provider,
      (ref) => deps.resolveCredential(ref),
      async () => deps.accountBalance(clientMetadata(deps.packageRoot)) as never,
    );
    deps.write(mark(result));
  } catch (e) {
    deps.write(
      mark({
        ok: false,
        provider: 'unknown',
        reason: 'fetch-error',
        message: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}
