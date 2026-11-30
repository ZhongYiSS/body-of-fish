/**
 * 陪伴「这一拍要说什么、怎么说出口」的接线：把宿主的本事接成 companion 认的那个接口。
 *
 * 为什么搬出来（11-26 模块化第 46 步）：以前这一坨 170 行匿名钩子塞在 `buildCompanion` 里，
 * 混着三种东西——取景、让模型说话、嘴的时序。嘴的时序最容易错（先冒泡还是先出声、合成失败字要不要补），
 * 偏偏一条断言都没有。搬到这儿以后，宿主只交能力（截屏/眼睛/嘴/记账），这里只决定顺序，
 * 于是「不出声就立刻写气泡」「合成失败要把字补上」「播放失败也要补字」都能用假对象钉住。
 */
import { createCompanion, type CompanionDeps, type CompanionHandle } from '../companion';
import { companionLook, type CompanionAsk, type CompanionLookDeps } from '../see/companion-look';
import type { LateBubble } from '../voice/late';
import { estimateBubbleMs } from '../voice/bubble-time';
import type { CompanionCreateContext } from './run';

/** 现在这一刻的屏幕：窗口名 + 现况行（提示词与「按住等他说句话」都要） */
export interface LiveNow {
  title: string;
  line: string;
}

/** 播放一段已经合成好的音频（宿主里就是 centerPlayClip） */
export interface CompanionClip {
  audio: Uint8Array;
  mime: string;
  text: string;
  priority: 'low';
  bubbleText?: string;
  bubbleImage?: string;
}

export interface CompanionWiringDeps {
  /** 截一张指纹图（companion 用来判「画面变了没」） */
  capture(): Promise<Uint8Array>;
  /** 最近一张整图落在哪（识图/给模型看的是它）；没截到就是 undefined */
  lastShotPath(): string | undefined;
  /** 现在这一刻的屏幕 */
  live(): Promise<LiveNow>;
  /** 眼睛：合并模式、就绪吗、看一眼 */
  eyes: {
    merged(): Promise<boolean>;
    ready(): { ready: boolean; reason?: string };
    look(shot: string, windowTitle: string): Promise<{ text: string }>;
  };
  /** 按住这一眼等他说句话（look.holdForSpeech）；按住返回 true */
  hold: CompanionLookDeps<LiveNow>['hold'];
  /** 交给 DSH 会话（开着就不自己说了）；true = 这一拍由会话说 */
  handoff(description: string, shot?: string): Promise<boolean>;
  /** 用她的语气说一句（走嗓子仲裁） */
  speakAbout(description: string, live: LiveNow, shot?: string): Promise<void>;
  /** 拼人设 + 记忆 + 刚看到的 + 缘由 + 现场；找不到 main 的配置时给 null */
  system(live: LiveNow): Promise<string | null>;
  /** 最近对话回声 */
  history(): Promise<unknown[]>;
  /** 表情包池 */
  pool(): unknown[];
  /** 这张截图转成模型能吃的图块 */
  images(shot: string): Promise<unknown[]>;
  /** 让模型说一句（走网关还是宿主 llm，由宿主决定） */
  think(input: CompanionAsk): Promise<{ ok: boolean; text?: string; message?: string }>;
  /** 记一条长期记忆 */
  remember(text: string): void;
  /** 把看到的画面塞回 DSH 会话 */
  bridgeImage(description: string): void;
  /** 亮「【在看】」这盏灯：手动一眼看、看护取帧、**定时一眼看**三条路都要亮（宿主里就是 pushHint('watch', '【在看】', 'task')） */
  hint?(): void;
  /** 撤掉「正在看」的状态提示 */
  dropStatus(): void;
  /** 嘴：还没写出去的那句、写气泡、合成、播放 */
  /** 还没写出去的那句（懒取：宿主的 late 在接线之后才建好） */
  late(): LateBubble;
  bubbleSay(input: { petId: string; text: string; image?: string; duration?: number }): Promise<unknown>;
  speak(text: string): Promise<Uint8Array>;
  play(clip: CompanionClip): Promise<void>;
  /** 抽一张表情包名 */
  pickMeme(): string | undefined;
  /** 记账：看到的事件 */
  emit(text: string, image?: string): void;
  /** 留痕：debugTrace 那一份 */
  trace(line: string): void;
  /** 留痕：console.log 那一份 */
  log(line: string): void;
  /** 陪伴开/停时通知宿主（传感器 owner 计数）；测试里可不给 */
  onStart?(): void;
  onStop?(): void;
  /** 造句柄用的工厂（测试里换成假的；缺省就是真的是 createCompanion） */
  create?(deps: CompanionDeps): CompanionHandle;
}

