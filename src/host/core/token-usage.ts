/**
 * token 用量（真实 usage，不估）。
 *
 * 干什么：把 OpenAI 兼容响应里的 usage 块翻成 input/output/total 三个数，
 *          给网关注入、trace 记录、设置页/诊断共用。
 * 什么时候用：只有拿到供应商真实 usage 时；没有就返回 undefined，**不要拿字符数冒充**。
 * 什么时候别用：DSH 会话后端（session.chat 目前只回字符串，没带 usage）。
 * 常见坑：不同兼容端字段名有 prompt_tokens/completion_tokens 与 input_tokens/output_tokens 两套；
 *         有的只给 total。三数不齐时宁可返回 undefined，也不编一个。
 */
export interface TokenUsage {
  readonly input: number;
  readonly output: number;
  readonly total: number;
}

function countOf(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

/** 从响应 JSON 或它里面的 usage 对象解析；认不出就 undefined。 */
export function parseTokenUsage(value: unknown): TokenUsage | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const obj = value as Record<string, unknown>;
  // 传整份响应时用量在 .usage 下；也允许直接传 usage 对象。
  const nested = obj.usage;
  const source = typeof nested === 'object' && nested !== null ? (nested as Record<string, unknown>) : obj;
  const input = countOf(source.prompt_tokens ?? source.input_tokens);
  const output = countOf(source.completion_tokens ?? source.output_tokens);
  if (input === undefined || output === undefined) return undefined;
  const total = countOf(source.total_tokens) ?? input + output;
  return { input, output, total };
}

/** 一行给人看的摘要（日志/诊断用；不参与业务判断）。 */
export function tokenUsageText(usage: TokenUsage): string {
  return usage.input + ' in / ' + usage.output + ' out / ' + usage.total + ' total';
}
