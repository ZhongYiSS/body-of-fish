/**
 * 听写工具（设置页的「麦克风 / 试听」用）。
 *
 * 干什么：① 列出 Windows 输入设备；② 扫本地 faster-whisper 模型目录；③ 起 `听.py --test` 录 3 秒，
 * 把转写文本和 WAV（base64）还给页面。真正录音/转写在 Python 里，这里只负责找路径、传配置、收结果。
 *
 * 什么时候用：只在独立设置页的听页 / 模型页听子页用。
 * 什么时候别用：不要拿它做常驻听写；常驻是 `听.py` 自己的工作。
 *
 * 约定：
 * - Python / 脚本路径都能用环境变量覆盖：DSH_PET_PYTHON、DSH_PET_EAR_SCRIPT、DSH_PET_ASR_MODELS。
 * - 本地模型目录为空时只看「数据目录/models」或用户设的 DSH_PET_ASR_MODELS；不写死任何机器路径，
 *   不会写回配置；用户填了目录就以用户为准，找不到时页面会提示填目录。
 * - 试听配置写到临时文件（含 key），子进程读，结束就删；不把 key 放进命令行。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { probeAsrEnv, pythonCommandFromSettings, type AsrEnvReport } from './asr-env';

export interface AudioInput { id: string; name: string; }
export interface AsrModel { name: string; path: string; }
export interface AsrModelList { root: string; models: AsrModel[]; }
export interface AsrTestResult { text: string; ms: number; audioBase64: string; }

/** 向导还没保存时，用这一组临时值试听；不传就用配置里的值。 */
export interface AsrTestOverrides {
  python?: string;
  asr?: Record<string, unknown>;
}

export interface AsrEnvCheckOverrides {
  python?: string;
  asr?: Record<string, unknown>;
}

export interface EarTools {
  listAudioInputs(): Promise<AudioInput[]>;
  listModels(root?: string): Promise<AsrModelList>;
  /** 真跑 Python / import / 查模型；保存前和设置页的“检查环境”都走这里 */
  checkEnv(overrides?: AsrEnvCheckOverrides): AsrEnvReport;
  testAsr(seconds: number, overrides?: AsrTestOverrides): Promise<AsrTestResult>;
}

export interface EarToolsDeps {
  /** 页面用的扁平设置（只取 earInputDevice） */
  readSettings(): Record<string, unknown>;
  /** 原始 asr 段（含 key），只在本机临时文件里用 */
  readAsrSection(): Record<string, unknown>;
  /** 桌宠数据目录（放 ai-profiles.json 的那一层） */
  dataDir: string;
  python?: string;
  script?: string;
}

const PYTHON_FALLBACKS = ['python'];

const BUNDLED_SCRIPT = fileURLToPath(new URL('../runtime/ear.py', import.meta.url));
const SCRIPT_FALLBACKS = [BUNDLED_SCRIPT, '听.py'];

function firstExisting(paths: string[]): string | undefined {
  return paths.find((p) => p !== '' && existsSync(p));
}

function resolvePython(deps: EarToolsDeps, override?: string): string {
  if (typeof override === 'string' && override.trim() !== '') return override.trim();
  if (deps.python) return deps.python;
  // 设置页 / 首次向导存的路径优先于环境变量：用户刚选的解释器要立刻生效。
  const configured = String(deps.readSettings().pythonPath ?? '').trim();
  if (configured !== '') return configured;
  return process.env.DSH_PET_PYTHON || firstExisting(PYTHON_FALLBACKS) || 'python';
}

function resolveScript(deps: EarToolsDeps): string {
  const configured = deps.script || process.env.DSH_PET_EAR_SCRIPT;
  if (configured) return configured;
  const found = firstExisting(SCRIPT_FALLBACKS);
  if (found) return found;
  throw new Error('找不到 听.py：请在环境变量 DSH_PET_EAR_SCRIPT 里填它的绝对路径');
}

