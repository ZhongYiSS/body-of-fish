/**
 * 听写环境探测（首启判定 / 设置页 / 首次向导共用）。
 *
 * 干什么：1) 找到能跑的 Python；2) 真 import 一次 faster_whisper、numpy；3) 检查模型目录里
 * 有没有 model.bin 或 config.json；4) 给页面一份可读的状态和 pip 命令。
 *
 * 什么时候用：首启决定弹不弹向导、设置页的“检查环境”、首次向导保存前的把关。
 * 什么时候别用：不要拿它做常驻听写；真正的录音/转写在 runtime/ear.py 与听写.py。
 *
 * 常见坑：
 * - Windows 的 Microsoft Store 会给一个 python.exe 别名，路径存在但 import 不了；
 *   所以这里不认“文件存在”，只认 python -c 真跑通。裸命令先经 where 解析，
 *   解析到商店别名就跳过，绝不直接 spawn（会弹商店）。
 * - 模型目录只看目录存在也会假绿；必须看到 model.bin 或 config.json。
 * - 用户选了具体模型但目录坏了，不要偷偷回退去扫别的模型——那会让页面显示一个
 *   跟实际配置不一致的“可用”。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

export interface PythonRunResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: string;
}

export type PythonRunner = (command: string, args: string[], timeoutMs: number) => PythonRunResult;

export interface AsrProbeInput {
  /** 设置页里选的 Python；留空由 pythonCommandFromSettings 决定 */
  python: string;
  /** 原始 asr 段（localRoot / localModel / mode） */
  asr: Record<string, unknown>;
  dataDir: string;
}

export interface AsrEnvReport {
  ready: boolean;
  python: {
    ok: boolean;
    command: string;
    version: string;
    error?: string;
  };
  packages: {
    ok: boolean;
    missing: string[];
    error?: string;
  };
  model: {
    ok: boolean;
    path: string;
    error?: string;
  };
  /** 页面直接展示/复制用；Python 不可用时给默认 python */
  pipCommand: string;
}

export type AsrEnvProbe = (input: AsrProbeInput) => AsrEnvReport;

const PYTHON_TIMEOUT_MS = 8000;
const MODEL_FILE_NAMES = ['model.bin', 'config.json'];
const PYTHON_FALLBACKS_WIN = ['python', 'py'];
const PYTHON_FALLBACKS_OTHER = ['python', 'python3'];

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function errorText(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}

function quoteCommand(command: string): string {
  return /\s/u.test(command) ? '"' + command + '"' : command;
}

/** 配置里的 Python > DSH_PET_PYTHON > PATH 里的 python。 */
export function pythonCommandFromSettings(
  settings: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = text(settings.pythonPath);
  if (configured !== '') return configured;
  const fromEnv = text(env.DSH_PET_PYTHON);
  if (fromEnv !== '') return fromEnv;
  return 'python';
}

export function pipInstallCommand(python: string): string {
  return quoteCommand(python) + ' -m pip install faster-whisper numpy';
}

function isModelDir(path: string): boolean {
  return MODEL_FILE_NAMES.some((name) => existsSync(join(path, name)));
}

function modelReport(asr: Record<string, unknown>, dataDir: string): AsrEnvReport['model'] {
  const selected = text(asr.localModel);
  const configuredRoot = text(asr.localRoot);
  const envRoot = text(process.env.DSH_PET_ASR_MODELS);
  const root = configuredRoot || envRoot || (dataDir !== '' ? join(dataDir, 'models') : '');

  if (selected !== '') {
    const candidate = isAbsolute(selected) ? selected : root !== '' ? join(root, selected) : selected;
    if (isModelDir(candidate)) return { ok: true, path: candidate };
    return {
      ok: false,
      path: candidate,
      error: '选中的模型目录里没有 model.bin 或 config.json',
    };
  }

  if (root === '') {
    return { ok: false, path: '', error: '还没选模型目录' };
  }
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = join(root, entry.name);
      if (isModelDir(candidate)) return { ok: true, path: candidate };
    }
  } catch (error) {
    return { ok: false, path: root, error: '模型目录读不了：' + errorText(error) };
  }
  return {
    ok: false,
    path: root,
    error: '这个目录下没有带 model.bin / config.json 的模型',
  };
}

function pythonCandidates(primary: string, platform: NodeJS.Platform): string[] {
  if (primary !== 'python') return [primary];
  return platform === 'win32' ? PYTHON_FALLBACKS_WIN.slice() : PYTHON_FALLBACKS_OTHER.slice();
}

