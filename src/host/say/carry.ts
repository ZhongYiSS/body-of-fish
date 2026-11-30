/**
 * 【说】· 过期待办箱：没轮到就过期的那几句，攒起来并进下一句（哥哥 11-15 23:16「超时了别白丢」）。
 *
 * 为什么单独成文件：这是【说】模块里唯一一段**纯状态 + 纯函数**的逻辑，先从 8233 行的
 * index.ts 里搬出来，给后面搬仲裁中心（say/pump.ts）开个头。行为与原来逐字一致：
 * 空白丢弃、按空格并接、只留最后 120 个字。
 */
export const CARRY_MAX_CHARS = 120;

export interface SpeakCarry {
  /** 攒一句（空串/纯空白直接忽略） */
  add(text: string): void;
  /** 取走并清空（并进下一句用） */
  take(): string;
  /** 看看现在攒了什么（不自清，日志/测试用） */
  peek(): string;
}

export function createSpeakCarry(
  limit: number = CARRY_MAX_CHARS,
  onChange?: (chars: number) => void,
): SpeakCarry {
  let box = '';
  const report = (): void => {
    if (onChange !== undefined) onChange(Array.from(box).length);
  };
  return {
    add(text: string): void {
      const trimmed = text.trim();
      if (trimmed === '') return;
      const merged = box === '' ? trimmed : box + ' ' + trimmed;
      box = Array.from(merged).slice(-limit).join('');
      report();
    },
    take(): string {
      const text = box;
      box = '';
      return text;
    },
    peek(): string {
      return box;
    },
  };
}
