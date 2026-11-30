/**
 * mind/context.ts —— S4 上下文编译器（纯函数）。
 *
 * 干什么：把「人设 / 记忆 / 说话规矩 / 为什么开口 / 现场」按四种开口场景拼成 system；
 *          聊天、说一句、陪伴、一眼看共用同一套边界，不再各写一遍字符串加法。
 * 什么时候用：host 的四个 system 入口；chatSystem 也委托这里。
 * 什么时候别用：摘要器 / 回看细节是直答，不需要这套缘由块。
 * 常见坑：
 *  - memory 和 context 是**已经带前导换行**的块（memoryBlockFor / contextBlock 的返回值），
 *    这里不再补换行；先看 golden test 的 4 个换行，别顺手「格式化」。
 *  - 现在的顺序是 legacy 口径：聊天和说一句带 STYLE_RULES；陪伴的规矩在模板 prompt 的
 *    {{style}} 里，system 不能再拼（拼了会重复）；一眼看不带 STYLE_RULES。
 *    S4 后续要调稳定前缀时，先改这里和 golden test，再动 host。
 *  - 这里只数字符，不假装算 token；provider 的真实 usage 由 trace 后续接。
 */
import { SEARCH_TOOL_HINT } from '../chat-search';
import { STYLE_RULES } from '../pipeline/style';

/** 聊天 / 说一句 / 陪伴共用的四块 */
export interface ContextParts {
  /** 人设（petSystemPrompt） */
  readonly persona: string;
  /** 记忆块；已带前导换行，空串表示没有 */
  readonly memory: string;
  /** 为什么开口（reasonBlock） */
  readonly reason: string;
  /** 现场块；已带前导换行，空串表示没有 */
  readonly context: string;
}

/** 陪伴多一块「刚才看到」 */
export interface CompanionContextParts extends ContextParts {
  /** 最近屏幕笔记；已带前导换行，空串表示没有 */
  readonly sight: string;
}

/** 一眼看不带现场块 */
export interface LookContextParts {
  readonly persona: string;
  readonly memory: string;
  readonly reason: string;
}

/** 聊天这一轮的入参（与 chat-prompt 的旧类型兼容） */
export interface ChatSystemParts {
  readonly persona: string;
  readonly memory: string;
  readonly reason: string;
  readonly context: string;
  readonly search: boolean;
}

/** 现场块：空串就什么都不加。和旧 index.ts 的 contextBlock 逐字一致。 */
export function contextBlock(line: string): string {
  return line === ''
    ? ''
    : `\n\n【他这会儿】${line}\n（这是背景：你知道他在忙什么，别一条条念出来，也别反问他「你在干嘛」。）`;
}

/**
 * 聊天：人设 + 规矩 + 记忆 + 缘由 + 现场；需要查时再拼工具说明。
 *
 * 【S4 稳定前缀】人设和 STYLE_RULES 放在最前面，且中间只用固定两个换行：
 * 同一份人设、同一套规矩的相邻两轮，system 开头逐字相同，供应商的 prefix cache 才有得命中。
 * memory 自己带前导换行，所以规矩和记忆之间会出现四个换行——这是已知且测试锁住的格式，
 * 别为了好看把它 trim 掉（trim 会把 cache 前缀切断在变化点上）。
 */
export function composeChatSystem(parts: ChatSystemParts): string {
  const base =
    parts.persona + '\n\n' + STYLE_RULES + '\n\n' + parts.memory + parts.reason + parts.context;
  return parts.search ? base + '\n\n' + SEARCH_TOOL_HINT : base;
}

/** 说一句：旧顺序是 人设 → 规矩 → 记忆 → 缘由 → 现场。 */
export function composeSaySystem(parts: ContextParts): string {
  return parts.persona + '\n\n' + STYLE_RULES + '\n\n' + parts.memory + parts.reason + parts.context;
}

/** 陪伴：人设 + 记忆 + 刚看到 + 缘由 + 现场；规矩由模板 prompt 的 {{style}} 带。 */
export function composeCompanionSystem(parts: CompanionContextParts): string {
  return parts.persona + parts.memory + parts.sight + '\n\n' + parts.reason + parts.context;
}

/** 一眼看：人设 + 记忆 + 缘由；这一路没有 STYLE_RULES，别顺手加。 */
export function composeLookSystem(parts: LookContextParts): string {
  return parts.persona + parts.memory + '\n\n' + parts.reason;
}

/** system 的字面量，给 trace / 测试用；chars 与旧 trace.chars 一致，非 token。 */
export interface PromptSize {
  readonly chars: number;
  readonly nonSpace: number;
  readonly lines: number;
}

export function promptSize(text: string): PromptSize {
  return {
    chars: text.length,
    nonSpace: Array.from(text).filter((char) => !/\s/.test(char)).length,
    lines: text === '' ? 0 : text.split('\n').length,
  };
}
