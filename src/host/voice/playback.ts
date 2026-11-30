/**
 * 出声这一段（原来的 playAudio）：音频落临时文件 → 交给嗓子 → 看门狗盯卡死 → 收尾清文件。
 *
 * 干什么：管「这条音频怎么响」和「响到一半怎么停」。三级退路写死在这里：
 *   常驻嗓子（core/voice-player.ts）→ 系统 PowerShell 播放器 → ffplay。
 * 什么时候用：宿主 index.ts 里只有一份 const playback = createPlayback({...})；
 *   仲裁中心两处 await playback.play(...)，打断走 playback.stopActive()。
 * 什么时候别用：别在这里判「该不该说、该说哪句」（那是 core/speak-center.ts），
 *   也别在这里写气泡（气泡在宿主 writeSayNow / clearSayBubble）。
 * 常见坑：
 *   - 静音闸（deps.speakOn()）必须排在「代数过期」判断**之前**：反过来，静音期间过期的句子
 *     还会被记一笔 play-skip stale-epoch，外面看起来像嗓子坏了。
 *   - 静音分支必须照常 onStart?.() 并 resolve()：不然气泡永远等不到 show()、await 也挂住。
 *   - 换播放器（daemon → ffplay）之前必须 clearWatchdog()：旧看门狗会对已经退出的子进程开火，
 *     把新一轮播放的 finish() 提前触发（11-15 体检 B2）。
 *   - stopActive() 只写停旗标、0.9 秒后才硬杀：硬切会「咔」一声，哥哥要的是淡出（11-18 m27977）。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { audioDurationMs } from '../core/audio-duration';
import { playbackWatchdogMs, systemPlayerCommand } from '../core/sound-player';
import { createVoicePlayer } from '../core/voice-player';

/** 「声音真的出来了」比进程起来再晚一点点：等音频设备打开，字和声才对得上。 */
const VOICE_START_DELAY_MS = 180;

export interface PlaybackDeps {
  /** 用户目录，临时音频落在 <userRoot>/voice 下。 */
  userRoot: string;
  /** 说层总闸：voice.speak=false 时音频照合成、只是不播。 */
  speakOn(): boolean;
  /** 当前音量（0-100）。 */
  volume(): number;
  /** 当前代数：合成途中被打断过，这条就过期了。 */
  epochNo(): number;
  /** 播放留痕（宿主写 logs/mouth.log，tag=play）。 */
  log(line: string): void;
}

export interface ActivePlay {
  child: { kill: () => void };
  startedAtMs: number;
  budgetMs: number;
  /** 正在播的临时音频；打断时连它的停旗标一起清 */
  file: string;
  /** 淡出用的停旗标文件：写一下，播放器自己把音量降到 0 再收 */
  stopFile: string;
  /** 常驻嗓子：直接发 STOP（它不看停旗标）；有它就不等 0.9 秒兜底 */
  stopNow?: () => void;
}

export interface Playback {
  /** 播一段音频；onStart 在真的出声时回调一次，静音/落盘失败时也回调（字不能等声音）。 */
  play(audio: Uint8Array, mime: string, onStart?: () => void, atEpoch?: number): Promise<void>;
  /** 开新句之前先看一眼上一条是不是卡死了：超过 budget 还活着就当它死了，掐掉让位。 */
  healStuck(): void;
  /** 立刻闭嘴：常驻嗓子直接 STOP；系统播放器写停旗标，0.9 秒还收不住再硬杀。 */
  stopActive(): void;
  /** 预热常驻嗓子（开机就叫，不然第一句要等 PowerShell 起来）。 */
  warm(): void;
  dispose(): void;
}

