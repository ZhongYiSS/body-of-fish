/**
 * 【看】的契约：一个输入源（Sensor）只管「拿到什么」，不管「怎么理解」。
 *
 * 哥哥 m02482 定的口径：「看 / 想 / 说」是笼统概念，凡是「接收消息」的都算【看】——
 * 屏幕截图、陪伴取帧、耳朵（ASR 转写）、聊天输入、桥投递、菜单命令，一律做成 Sensor。
 * 新增一种输入 = 新增一个小文件（实现这个接口）+ 在 boot 里注册一行，**引擎一行都不用改**。
 */
import type { Level, SenseEvent } from '../pipeline/types';

export type { Level, SenseEvent };

export interface SensorContext {
  /** 哪只宠物（多宠物时用来分流） */
  readonly petId: string;
  /** 现在前台是什么；拿不到就返回空串（不要让传感器自己去查窗口） */
  foreground(): { readonly title: string; readonly app: string };
  /** 写一行调试日志（引擎负责落到 logs/mind.log 之类） */
  log(line: string): void;
  /**
   * 这一节的配置（只读）。【11-26 哥哥 m02548】引擎不确定的事一律留给小模块：
   * 引擎不解析字段、不替它做判断，原样交出去，传感器自己取自己那几项。
   */
  conf(): Readonly<Record<string, unknown>>;
}

export interface Sensor {
  /** 稳定标识：screen / watch / ear / bridge / menu / chat …（日志与去重都靠它） */
  readonly id: string;
  /** 开始产出事件；抛错由引擎兜住并记日志，不许把整个进程带崩 */
  start(ctx: SensorContext): Promise<void> | void;
  stop(): Promise<void> | void;
  /** 订阅事件；返回取消订阅的函数（重复订阅、重复取消都要允许） */
  subscribe(cb: (event: SenseEvent) => void): () => void;
  /**
   * 可选：现在要不要跑（配置关了 / 环境不满足由它自己判断）。
   * 引擎不猜，没实现就当「要跑」。
   */
  enabled?(): boolean;
  /**
   * 可选：自己定级。引擎先用它，没实现才回落 pipeline/level.ts 的默认规则——
   * 「这条消息该多急」是业务判断，放在懂这条业务的小模块里。
   */
  levelOf?(event: Omit<SenseEvent, 'level'>): Level;
}

/** 一条输入该定几级：定级规则属于【看】，实现里可以调 pipeline/level.ts 的纯函数 */
export type LevelOf = (event: Omit<SenseEvent, 'level'>) => Level;
