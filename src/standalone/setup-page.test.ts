import assert from 'node:assert/strict';
import { test } from 'node:test';

import { setupScript } from './setup-page.ts';

type Listener = () => void;

class FakeOption {
  text: string;
  value: string;

  constructor(text: string, value?: string) {
    this.text = text;
    this.value = value ?? text;
  }
}

class FakeElement {
  value = '';
  className = '';
  hidden = false;
  src = '';
  children: FakeOption[] = [];
  private text = '';
  private listeners = new Map<string, Listener[]>();

  readonly id: string;

  constructor(id: string) {
    this.id = id;
  }

  get textContent(): string {
    return this.text;
  }

  set textContent(value: string) {
    this.text = String(value);
    if (this.id === 'asrModel') this.children = [];
  }

  append(child: FakeOption): void {
    this.children.push(child);
    if (this.id === 'asrModel' && !this.value) this.value = child.value;
  }

  addEventListener(event: string, listener: Listener): void {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
  }

  click(): void {
    for (const listener of this.listeners.get('click') ?? []) listener();
  }

  play(): Promise<void> {
    return Promise.resolve();
  }
}

class FakeDocument {
  private readonly elements = new Map<string, FakeElement>();

  constructor(ids: string[]) {
    for (const id of ids) this.elements.set(id, new FakeElement(id));
  }

  getElementById(id: string): FakeElement {
    const element = this.elements.get(id);
    if (!element) throw new Error('missing element: ' + id);
    return element;
  }

  get(id: string): FakeElement {
    return this.getElementById(id);
  }
}

interface EnvReport {
  ready: boolean;
  python: { ok: boolean; version?: string; command?: string; error?: string };
  packages: { ok: boolean; missing?: string[]; error?: string };
  model: { ok: boolean; path?: string; error?: string };
  pipCommand?: string;
}

interface FetchInit {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

interface FakeResponse {
  ok: true;
  status: 200;
  json: () => Promise<unknown>;
}

function json(data: unknown): FakeResponse {
  return { ok: true, status: 200, json: async () => data };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  await new Promise<void>((resolve) => setImmediate(resolve));
}

function boot(env: EnvReport, failEnv = false) {
  const doc = new FakeDocument([
    'env-check', 'env-python', 'env-packages', 'env-model', 'env-help', 'env-pip',
    'copy-pip', 'pythonPath', 'pick-python', 'asrRoot', 'pick-root', 'scan',
    'asrModel', 'scan-state', 'test', 'save', 'skip', 'status', 'hear', 'transcript',
  ]);
  const state = { settingsPosts: 0, settingsBody: '', reloads: 0, closed: 0, envChecks: 0 };
  const fetchImpl = async (url: string, init?: FetchInit): Promise<FakeResponse> => {
    const path = String(url);
    if (path.includes('/standalone-pet/settings')) {
      if (init?.method === 'POST') {
        state.settingsPosts += 1;
        state.settingsBody = String(init.body);
        return json({ ok: true });
      }
      return json({ revision: 'r1', pythonPath: 'C:/Python312/python.exe', asrLocalRoot: 'C:/models', asrLocalModel: 'small' });
    }
    if (path.includes('/standalone-pet/asr-models')) return json({ models: [{ name: 'small' }] });
    if (path.includes('/standalone-pet/asr-env')) {
      state.envChecks += 1;
      if (failEnv) throw new Error('env down');
      return json(env);
    }
    if (path.includes('/dsh-pet-7340/reload')) {
      state.reloads += 1;
      return json({});
    }
    throw new Error('unexpected fetch: ' + path);
  };
  const location = { hash: '#token=test-token', pathname: '/standalone-pet/setup', search: '' };
  const history = { replaceState: () => undefined };
  const windowObj = { petSetup: { close: () => { state.closed += 1; } } };
  const navigatorObj = { clipboard: { writeText: async () => undefined } };
  const run = new Function(
    'document', 'location', 'history', 'fetch', 'window', 'navigator', 'Option',
    setupScript,
  );
  run(doc, location, history, fetchImpl, windowObj, navigatorObj, FakeOption);
  return { doc, state };
}

const READY: EnvReport = {
  ready: true,
  python: { ok: true, version: '3.12.0', command: 'python' },
  packages: { ok: true },
  model: { ok: true, path: 'C:/models/small' },
  pipCommand: 'python -m pip install faster-whisper numpy',
};

const NOT_READY: EnvReport = {
  ...READY,
  ready: false,
  packages: { ok: false, missing: ['faster_whisper'] },
};

test('首次向导：环境不过时第一次保存只提示，第二次才写配置', async () => {
  const { doc, state } = boot(NOT_READY);
  await flush();
  doc.get('save').click();
  await flush();
  assert.equal(state.settingsPosts, 0);
  assert.equal(doc.get('save').textContent, '仍然保存（环境未通过）');
  assert.match(doc.get('status').textContent, /环境检查没过/u);

  doc.get('save').click();
  await flush();
  assert.equal(state.settingsPosts, 1);
  const body = JSON.parse(state.settingsBody) as Record<string, unknown>;
  assert.equal(body.pythonPath, 'C:/Python312/python.exe');
  assert.equal(body.asrLocalRoot, 'C:/models');
  assert.equal(body.asrLocalModel, 'small');
  assert.equal(body.baseRevision, 'r1');
  assert.equal(state.reloads, 1);
  assert.equal(state.closed, 1);
});

test('首次向导：环境通过时一次保存并重开', async () => {
  const { doc, state } = boot(READY);
  await flush();
  doc.get('save').click();
  await flush();
  assert.equal(state.settingsPosts, 1);
  assert.equal(state.reloads, 1);
  assert.equal(state.closed, 1);
});

test('首次向导：环境检查请求失败时不写配置', async () => {
  const { doc, state } = boot(READY, true);
  await flush();
  doc.get('save').click();
  await flush();
  assert.equal(state.settingsPosts, 0);
  assert.match(doc.get('status').textContent, /环境检查没完成/u);
  assert.equal(doc.get('env-help').hidden, false);
});