function run(deps: EarToolsDeps, args: string[], timeoutMs: number, pythonOverride?: string): Promise<string> {
  const python = resolvePython(deps, pythonOverride);
  const script = resolveScript(deps);
  return new Promise((resolvePromise, reject) => {
    const child = spawn(python, [script, ...args], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* 已经退出 */ }
      reject(new Error('听写工具超时（模型加载或联网转写太慢）'));
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => { out += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk: Buffer) => { err += chunk.toString('utf8'); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolvePromise(out);
      else reject(new Error((err || out || ('听写工具退出码 ' + String(code))).slice(-600)));
    });
  });
}

function lastJson(text: string): Record<string, unknown> | undefined {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed: unknown = JSON.parse(lines[i]);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch { /* 不是 JSON 的日志行，继续往前找 */ }
  }
  return undefined;
}

function defaultModelRoot(deps: EarToolsDeps): string {
  const configured = process.env.DSH_PET_ASR_MODELS;
  if (configured && existsSync(configured)) return configured;
  return join(deps.dataDir, 'models');
}

export function createEarTools(deps: EarToolsDeps): EarTools {
  return {
    async listAudioInputs() {
      try {
        const out = await run(deps, ['--list-devices'], 15_000);
        const parsed: unknown = JSON.parse(out.trim().split(/\r?\n/).pop() || '[]');
        if (!Array.isArray(parsed)) return [];
        return parsed
          .map((item) => {
            if (typeof item === 'string') return { id: item, name: item };
            if (item && typeof item === 'object') {
              const name = String((item as { name?: unknown }).name ?? '');
              return name ? { id: name, name } : undefined;
            }
            return undefined;
          })
          .filter((item): item is AudioInput => item !== undefined);
      } catch { return []; }
    },

    async listModels(root?: string): Promise<AsrModelList> {
      const target = resolve(root && root.trim() !== '' ? root.trim() : defaultModelRoot(deps));
      const models: AsrModel[] = [];
      try {
        for (const entry of readdirSync(target, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const path = join(target, entry.name);
          // faster-whisper 目录至少有 model.bin / config.json；只认这两种，避免把普通目录列出来
          if (!existsSync(join(path, 'model.bin')) && !existsSync(join(path, 'config.json'))) continue;
          models.push({ name: basename(path), path });
        }
      } catch { /* 目录不存在 = 空列表 */ }
      models.sort((a, b) => a.name.localeCompare(b.name));
      return { root: target, models };
    },

    checkEnv(overrides?: AsrEnvCheckOverrides): AsrEnvReport {
      const settings = deps.readSettings();
      const asr = { ...deps.readAsrSection(), ...(overrides?.asr ?? {}) };
      const python = overrides?.python?.trim() || deps.python || pythonCommandFromSettings(settings);
      return probeAsrEnv({ python, asr, dataDir: deps.dataDir });
    },

    async testAsr(seconds: number, overrides?: AsrTestOverrides): Promise<AsrTestResult> {
      const secs = Math.max(1, Math.min(10, Math.floor(seconds)));
      const settings = deps.readSettings();
      const config = {
        asr: { ...deps.readAsrSection(), ...(overrides?.asr ?? {}) },
        ear: { inputDevice: String(settings.earInputDevice ?? '') },
      };
      const dir = mkdtempSync(join(tmpdir(), 'dsh-pet-asr-'));
      const configFile = join(dir, 'asr-test.json');
      writeFileSync(configFile, JSON.stringify(config), { encoding: 'utf8', mode: 0o600 });
      try {
        const out = await run(deps, ['--test', String(secs), '--config-json', configFile], 180_000, overrides?.python);
        const parsed = lastJson(out);
        if (!parsed || parsed.ok !== true) {
          throw new Error(String(parsed && parsed.error ? parsed.error : '听写工具没有返回结果'));
        }
        const wav = typeof parsed.wav === 'string' ? parsed.wav : '';
        let audioBase64 = '';
        if (wav && existsSync(wav)) {
          audioBase64 = readFileSync(wav).toString('base64');
          try { rmSync(wav, { force: true }); } catch { /* 删不掉也不影响试听结果 */ }
        }
        return {
          text: String(parsed.text ?? ''),
          ms: Number(parsed.ms ?? 0) || 0,
          audioBase64,
        };
      } finally {
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows 偶发占用 */ }
      }
    },
  };
}