/** 裸命令先问 where；只拿到 WindowsApps 商店别名时不 spawn，免得弹商店。 */
function resolveWindowsCommand(command: string): { command: string; error?: string } {
  try {
    const probe = spawnSync('where', [command], {
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });
    const paths = (probe.stdout || '')
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => line !== '');
    const usable = paths.find((path) => !/[\\/]WindowsApps[\\/]/iu.test(path));
    if (usable) return { command: usable };
    if (paths.length > 0) {
      return {
        command,
        error: 'Windows 商店的 ' + command + ' 别名不能当 Python 用（直接运行会弹商店）；请装 Python 或选 python.exe',
      };
    }
    return { command, error: '找不到 ' + command + '; 请选 python.exe，或把 Python 加进 PATH' };
  } catch (error) {
    return { command, error: errorText(error) };
  }
}

function defaultPythonRunner(command: string, args: string[], timeoutMs: number): PythonRunResult {
  try {
    let target = command;
    if (process.platform === 'win32' && !isAbsolute(command) && !/[\\/]/u.test(command)) {
      const resolved = resolveWindowsCommand(command);
      if (resolved.error) return { status: 1, stdout: '', stderr: '', error: resolved.error };
      target = resolved.command;
    }
    const result = spawnSync(target, args, {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
    });
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
      ...(result.error ? { error: result.error.message } : {}),
    };
  } catch (error) {
    return { status: null, stdout: '', stderr: '', error: errorText(error) };
  }
}

function missingModules(output: string): string[] {
  const missing: string[] = [];
  for (const name of ['faster_whisper', 'numpy']) {
    const pattern = new RegExp('No module named[^]*' + name, 'iu');
    if (pattern.test(output)) missing.push(name);
  }
  return missing;
}

/**
 * 探测顺序：先确认解释器真的能跑（打印版本），再 import 两个包，最后查模型。
 * Python 不可用时不再跑 import，避免把“解释器没起来”误报成“缺包”。
 */
export function probeAsrEnv(
  input: AsrProbeInput,
  run: PythonRunner = defaultPythonRunner,
): AsrEnvReport {
  const primary = text(input.python) || 'python';
  let chosen = primary;
  let version = '';
  let pythonError = '';
  let pythonOk = false;

  for (const candidate of pythonCandidates(primary, process.platform)) {
    const result = run(candidate, ['-c', 'import sys; print(sys.version.split()[0])'], PYTHON_TIMEOUT_MS);
    if (result.status === 0 && result.stdout.trim() !== '') {
      chosen = candidate;
      version = result.stdout.trim().split('\n').pop() ?? '';
      pythonOk = true;
      break;
    }
    if (result.error) pythonError = result.error;
    else {
      const detail = (result.stderr || result.stdout).trim();
      if (detail !== '') pythonError = detail;
    }
  }

  if (!pythonOk) {
    const command = chosen;
    return {
      ready: false,
      python: { ok: false, command, version: '', ...(pythonError ? { error: pythonError } : {}) },
      packages: { ok: false, missing: [], error: 'Python 不可用，先选对 python.exe' },
      model: modelReport(input.asr, input.dataDir),
      pipCommand: pipInstallCommand(command),
    };
  }

  const imports = run(chosen, ['-c', 'import faster_whisper, numpy'], PYTHON_TIMEOUT_MS);
  const importOutput = (imports.stderr || '') + '\n' + (imports.stdout || '');
  const missing = missingModules(importOutput);
  const packagesOk = imports.status === 0 && !imports.error;
  const model = modelReport(input.asr, input.dataDir);

  return {
    ready: pythonOk && packagesOk && model.ok,
    python: { ok: true, command: chosen, version },
    packages: packagesOk
      ? { ok: true, missing: [] }
      : {
          ok: false,
          missing,
          error: imports.error || (imports.stderr || imports.stdout || 'import faster_whisper / numpy 失败').trim(),
        },
    model,
    pipCommand: pipInstallCommand(chosen),
  };
}

/**
 * 首启是否要弹向导。
 * - 联网听写不需要本机 Python / 模型，只检查地址和模型名；旧逻辑先查 Python 会把纯联网用户也拦下。
 * - 本地听写必须 Python、两个包、模型目录三样都过；不再接受“路径存在”当已就绪。
 */
export function needsFirstRunSetup(
  settings: Record<string, unknown>,
  asr: Record<string, unknown>,
  dataDir: string,
  probe: AsrEnvProbe = probeAsrEnv,
): boolean {
  if (asr.mode === 'remote') {
    return !(text(asr.baseUrl) !== '' && text(asr.model) !== '');
  }
  return !probe({
    python: pythonCommandFromSettings(settings),
    asr,
    dataDir,
  }).ready;
}
