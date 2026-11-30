/**
 * mind/chat-prompt.ts —— 聊天这一轮的提示词与提问（【想】那一类）。
 *
 * 干什么：
 *   1) `chatSystem`：人设 + 记忆块 + 说话规矩 + 为什么开口 + 现场，需要查时再拼工具说明；
 *   2) `chatQuestion`：刚一眼看过的描述并进这一轮提问（合并模式没描述就不拼前缀，别拼一段空的）；
 *   3) `chatHandoffText`：接入 DSH 时发过去的那一条（图 + 话拼一起；没描述也要留信封，否则那一眼被吞）；
 *   4) `searchFollowSystem`：她要查，把查到的资料塞回去请她用自己的话讲。
 *
 * 什么时候用：chatWithPet 主链路（宿主只负责取料、调模型、说话）。
 * 什么时候别用：一眼看 / 陪伴各有自己的模板（见 mind/speak-screen.ts、pipeline/reason.ts），别混。
 *
 * 常见坑：
 *   - 聊天**不带屏幕笔记**（哥哥 11-17 m24834 定的），别顺手把 recentSightBlock 塞进来；
 *   - 说话规矩 STYLE_RULES 聊天和陪伴两处共用，少一处就变客服腔；
 *   - search 那段提示词只在开关开着时拼，不然她会以为随时能查。
 */
import { handoffText } from '../core/bridge-handoff';
import { composeChatSystem, type ChatSystemParts } from './context';

export type { ChatSystemParts } from './context';

/** 聊天这一轮的 system：实现已收进 context.ts，这里保留旧导出名。 */
export function chatSystem(parts: ChatSystemParts): string {
  return composeChatSystem(parts);
}

/** 刚按住的那一眼：把描述并进这一轮提问 */
export function chatQuestion(text: string, seen: { description: string } | null): string {
  if (seen === null || seen.description.trim() === '') return text;
  return `【刚才看了一眼屏幕】${seen.description}\n\n${text}`;
}

/** 接入 DSH 时发过去的那一条（图与这句话拼成一条，描述当纯文本模型的兜底） */
export function chatHandoffText(text: string, seen: { description: string } | null): string {
  if (seen === null) return text;
  const detail = seen.description.trim() === '' ? '（就看了一眼，图在下面）' : seen.description;
  return `${handoffText('look', detail)}\n\n${text}`;
}

/** 她要查：查到的资料塞回去，请她用自己的话讲（别照念标题、别编没查到的） */
export function searchFollowSystem(baseSystem: string, note: string): string {
  return [
    baseSystem,
    '',
    note,
    '',
    '（这是你要查的东西，用你自己的话讲给他听；别照念标题，别编没查到的细节。）',
  ].join('\n');
}
