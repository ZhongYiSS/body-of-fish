export interface SelfCheckItem {
  /** 机器可读的键：model / see / hear / speak / bridge / memory */
  key: string;
  /** 给人看的名字，气泡和表格里用 */
  label: string;
  /** true = 过，false = 没过，null = 这一项判不了（只报信息，不算失败） */
  ok: boolean | null;
  detail: string;
}

export interface SelfCheckReport {
  ok: boolean;
  /** 判得了的项里过了几项 */
  pass: number;
  /** 判得了的项数 */
  total: number;
  /** 判不了的项数（信息项） */
  info: number;
  items: SelfCheckItem[];
  /** 一句话结论，直接能冒气泡 */
  message: string;
}

/**
 * 把「眼 / 耳 / 嘴 / 模型 / 桥 / 记忆」六项的探测结果汇总成一张报告。
 * 纯函数：不读配置、不碰网络，报错的判定（哪几项算失败、几句人话）都在这里，
 * 探测本身留在宿主里——这样这张表能被单测钉住。
 */
export function buildSelfCheck(items: readonly SelfCheckItem[]): SelfCheckReport {
  const judgeable = items.filter((item) => item.ok !== null);
  const failed = judgeable.filter((item) => item.ok === false);
  const pass = judgeable.filter((item) => item.ok === true).length;
  const total = judgeable.length;
  const info = items.length - total;
  const ok = failed.length === 0 && pass > 0;
  const tail = info > 0 ? `（${info} 项没法判）` : '';
  const message = ok
    ? `自检 ${pass}/${total} 通了${tail}`
    : `自检 ${pass}/${total}：${failed.map((item) => item.label).join('、')}没通`;
  return { ok, pass, total, info, items: items.map((item) => ({ ...item })), message };
}
