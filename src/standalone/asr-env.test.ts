import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';

import {
  needsFirstRunSetup,
  pipInstallCommand,
  probeAsrEnv,
  pythonCommandFromSettings,
  type AsrEnvReport,
  type PythonRunner,
} from './asr-env.ts';

function modelRoot(): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'pet-asr-env-'));
  const model = join(root, 'small');
  mkdirSync(model, { recursive: true });
  writeFileSync(join(model, 'model.bin'), 'x');
  writeFileSync(join(model, 'config.json'), '{}');
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function runner(imports: 'ok' | 'missing' | 'python-broken'): PythonRunner {
  return (_command, args) => {
    const isImport = args.length > 1 && args[1] === 'import faster_whisper, numpy';
    if (!isImport) {
      if (imports === 'python-broken') return { status: 1, stdout: '', stderr: '不是 Python' };
      return { status: 0, stdout: '3.12.0\n', stderr: '' };
    }
    if (imports === 'missing') {
      return { status: 1, stdout: '', stderr: "ModuleNotFoundError: No module named 'faster_whisper'" };
    }
    return { status: 0, stdout: '', stderr: '' };
  };
}

test('asr env: Python + packages + model all pass', () => {
  const { root, cleanup } = modelRoot();
  try {
    const report = probeAsrEnv(
      { python: 'C:\\Python312\\python.exe', asr: { localRoot: root, localModel: 'small' }, dataDir: root },
      runner('ok'),
    );
    assert.equal(report.ready, true);
    assert.equal(report.python.ok, true);
    assert.equal(report.python.version, '3.12.0');
    assert.equal(report.packages.ok, true);
    assert.equal(report.model.ok, true);
    assert.match(report.model.path, /small$/u);
  } finally {
    cleanup();
  }
});

test('asr env: missing faster_whisper is not ready and gives pip command', () => {
  const { root, cleanup } = modelRoot();
  try {
    const report = probeAsrEnv(
      { python: 'python', asr: { localRoot: root, localModel: 'small' }, dataDir: root },
      runner('missing'),
    );
    assert.equal(report.ready, false);
    assert.equal(report.python.ok, true);
    assert.equal(report.packages.ok, false);
    assert.deepEqual(report.packages.missing, ['faster_whisper']);
    assert.equal(report.pipCommand, pipInstallCommand('python'));
  } finally {
    cleanup();
  }
});

test('asr env: broken Python is reported without pretending packages are missing', () => {
  const { root, cleanup } = modelRoot();
  try {
    const report = probeAsrEnv(
      { python: 'C:\\bad\\python.exe', asr: { localRoot: root, localModel: 'small' }, dataDir: root },
      runner('python-broken'),
    );
    assert.equal(report.ready, false);
    assert.equal(report.python.ok, false);
    assert.equal(report.packages.ok, false);
    assert.deepEqual(report.packages.missing, []);
    assert.match(report.packages.error ?? '', /Python 不可用/u);
  } finally {
    cleanup();
  }
});

test('asr env: a broken selected model does not fall back to another model in the root', () => {
  const { root, cleanup } = modelRoot();
  try {
    const report = probeAsrEnv(
      { python: 'C:\\Python312\\python.exe', asr: { localRoot: root, localModel: 'missing-model' }, dataDir: root },
      runner('ok'),
    );
    assert.equal(report.ready, false);
    assert.equal(report.model.ok, false);
    assert.match(report.model.error ?? '', /没有 model.bin/u);
  } finally {
    cleanup();
  }
});

test('first-run setup: remote ASR needs address and model, not local Python', () => {
  const report: AsrEnvReport = {
    ready: false,
    python: { ok: false, command: 'python', version: '', error: 'not installed' },
    packages: { ok: false, missing: [], error: 'not installed' },
    model: { ok: false, path: '', error: 'not installed' },
    pipCommand: 'python -m pip install faster-whisper numpy',
  };
  const probe = () => report;
  assert.equal(
    needsFirstRunSetup({}, { mode: 'remote', baseUrl: 'https://api.example/v1', model: 'whisper-1' }, '', probe),
    false,
  );
  assert.equal(needsFirstRunSetup({}, { mode: 'remote', baseUrl: '', model: 'whisper-1' }, '', probe), true);
  assert.equal(needsFirstRunSetup({}, { mode: 'local', localRoot: '/x', localModel: 'small' }, '', probe), true);
});

test('first-run setup: Python path precedence is settings, env, then python', () => {
  assert.equal(pythonCommandFromSettings({ pythonPath: 'C:\\Python312\\python.exe' }, { DSH_PET_PYTHON: 'C:\\env\\python.exe' }), 'C:\\Python312\\python.exe');
  assert.equal(pythonCommandFromSettings({}, { DSH_PET_PYTHON: 'C:\\env\\python.exe' }), 'C:\\env\\python.exe');
  assert.equal(pythonCommandFromSettings({}, {}), 'python');
});