export function createPlayback(deps: PlaybackDeps): Playback {
  const noteVoiceIssue = (line: string): void => deps.log(line);
  const voiceSpeakOn = (): boolean => deps.speakOn();
  const voiceVolume = (): number => deps.volume();
  const epochNow = (): number => deps.epochNo();

  /**
   * 正在播的那条（普通播放，含对话/陪伴/桥）：记它什么时候开的、最晚该在什么时候结束。
   * 开新句前先看一眼，超过 deadline 还活着就当成卡死直接掐掉——不然它永远占着嗓子。
   */
  let activePlay: ActivePlay | null = null;
  /**
   * 常驻嗓子：一个养着 MediaPlayer 的 PowerShell，每句只多 ~200ms（现起要 1.7 秒）。
   * 起不来就 ready === false，播放退回 ffplay。
   */
  const voicePlayer = createVoicePlayer({ log: (line: string) => noteVoiceIssue(line) });

  /** 立刻闭嘴：常驻嗓子直接发 STOP；系统播放器写停旗标，0.9 秒还收不住再硬杀。 */
  const stopActive = (): void => {
    const playing = activePlay;
    activePlay = null;
    if (playing === null) return;
    // 【汐儿 · 11-29】常驻嗓子看的是命令文件里的 STOP，不是 .stop 旗标。
    // 以前这里统一等 0.9 秒再 child.kill()，新一句在 0.9 秒内开播时会被这条迟到的 STOP 掐掉——
    // 既表现为「打断要等她说完」，也会让刚开口的一句忽然没声。有 stopNow 就立刻发。
    if (playing.stopNow !== undefined) {
      try {
        playing.stopNow();
      } catch {
        /* daemon 已经退了 */
      }
      const late = setTimeout(() => {
        if (activePlay !== null) return; // 已经有新一句在播，别误伤
        try {
          playing.stopNow?.();
        } catch {
          /* 已经退了 */
        }
      }, 900);
      late.unref?.();
      return;
    }
    // 【汐儿 · 11-18 m27977】哥哥要「淡出，不要硬切」：系统播放器一边播一边看停旗标，
    // 看到就把音量分 10 步降到 0；这里只负责写旗标，0.9 秒还没收再硬杀（播放器卡死那档）。
    if (playing.stopFile !== '') {
      try {
        writeFileSync(playing.stopFile, '1');
      } catch {
        /* 写不进去就交给下面的兜底 */
      }
      const child = playing.child;
      const late = setTimeout(() => {
        if (activePlay !== null) return; // 同上：迟到 0.9 秒的硬杀不许打新一句
        try {
          child.kill();
        } catch {
          /* 已经退了 */
        }
      }, 900);
      late.unref?.();
      return;
    }
    try {
      playing.child.kill();
    } catch {
      /* 旧进程可能已经退了 */
    }
  };

  /** 播放卡死自愈：播放器进程死活不退时嗓子就被一直占着。开新句之前先检查。 */
  const healStuck = (): void => {
    if (activePlay === null) return;
    const cost = Date.now() - activePlay.startedAtMs;
    if (cost <= activePlay.budgetMs) return;
    noteVoiceIssue(`heal stuck-play cost=${cost}ms budget=${activePlay.budgetMs}ms kill`);
    try {
      activePlay.child.kill();
    } catch {
      /* 已经退了 */
    }
    activePlay = null;
  };

  const playAudio = (audio: Uint8Array, mime: string, onStart?: () => void, atEpoch?: number): Promise<void> => {
    return new Promise((resolve) => {
      // 先看一眼上一条是不是已经卡死了：是就先掐掉，别让新的一句跟着排队等死（11-15）。
      healStuck();
      // 【11-20 哥哥 m34789】说层静音：音频照合成，只是不播——气泡、日志、排队语义全不变，
      //   「开始播」也要照常回调，否则气泡会一直等不到 show()。
      if (!voiceSpeakOn()) {
        noteVoiceIssue(`play-skip muted voice.speak=false bytes=${audio.byteLength}`);
        try {
          onStart?.();
        } catch {
          /* 同上：回调出错不影响收尾 */
        }
        resolve();
        return;
      }
      // 合成途中被打断（代数变了）：这条已经过时，直接不播。
      if (atEpoch !== undefined && atEpoch !== epochNow()) {
        noteVoiceIssue(`play-skip stale-epoch epoch=${atEpoch} now=${epochNow()} bytes=${audio.byteLength}`);
        resolve();
        return;
      }
      let file = '';
      // 「声音真的出来了」只回调一次：气泡要等语音**开始**才冒（哥哥 10-31 定）。
      let started = false;
      let settled = false;
      /** 这条播放自己的 activePlay 对象：finish 只许清自己，不许清后来者（daemon 的 current 永远是 null） */
      let myActive: ActivePlay | null = null;
      /** 播放在看门狗：播放器卡死时到点掐掉，别让它一直占着嗓子（11-15 的那个 bug）。 */
      let watchdog: ReturnType<typeof setTimeout> | null = null;
      const clearWatchdog = (): void => {
        if (watchdog !== null) {
          clearTimeout(watchdog);
          watchdog = null;
        }
      };
      const fireStart = (): void => {
        if (started) return;
        started = true;
        try {
          onStart?.();
        } catch {
          /* 回调里出错不该把播放搞挂 */
        }
      };
      /** 删播放用的临时音频：Windows 上播放器可能还握着句柄，删不掉就改名成 .tmp 留给下次启动清 */
      const removeVoiceFile = async (target: string): Promise<void> => {
        if (target === '') return;
        try {
          await rm(target, { force: true });
        } catch (error) {
          try {
            await rename(target, `${target}.tmp`);
          } catch {
            noteVoiceIssue(
              `voice-file 删不掉也改不了名 ${target} | ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      };
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearWatchdog();
        // 停旗标不清掉，下次同名字的文件（基本不会重名，但别留垃圾）
        void rm(`${file}.stop`, { force: true }).catch(() => undefined);
        if (activePlay !== null && activePlay === myActive) activePlay = null;
        resolve();
        // Windows 播放器/杀毒可能还攥着文件，同步 rm 会把 finish 拖住几秒；先放行收尾，再异步清。
        void removeVoiceFile(file);
      };
      try {
        const dir = join(deps.userRoot, 'voice');
        mkdirSync(dir, { recursive: true });
        file = join(dir, `say-${Date.now()}${mime === 'audio/wav' ? '.wav' : '.mp3'}`);
        writeFileSync(file, audio);
      } catch {
        fireStart(); // 落盘都不成：气泡照常冒，只是没声音（声音是锦上添花）
        resolve();
        return;
      }
      /** 停旗标：系统播放器看到它就淡出收尾（打断用）。 */
      const stopFile = `${file}.stop`;
      const fallback = (): void => {
        // 系统播放器起不来（个别机器没有 WPF 组件）——退回 ffplay，别一声不吭就没声。
        const volume = voiceVolume();
        const ffplayBin =
          process.env.DSH_PET_FFPLAY?.trim() ||
          (existsSync('D:\\AI\\RVC\\工具\\ffmpeg\\ffplay.exe')
            ? 'D:\\AI\\RVC\\工具\\ffmpeg\\ffplay.exe'
            : 'ffplay');
        noteVoiceIssue(`系统播放器起不来，改用 ffplay | ${mime} ${audio.length}B`);
        run(
          ffplayBin,
          ['-nodisp', '-autoexit', '-loglevel', 'quiet', ...(volume < 100 ? ['-volume', String(volume)] : []), file],
          'ffplay',
        );
      };
      const expectedMs = audioDurationMs(audio);
      const budgetMs = playbackWatchdogMs(expectedMs);
      const run = (command: string, args: string[], via: string): void => {
        // ffplay 起不来 → fallback() 会再调一次 run()：旧看门狗必须先清掉，
        // 否则它到点会对已经退出的子进程开火，把新一轮播放的 finish() 提前触发（11-15 体检 B2）。
        clearWatchdog();
        const startedAtMs = Date.now();
        let stderrText = '';
        let failed = false;
        const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        const mine: ActivePlay = { child, startedAtMs, budgetMs, file, stopFile };
        myActive = mine;
        activePlay = mine;
        // 「开始播」也留一行：卡死的时候至少能看出是「合成没出来」还是「合成出来了没播」。
        noteVoiceIssue(
          `start via=${via} ${mime} ${audio.length}B expected=${expectedMs}ms budget=${budgetMs}ms volume=${voiceVolume()}`,
        );
        // 看门狗：到点还活着就是卡死了，掐掉、收尾，别让嗓子一直被占（11-15）。
        watchdog = setTimeout(() => {
          if (activePlay !== mine) return; // 这条已经被更晚的一句顶掉/掐掉，旧看门狗不许再动嗓子
          noteVoiceIssue(`timeout via=${via} cost=${Date.now() - startedAtMs}ms expected=${expectedMs}ms kill`);
          try {
            child.kill();
          } catch {
            /* 已经退了 */
          }
          fireStart();
          finish();
        }, budgetMs);
        child.stderr?.on('data', (chunk: Buffer) => {
          if (stderrText.length < 800) stderrText += chunk.toString('utf8');
        });
        // ffplay 起进程到真的出声之间有一小段（开音频设备），180ms 是实测手感；
        // 它就是「气泡晚一点点冒」的那个 delay —— 要让字和声音一起出现。
        child.once('spawn', () => {
          setTimeout(fireStart, VOICE_START_DELAY_MS);
        });
        child.on('error', (err: Error) => {
          failed = true;
          noteVoiceIssue(`error via=${via} ${err.message} | ${mime} ${audio.length}B`);
          if (via === 'system') {
            // 系统播放器起不来 → 退回 ffplay（11-15 外部用户报过没装 ffmpeg 的那类机器）
            fallback();
            return;
          }
          fireStart();
          finish();
        });
        child.on('close', (code: number | null, signal: string | null) => {
          if (failed || myActive !== mine) return;
          const cost = Date.now() - startedAtMs;
          if (code !== 0 || cost < 600) {
            noteVoiceIssue(
              `exit=${code ?? 'null'} via=${via} signal=${signal ?? '-'} cost=${cost}ms ${mime} ${audio.length}B ` +
                `file=${file} stderr=${stderrText.replace(/\s+/g, ' ').trim().slice(0, 300)}`,
            );
          }
          finish();
        });
      };
      // 【汐儿 · 11-18 m27977】首选**常驻**的嗓子（core/voice-player.ts）：
      // 它一直养着一个 MediaPlayer，每句只多 ~200ms；现起 PowerShell 要 1.7 秒，
      // 每句都慢这么多，字和声就彻底错开了。它能一边播一边降音量，打断才是「淡出」。
      // 常驻进程没起来（个别机器没有 WPF）→ 退回 ffplay：有声音比淡出要紧。
      if (voicePlayer.ready && audio.length > 0) {
        clearWatchdog();
        const startedAtMs = Date.now();
        // 常驻嗓子的「子进程」就是这个播放器本身：stopLoud 调 child.kill() 即 `voicePlayer.stop()`
        const mine: ActivePlay = {
          child: { kill: () => voicePlayer.stop() },
          startedAtMs,
          budgetMs,
          file,
          stopFile,
          stopNow: () => voicePlayer.stop(),
        };
        myActive = mine;
        activePlay = mine;
        noteVoiceIssue(
          `start via=daemon ${mime} ${audio.length}B expected=${expectedMs}ms budget=${budgetMs}ms volume=${voiceVolume()}`,
        );
        watchdog = setTimeout(() => {
          if (activePlay !== mine) return; // 同上：daemon 的 STOP 是全局的，旧看门狗会误杀新一句
          noteVoiceIssue(`timeout via=daemon cost=${Date.now() - startedAtMs}ms expected=${expectedMs}ms stop`);
          voicePlayer.stop();
          fireStart();
          finish();
        }, budgetMs);
        void voicePlayer
          .play(file, voiceVolume(), expectedMs, () => setTimeout(fireStart, VOICE_START_DELAY_MS))
          .then((result) => {
            if (!result.ok) {
              noteVoiceIssue(`daemon 播不出来，改用 ffplay | ${mime} ${audio.length}B`);
              fallback();
              return;
            }
            noteVoiceIssue(
              `exit=0 via=daemon faded=${result.faded} cost=${result.endedAtMs - startedAtMs}ms ${mime} ${audio.length}B`,
            );
            finish();
          })
          .catch((error: unknown) => {
            noteVoiceIssue(`daemon 出错 ${error instanceof Error ? error.message : String(error)}`);
            finish();
          });
        return;
      }
      const sys = systemPlayerCommand(file, mime, voiceVolume(), stopFile);
      run(sys.command, sys.args, 'system');
    });
  };
  return {
    play: playAudio,
    healStuck,
    stopActive,
    warm: () => voicePlayer.warm(),
    dispose: () => voicePlayer.dispose(),
  };
}
