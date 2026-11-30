import { buildSelfCheck, type SelfCheckItem } from '../self-check';
import type { RouteResult } from './types';

export interface CheckAvailability {
  ready: boolean;
  reason?: { message?: string };
}

export interface SelfCheckRouteDeps {
  chatModelReady(): boolean;
  /** 独立模式（自己填 key）时为 true */
  standaloneAiReady(): boolean;
  /** 合并模式：截图直接交给对话模型 */
  lookVisionWithChat(): boolean;
  lookModelSeesImages(): Promise<boolean>;
  eyesAvailable(): CheckAvailability;
  voiceAvailable(): CheckAvailability;
  /** 最近一次耳朵心跳：相位 + 时刻（0 = 从没收到过） */
  earPhase(): { phase: string; at: number };
  /** 桥：可发现 / 已开启 / 地址 */
  refreshBridge(): Promise<{ available: boolean; enabled: boolean }>;
  bridgeUrl(): string;
  /** 今天记了多少轮 */
  todayRounds(): Promise<number>;
  bubble(text: string, ms: number): Promise<void>;
  /** 可选：本进程气泡写入计数，排「改了像没改」用；不记正文 */
  trace?: { format(limit?: number): string };
}

/**
 * 自检：/self-check —— 「模型 / 看 / 耳朵 / 嗓子 / 桥 / 记忆」六项一次问清。
 * GET 是读端点（门禁的公开 GET 白名单覆盖 /dsh-pet-N/）；POST 顺手冒一句气泡（写操作，要令牌）。
 * 【11-26 任务 6】为什么有这条：tsc + 单测只证明代码编译过，证明不了「眼 → 模型 → 嘴」这条真链路通。
 */
export async function handleSelfCheckRoute(
  rest: string,
  method: string,
  deps: SelfCheckRouteDeps,
): Promise<RouteResult | undefined> {
  if (rest !== 'self-check') return undefined;
  if (method !== 'GET' && method !== 'POST') {
    return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
  }
  try {
    const items: SelfCheckItem[] = [];
    // 1 模型
    const modelOk = deps.chatModelReady();
    items.push({
      key: 'model',
      label: '模型',
      ok: modelOk,
      detail: deps.standaloneAiReady()
        ? '独立模式：用自己填的 key'
        : modelOk
          ? '走 DSH 当前会话模型'
          : '没有可用的聊天模型',
    });
    // 2 看（合并模式看的是对话模型收不收图；老路看的是识图后端）
    if (deps.lookVisionWithChat()) {
      const sees = await deps.lookModelSeesImages();
      items.push({
        key: 'see',
        label: '看图',
        ok: sees,
        detail: sees ? '合并模式：截图直接交给对话模型' : '合并模式开着，但这个模型不收图',
      });
    } else {
      const eyes = deps.eyesAvailable();
      items.push({
        key: 'see',
        label: '识图',
        ok: eyes.ready,
        detail: eyes.ready ? '识图后端就绪' : String(eyes.reason?.message ?? '识图没配好'),
      });
    }
    // 3 耳朵：没有「就绪」这个状态，只能看最近有没有心跳（判不了就报信息，不算失败）
    const { phase, at } = deps.earPhase();
    const heardAgo = at === 0 ? null : Math.round((Date.now() - at) / 1000);
    items.push({
      key: 'hear',
      label: '耳朵',
      ok: heardAgo === null ? null : true,
      detail:
        heardAgo === null
          ? '还没收到过耳朵心跳（没开麦，或听.py 没跑）'
          : '最近 ' + String(heardAgo) + ' 秒前还在「' + phase + '」',
    });
    // 4 嗓子
    const voice = deps.voiceAvailable();
    items.push({
      key: 'speak',
      label: '嗓子',
      ok: voice.ready,
      detail: voice.ready ? '嗓子就绪' : String(voice.reason?.message ?? '嗓子没配好'),
    });
    // 5 桥（没发现桥不算失败：不是人人都接 DSH）
    const bridge = await deps.refreshBridge();
    items.push({
      key: 'bridge',
      label: '桥',
      ok: bridge.available ? bridge.enabled : null,
      detail: !bridge.available
        ? '没发现桥（DSH 侧的桌宠插头没装 / 没启动）'
        : bridge.enabled
          ? '接上了（' + deps.bridgeUrl() + '）'
          : '桥在，但「接入 DSH」是关的',
    });
    // 6 记忆
    const todays = await deps.todayRounds();
    items.push({ key: 'memory', label: '记忆', ok: true, detail: '今天记了 ' + String(todays) + ' 轮' });
    const report = buildSelfCheck(items);
    if (method === 'POST') await deps.bubble(report.message, 6_000);
    const traceText = deps.trace?.format(8);
    return { kind: 'json', status: 200, obj: { ...report, ...(traceText === undefined ? {} : { trace: traceText }) } };
  } catch (e) {
    return {
      kind: 'json',
      status: 200,
      obj: { ok: false, reason: 'self-check-error', message: e instanceof Error ? e.message : String(e) },
    };
  }
}
