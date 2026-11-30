import type { RouteResult } from './types';

export interface LiveRouteDeps {
  /** 写 pets.<id>.lyric（原样交给 core.lyric：整句替换、空串隐藏、不做占用锁门禁） */
  lyric(
    input: { petId: string; text: unknown; instrumental: unknown; surface: string },
    params: URLSearchParams,
  ): unknown;
  setEarPhase(phase: 'listen' | 'think' | 'idle'): void;
  earPhaseNow(): string;
  /** 4 级手动入口：按 Alt+T 开录要让「屏幕想」让路 */
  noteCommand(source: 'hotkey', text: string): void;
  pushHint(kind: 'status', text: string, level: 'event', ms: number): void;
}

const methodNotAllowed: RouteResult = { kind: 'json', status: 405, obj: { error: 'method not allowed' } };

function parseObject(body: string | undefined): Record<string, unknown> | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body ?? 'null');
  } catch {
    return undefined;
  }
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

/**
 * 现场两条：/lyric（歌词气泡，外设在唱什么）与 /ear（听的口型：在录 / 出字了 / 有回复了）。
 * 都不是"她说话"，所以各自一条叶子、互不抢占：lyric 不抢 say，ear 只改相位。
 */
export async function handleLiveRoutes(
  rest: string,
  method: string,
  url: URL,
  body: string | undefined,
  deps: LiveRouteDeps,
): Promise<RouteResult | undefined> {
  // body `{ text, instrumental? }`：text 是**当前该显示的那一句**（整句替换，不是增量）；
  // 空串 = 立即隐藏（幂等）。instrumental=true 时前端只把它当"器乐段提示"排版。
  // 与锁无关：谁在跟桌宠打字不该挡住歌词。
  if (rest === 'lyric') {
    if (method !== 'POST') return methodNotAllowed;
    const o = parseObject(body);
    if (o === undefined) return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
    return {
      kind: 'json',
      status: 200,
      obj: deps.lyric(
        {
          petId: String(url.searchParams.get('pet') ?? ''),
          text: o.text,
          instrumental: o.instrumental,
          surface: String(url.searchParams.get('surface') ?? ''),
        },
        url.searchParams,
      ),
    };
  }

  // 听.py 只管录音和出字，壳（ear.js）把「在录 / 出字了 / 有回复了」翻译成这三种状态。
  if (rest === 'ear') {
    if (method !== 'POST') return methodNotAllowed;
    const o = parseObject(body);
    if (o === undefined) return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
    const phase = o.phase === 'listen' ? 'listen' : o.phase === 'think' ? 'think' : 'idle';
    deps.setEarPhase(phase);
    // 【11-18】按 Alt+T 开录 = 4 级手动：屏幕想让路，别在她听你说话时插嘴
    if (phase === 'listen') deps.noteCommand('hotkey', '听一句');
    // 【11-18】听不清 / 没录到东西：让她在屏上说一句，别只写日志
    const note = typeof o.note === 'string' ? o.note.trim().slice(0, 60) : '';
    if (note !== '') deps.pushHint('status', note, 'event', 2_000);
    return { kind: 'json', status: 200, obj: { ok: true, phase: deps.earPhaseNow() } };
  }

  return undefined;
}
