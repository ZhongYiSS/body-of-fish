/**
 * 常驻嗓子的结构测试（11-18 m27977）。
 *
 * 只钉「协议对得上」——daemon 脚本里的关键字、命令格式、音量夹取。
 * **不真起 PowerShell**：`createVoicePlayer()` 在 warm/play 之前不 spawn，所以构造是安全的。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { createVoicePlayer, daemonScript, playCommand, silentWav, wakeWav } from './voice-player.ts';

test('daemon 脚本：起播/播完/失败/淡出都要回报', () => {
  const script = daemonScript('C:/tmp/x');
  for (const word of ["'PLAYING|'", "'DONE|'", "'FAILED|'", 'STOP', 'QUIT', '$mp.Volume', 'Add-Type -AssemblyName PresentationCore']) {
    assert.ok(script.includes(word), `脚本里该有 ${word}`);
  }
  // 淡出必须是分步降音量，不是直接 Stop
  assert.match(script, /\$k = 10; \$k -ge 0; \$k--/u);
  // 【11-20 m34789】握手：起来先写 READY，宿主靠它判「真就绪」（原来靠「400ms 后还活着」，假就绪）
  assert.ok(script.includes("'READY'"), '要有 READY 握手');
  // 消息泵：只 Start-Sleep 时 WPF MediaPlayer 实测「静着不响」
  assert.ok(script.includes('System.Windows.Forms.Application]::DoEvents()'), '要有消息泵');
  assert.ok(script.includes('& $pump'), '主循环每轮都要泵一次');
  // 空闲久了先放 800ms 极低音量白噪把音频端点叫醒（纯静音蓝牙不认）
  assert.ok(script.includes('wake.wav'), '要引用白噪预热文件');
  assert.ok(script.includes('$warmGapMs = 5000'), '空闲超过 5 秒就预热（30 秒会让停顿后的下一句没声）');
  assert.ok(script.includes('Start-Sleep -Milliseconds 800'), '预热要够长');
  // 11-30：宿主测出的时长优先，daemon 不许被 NaturalDuration 的旧值/静音文件带短
  assert.ok(script.includes('$parts[4]'), 'PLAY 命令要读宿主给的时长');
  assert.ok(script.includes('if ($ms -le 0)'), '没有宿主时长才回退 NaturalDuration');
  // 轮询间隔 20ms：再短白烧 CPU，再长旗标反应慢
  assert.ok(script.includes('Start-Sleep -Milliseconds 20'));
});

test('命令格式：PLAY|路径|音量|token|时长', () => {
  assert.equal(playCommand('C:/a/b.wav', 90, 'tok-1', 13_440), 'PLAY|C:/a/b.wav|0.90|tok-1|13440');
  // 音量夹在 0~100，坏值按 100；时长坏值按 0（daemon 回退 NaturalDuration）
  assert.equal(playCommand('C:/a/b.wav', 250, 't', 2_832), 'PLAY|C:/a/b.wav|1.00|t|2832');
  assert.equal(playCommand('C:/a/b.wav', -5, 't', 1_000), 'PLAY|C:/a/b.wav|0.00|t|1000');
  assert.equal(playCommand('C:/a/b.wav', Number.NaN, 't', Number.NaN), 'PLAY|C:/a/b.wav|1.00|t|0');
});

test('没预热就没就绪；dispose 幂等', () => {
  const player = createVoicePlayer({ dir: 'C:/fixtures/voice-test' });
  assert.equal(player.ready, false, '没 warm 之前不许说就绪');
  player.dispose();
  player.dispose();
  assert.equal(player.ready, false);
});


test('静音预热用的 wav 是合法头（16kHz 单声道 16bit）', () => {
  const buf = silentWav(100);
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(buf.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(buf.readUInt16LE(22), 1, '单声道');
  assert.equal(buf.readUInt32LE(24), 16_000, '16kHz');
  assert.equal(buf.readUInt16LE(34), 16, '16bit');
  // 100ms × 16000 = 1600 采样 × 2 字节
  assert.equal(buf.readUInt32LE(40), 3200);
  assert.equal(buf.length, 44 + 3200);
});

test('白噪预热不是静音且音量压得很低（16kHz 单声道 16bit）', () => {
  const buf = wakeWav(100);
  assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(buf.subarray(8, 12).toString('ascii'), 'WAVE');
  assert.equal(buf.readUInt16LE(22), 1, '单声道');
  assert.equal(buf.readUInt32LE(24), 16_000, '16kHz');
  assert.equal(buf.readUInt16LE(34), 16, '16bit');
  assert.equal(buf.readUInt32LE(40), 3200);
  let max = 0;
  let nonzero = 0;
  for (let i = 44; i + 1 < buf.length; i += 2) {
    const v = Math.abs(buf.readInt16LE(i));
    if (v > 0) nonzero++;
    if (v > max) max = v;
  }
  assert.ok(nonzero > 1000, '不能是纯静音');
  assert.ok(max > 100, '要有真实采样');
  assert.ok(max <= Math.round(0.021 * 0x7fff), '音量要压到几乎听不见');
});

test('起 daemon 前必须清空命令文件（残留的 QUIT 会让它一进循环就自杀）', () => {
  const src = readFileSync(join(import.meta.dirname, 'voice-player.ts'), 'utf8');
  const startAt = src.indexOf('const start = (): void => {');
  assert.ok(startAt > 0, '该有 start()');
  const head = src.slice(startAt, startAt + 1200);
  assert.ok(head.includes("writeCmd('')"), 'start() 里要把命令文件清空');
  // dispose 收摊后不许把 QUIT 留在盘上
  assert.ok(!src.includes("writeFileSync(cmdFile, 'QUIT|x|0')"), 'dispose 不许把 QUIT 写死留在文件里');
});

test('切默认输出设备后要能自己缓过来：每句开播前比一次端点（11-27 m08815）', () => {
  const script = daemonScript('C:/tmp/x');
  // 走 CoreAudio 的 IMMDeviceEnumerator 取默认渲染端点（不用 WinRT，PowerShell 5 能直接编）
  assert.ok(script.includes('FishAudioDevice'), '要有默认端点探测类');
  assert.ok(script.includes('BCDE0395-E52F-467C-8E3D-C4579291692E'), 'MMDeviceEnumerator 的 CLSID');
  assert.ok(script.includes("$devSource = @'"), 'C# 用 here-string 内嵌');
  assert.ok(script.includes("\n'@"), 'here-string 要收口');
  // 编不出来只关检测，不许拖死嗓子
  assert.ok(script.includes('$devOk = $false'), '默认当没有检测能力');
  assert.ok(
    /try \{ Add-Type -TypeDefinition \$devSource[^\n]*\$devOk = \$true \} catch \{ \}/.test(script),
    'Add-Type 失败要吞掉',
  );
  // 比对必须在开播之前，变了先关旧的再新建（Close 过的实例不能再 Open）
  const gate = script.indexOf('if ($devOk) {');
  const open = script.indexOf('$mp.Open([uri]$parts[1])');
  assert.ok(gate > 0 && open > gate, '设备比对要在 Open 之前');
  const block = script.slice(gate, open);
  assert.ok(block.includes('$mp.Close()'), '变了先关旧的');
  assert.ok(block.includes('$mp = New-Object System.Windows.Media.MediaPlayer'), '再新建一个');
  assert.ok(block.includes('if ($playing) { $mp.Stop() }'), '正在放就停掉');
});