export function createCompanionFactory(
  deps: CompanionWiringDeps,
): (ctx: CompanionCreateContext) => CompanionHandle {
  return ({ speaks, voiceReady, config }) => {
    const companionDeps: CompanionDeps = {
      config,
      ...(deps.onStart === undefined ? {} : { onStart: deps.onStart }),
      ...(deps.onStop === undefined ? {} : { onStop: deps.onStop }),
      // 截一张指纹图。「这一拍开始了」= 点灯（截屏本身要 0.5 秒，等它回来再亮就晚了一拍）。
      capture: () => {
        deps.hint?.();
        return deps.capture();
      },
      // 两步走：先识图拿「看到了什么」，再交给**对话模型**说一句人话（而不是把描述原样念出来）。
      // 任何一步没接上/失败都返回空串 —— companion 把空串当「这一拍不说话」，不报错也不冒气泡。
      look: async () => {
        // 【汐儿 · 11-27】定时一眼看以前不亮【在看】（只有手动那一条亮），哥哥看到的是「它偷看的时候一声不响」。
        // 点灯放在最前：截屏要 0.5 秒、识图 2~5 秒，晚一点亮就等于没亮；熄灭由 companionLook 的 finally → dropStatus 收。
        deps.hint?.();
        const shot = deps.lastShotPath();
        if (shot === undefined) {
          deps.trace('[look] 没有截图路径（capture 没落盘？）');
          return '';
        }
        // 【本鱼 · 11-02】陪伴也要有「正在看」的状态；封顶 30 秒，这一拍结束由 companionLook 撤掉。
        const live = await deps.live();
        return companionLook(
          {
            debug: deps.trace,
            merged: () => deps.eyes.merged(),
            eyesReady: () => deps.eyes.ready(),
            eyesLook: (image, windowTitle) => deps.eyes.look(image, windowTitle),
            hold: deps.hold,
            handoff: (description, shotPath) => deps.handoff(description, shotPath),
            speak: (description, liveNow, shotPath) => deps.speakAbout(description, liveNow, shotPath),
            system: (liveNow) => deps.system(liveNow),
            history: () => deps.history(),
            pool: () => deps.pool(),
            images: (shotPath) => deps.images(shotPath),
            think: (input) => deps.think(input),
            remember: (text) => deps.remember(text),
            bridgeImage: (description) => deps.bridgeImage(description),
            dropStatus: () => deps.dropStatus(),
          },
          shot,
          live,
        );
      },
      bubble: async (text, opts) => {
        // 【汐儿 · 11-17 第 2 批】陪伴是「看到」触发：产一条 seen（2 级），等级自带。
        deps.emit(text, opts?.image);
        // 【汐儿 · 11-16】不出声就立刻写气泡：否则会等一个永远不会来的 play，字就没了。
        if (!speaks) {
          // 【汐儿 · 11-27】静音时气泡不走播放，前端会吃默认 10 秒——长句读不完就没了。
          // 这里按字数给个下限（短句仍是 10 秒），真出声那条路由 runSpeakClip 按音频时长算。
          await deps.bubbleSay({
            petId: 'main',
            text,
            duration: estimateBubbleMs(text),
            ...(opts?.image === undefined ? {} : { image: opts.image }),
          });
          return;
        }
        // 出声这条路：先记账，等音频真的开始由 runSpeakClip 写；1.5 秒没等到 play 就自己写出去
        deps.late().hold(text, opts?.image);
      },
      // 只有嗓子真的就绪才注入：没接嗓子 = 完全不出声，而不是每拍都试一次、留一串失败日志。
      ...(voiceReady
        ? {
            speak: async (text: string) => {
              try {
                return await deps.speak(text);
              } catch (error) {
                // 合成失败 = 只会冒字：把记下的那句话写出来，别因为改时序把字也弄丢
                deps.late().fail(deps.late().take(), 'speak-failed');
                throw error;
              }
            },
            play: async (audio: Uint8Array) => {
              // 【汐儿 · 11-16】气泡交给 runSpeakClip 在播放开始时写（这里把刚记下的那句话带过去）。
              const late = deps.late();
              const pending = late.take();
              await deps
                .play({
                  audio,
                  mime: 'audio/wav',
                  text: pending === null ? '（陪伴）' : pending.text,
                  priority: 'low',
                  ...(pending === null ? {} : { bubbleText: pending.text }),
                  ...(pending === null || pending.image === undefined ? {} : { bubbleImage: pending.image }),
                })
                .catch((error: unknown) => {
                  // 播放这条路出错 = 只会冒字，把字补上；错误照旧往外抛（companion 自己会记日志）
                  late.fail(pending, 'play-failed');
                  throw error;
                });
              deps.trace('[companion] 出声完成 ' + audio.length + ' 字节');
            },
          }
        : {}),
      pickMeme: () => deps.pickMeme(),
      log: (message) => {
        deps.trace('[companion] ' + message);
        deps.log(message);
      },
    };
    return (deps.create ?? createCompanion)(companionDeps);
  };
}
