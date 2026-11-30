import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createHelperLauncher, type HelperHandle, type HelperLauncherDeps } from './launch';

function harness(overrides: Partial<HelperLauncherDeps> = {}) {
  const spawned: Array<{ env: Record<string, string>; electronPath: string | undefined }> = [];
  const events: string[] = [];
  const warns: string[] = [];
  let port = 3080;
  let pets = true;
  let display = true;
  let electron: string | undefined = 'C:/electron.exe';
  let startThrows = false;
  const handles: HelperHandle[] = [];
  const deps: HelperLauncherDeps = {
    hasAnyPet: () => pets,
    port: () => port,
    siteUrl: (origin) => origin + '/?token=t',
    configUrl: (origin) => origin + '/dsh-pet-7340/config',
    openTarget: () => 'site',
    pets: () => [{ id: 'main', size: 128 }],
    trayEnv: () => ({ DSH_PET_TRAY_SETTINGS: 'settings' }),
    bridge: async (req) => ({ id: req.id, status: 200, contentType: 'application/json', body: '{}' }),
    spawn: (spawnedInit) => {
      spawned.push({ env: spawnedInit.env, electronPath: spawnedInit.electronPath });
      const handle: HelperHandle = {
        start: () => {
          events.push('start');
          if (startThrows) throw new Error('炸了');
        },
        stop: (reason) => {
          events.push('stop:' + (reason ?? ''));
        },
        stopAndWait: async (reason) => {
          events.push('stopAndWait:' + reason);
        },
      };
      handles.push(handle);
      return handle;
    },
    logger: {
      info: (message) => events.push('info:' + message.slice(0, 20)),
      warn: (message) => warns.push(message),
    },
    hasDisplay: () => display,
    resolveElectron: () => electron,
    ensureElectron: async () => electron,
    defaultElectronExe: () => 'C:/landing/electron.exe',
    refreshDesktop: () => events.push('refresh'),
    retryDelayMs: 5,
    ...overrides,
  };
  const launcher = createHelperLauncher(deps);
  return {
    launcher,
    spawned,
    events,
    warns,
    handles,
    setPort: (next: number) => {
      port = next;
    },
    setPets: (next: boolean) => {
      pets = next;
    },
    setDisplay: (next: boolean) => {
      display = next;
    },
    setElectron: (next: string | undefined) => {
      electron = next;
    },
    setStartThrows: (next: boolean) => {
      startThrows = next;
    },
  };
}

test('一只宠物都没有：不起壳', () => {
  const h = harness();
  h.setPets(false);
  h.launcher.start();
  assert.equal(h.spawned.length, 0);
  assert.equal(h.launcher.running(), false);
});

test('拉起时把地址、形态、宠物列表、托盘变量都塞进环境', () => {
  const h = harness();
  h.launcher.start();
  assert.equal(h.spawned.length, 1);
  const env = h.spawned[0]!.env;
  assert.equal(env.DSH_PET_CONFIG_URL, 'http://127.0.0.1:3080/dsh-pet-7340/config');
  assert.equal(env.DSH_PET_SITE_URL, 'http://127.0.0.1:3080/?token=t');
  assert.equal(env.DSH_PET_OPEN_TARGET, 'site');
  assert.equal(env.DSH_PET_SCALE, '1');
  assert.equal(env.DSH_PET_BRIDGE, '1');
  assert.equal(env.DSH_PET_PETS, JSON.stringify([{ id: 'main', size: 128 }]));
  assert.equal(env.DSH_PET_TRAY_SETTINGS, 'settings');
  assert.equal(h.spawned[0]!.electronPath, 'C:/electron.exe');
  assert.equal(h.launcher.running(), true);
  assert.ok(h.events.includes('start'));
});

test('端口还没就绪：到点自己重试，就绪后只起一次', async () => {
  const h = harness();
  h.setPort(0);
  h.launcher.start();
  assert.equal(h.spawned.length, 0);
  h.setPort(3080);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.spawned.length, 1);
  h.launcher.launch('C:/electron.exe');
  assert.equal(h.spawned.length, 1, '已经在跑就别再造一个');
});

test('没有图形环境：不探测、不下载，警告只打一次', () => {
  const h = harness();
  h.setDisplay(false);
  h.launcher.start();
  h.launcher.start();
  assert.equal(h.spawned.length, 0);
  assert.equal(h.warns.filter((w) => w.includes('图形显示环境')).length, 1);
});

test('Electron 丢了：先下载再拉起', async () => {
  const h = harness();
  h.setElectron('C:/downloaded/electron.exe');
  const before = h.launcher.running();
  assert.equal(before, false);
  h.launcher.start();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(h.spawned.length, 1);
  assert.equal(h.spawned[0]!.electronPath, 'C:/downloaded/electron.exe');
});

test('壳起不来：不留半个壳，留一句警告', () => {
  const h = harness();
  h.setStartThrows(true);
  h.launcher.start();
  assert.equal(h.launcher.running(), false);
  assert.ok(h.warns.some((w) => w.includes('start failed')));
});

test('停：撤掉重试定时器并停掉壳', async () => {
  const h = harness();
  h.setPort(0);
  h.launcher.start();
  h.launcher.stop('dsh-host-stop');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(h.spawned.length, 0, '停了以后重试不该再起');
});

test('停并等：先叫停旧的、再起新的（sync）', async () => {
  const h = harness();
  h.launcher.start();
  await h.launcher.sync();
  const started = 'info:dsh-pet desktop help';
  assert.deepEqual(h.events, ['start', started, 'refresh', 'stopAndWait:desktop-config-change', 'start', started]);
  assert.equal(h.spawned.length, 2);
});

test('shutdown 之后不再拉起新壳', () => {
  const h = harness();
  h.launcher.dispose('dsh-host-stop');
  h.launcher.start();
  assert.equal(h.spawned.length, 0);
  assert.equal(h.launcher.running(), false);
});
