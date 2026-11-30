/**
 * 可扩展性冒烟探针：一个不接真实用户功能的可选 say 来源。
 *
 * 开关：进程环境变量 DSH_PET_FEATURE_PROBE=1。默认关，避免生产里多一条路由。
 * 它能证明：功能目录 + 一行注册就能拿到生命周期、自己的 HTTP 路由、写 say 的入口、
 * 可持久化的设置 schema 和右键菜单项。
 * 关掉/卸载后 setup 返回的清理函数会撤掉定时器，handleRoute 也不再认领。
 */
import type { FeatureSpec } from './registry';

const TICK_SEC = 60;

function enabledByEnv(): boolean {
  return process.env.DSH_PET_FEATURE_PROBE === '1';
}

function json(status: number, obj: unknown): { kind: 'json'; status: number; obj: unknown } {
  return { kind: 'json', status, obj };
}

function readText(body: string | undefined): string {
  if (body === undefined || body.trim() === '') return '';
  try {
    const parsed = JSON.parse(body) as { text?: unknown };
    return typeof parsed.text === 'string' ? parsed.text : '';
  } catch {
    return '';
  }
}

export const probeFeature: FeatureSpec = {
  id: 'probe',
  title: '扩展冒烟探针',
  enabled: enabledByEnv,
  settings: [
    {
      key: 'intervalSec',
      title: '心跳间隔（秒）',
      kind: 'number',
      default: TICK_SEC,
      min: 10,
      max: 3600,
    },
  ],
  menu: [
    {
      label: '探针：现在响一下',
      run: (ctx) => {
        const sec = Number(ctx.settings.get('intervalSec') ?? TICK_SEC);
        ctx.trace.record({ kind: 'feature.tick', path: 'feature.probe.manual' });
        ctx.say('main', '探针在这儿：每 ' + sec + ' 秒跳一次。', 'feature.probe.manual');
        return '探针：响了';
      },
    },
  ],
  routes: [
    {
      rest: 'features/probe',
      methods: ['GET'],
      handle: () => json(200, { ok: true, feature: 'probe', running: true }),
    },
    {
      rest: 'features/probe/say',
      methods: ['POST'],
      handle: (ctx, feature) => {
        const text = readText(ctx.body).trim();
        if (text === '') return json(400, { ok: false, error: 'text required' });
        if (text.length > 200) return json(400, { ok: false, error: 'text too long' });
        const petId = ctx.url.searchParams.get('pet') ?? 'main';
        feature.say(petId, text, 'feature.probe');
        return json(200, { ok: true, petId, chars: text.length });
      },
    },
  ],
  setup(ctx) {
    // 一个真实的长生命周期资源：卸载时必须清掉，否则重载会叠加。
    // 用 setTimeout 自续而不是 setInterval：设置里改了间隔，下一拍就按新值走。
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const arm = (): void => {
      if (disposed) return;
      const raw = Number(ctx.settings.get('intervalSec') ?? TICK_SEC);
      const sec = Number.isFinite(raw) && raw >= 10 && raw <= 3600 ? raw : TICK_SEC;
      timer = setTimeout(() => {
        ctx.trace.record({ kind: 'feature.tick', path: 'feature.probe' });
        arm();
      }, sec * 1000);
      timer.unref?.();
    };
    arm();
    return () => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  },
};
