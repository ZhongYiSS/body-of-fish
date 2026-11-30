import { join } from 'node:path';

import type { RouteResult } from './types';

export interface WindowEntry {
  hwnd: number;
  title: string;
  exe: string;
  rect: { w: number; h: number };
}

export interface WindowRouteDeps {
  /** 列窗口（带超时；实现里失败会回空数组） */
  listWindows(timeoutMs: number): Promise<WindowEntry[]>;
  /** 当天的画面笔记文件（watch-notes/<日>.jsonl） */
  watchNotesDir(): string;
  /** 只读尾部 N 行：陪伴开一整天，当天 jsonl 可以很长 */
  readTailLines(file: string, count: number): Promise<string[]>;
}

const methodNotAllowed: RouteResult = { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
const noStore = { 'cache-control': 'no-cache, no-store' } as const;

/**
 * 设置页用的两条读端点：
 * - /windows：能选的窗口（窗口模式的下拉，哥哥 11-16 m21257）
 * - /watch-stats：最近 20 张图的分数 / 识图耗时 / 有没有说话（反馈面板，哥哥 11-10 m18312）
 */
export async function handleWindowRoutes(
  rest: string,
  method: string,
  deps: WindowRouteDeps,
): Promise<RouteResult | undefined> {
  if (rest === 'windows') {
    if (method !== 'GET') return methodNotAllowed;
    const list = await deps.listWindows(4_000);
    // 太小的、没标题的窗口不列（列表里全是 0x0 的隐藏窗，下拉框没法用）
    const picked = list
      .filter((entry) => entry.rect.w >= 240 && entry.rect.h >= 180 && entry.title.trim() !== '')
      .slice(0, 60)
      .map((entry) => ({
        hwnd: entry.hwnd,
        title: entry.title.slice(0, 120),
        exe: entry.exe,
        rect: entry.rect,
      }));
    return { kind: 'json', status: 200, obj: { ok: true, windows: picked }, headers: { ...noStore } };
  }

  if (rest !== 'watch-stats') return undefined;
  if (method !== 'GET') return methodNotAllowed;
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const file = join(deps.watchNotesDir(), `${day}.jsonl`);
  try {
    const lines = await deps.readTailLines(file, 20);
    const rows = lines
      .map((line) => {
        try {
          return JSON.parse(line) as Record<string, unknown>;
        } catch {
          return null;
        }
      })
      .filter((row): row is Record<string, unknown> => row !== null);
    // 日志是「旧在前」追加写的，页面要「新的在上」→ 反过来
    rows.reverse();
    return { kind: 'json', status: 200, obj: { ok: true, day, file, entries: rows }, headers: { ...noStore } };
  } catch {
    // 今天还没写过一张：空列表，不报错（陪伴没开就是这样）
    return { kind: 'json', status: 200, obj: { ok: true, day, entries: [] }, headers: { ...noStore } };
  }
}
