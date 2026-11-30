/**
 * 功能注册表（最小版）：让“加一个可选功能”只动功能文件 + 一行注册。
 *
 * 干什么：显式登记功能；功能用 setup 返回自己的清理函数，用 routes 声明自己的 HTTP 路由，
 *          用 settings 声明可调参数，用 menu 声明右键菜单项。
 *          宿主只在启动时 startAll()、卸载时 disposeAll()，不按目录扫描、不做热重载。
 * 什么时候用：可选功能、旁挂叶子、以后要能整块摘掉的东西。
 * 什么时候别用：核心说话/看/听链路不要塞进来——那些仍然走各自的模块和显式接线。
 * 常见坑：
 *  - 注册重复 id 直接抛错，不静默覆盖；
 *  - setup 抛错只记 trace、不让整个宿主起不来；但该功能会保持“没在跑”；
 *  - dispose 必须幂等；功能自己的 timer / listener / 子进程都在这里收干净；
 *  - 设置值只认 schema 里声明过的 key，越界/类型不对整批拒绝，不写半个进去。
 */
import type { TraceStore } from '../core/trace';
import type { RouteContext } from '../routes/dispatch';
import type { RouteResult } from '../routes/types';

export type FeatureSettingValue = boolean | number | string;

/** 一个可调参数：类型 + 默认值 + 边界。没有 min/max 的数字也允许，但必须有限。 */
export interface FeatureSettingField {
  key: string;
  title: string;
  kind: 'boolean' | 'number' | 'text';
  default: FeatureSettingValue;
  /** 数字下界（含） */
  min?: number;
  /** 数字上界（含） */
  max?: number;
  /** 文本最大长度（按 Unicode 码点算，不按 UTF-16 单元） */
  maxChars?: number;
}

export interface FeatureSettingsView {
  fields: readonly FeatureSettingField[];
  values: Readonly<Record<string, FeatureSettingValue>>;
}

/** 功能自己读写的设置入口；写失败会抛错（调用方自己决定怎么报）。 */
export interface FeatureSettings {
  all(): Readonly<Record<string, FeatureSettingValue>>;
  get(key: string): FeatureSettingValue | undefined;
  set(key: string, value: FeatureSettingValue): void;
}

export interface FeatureContext {
  trace: TraceStore;
  /** 功能写气泡的唯一入口；path 进 trace，方便区分来源 */
  say(petId: string, text: string, path: string): void;
  settings: FeatureSettings;
}

export type FeatureDispose = () => void;

export interface FeatureRoute {
  /** 前缀之后的 rest，精确匹配（如 features/probe） */
  rest: string;
  methods?: readonly string[];
  handle(ctx: RouteContext, feature: FeatureContext): RouteResult | Promise<RouteResult | undefined> | undefined;
}

export interface FeatureMenuItem {
  /** 短标签；宿主统一加“功能 · ”前缀，避免和内置菜单重名 */
  label: string;
  /** 返回一句反馈（会冒泡），或 undefined 表示自己处理过了 */
  run(
    ctx: FeatureContext,
    settings: Readonly<Record<string, FeatureSettingValue>>,
  ): string | void | Promise<string | void>;
}

export interface FeatureSpec {
  id: string;
  title: string;
  /** 不写 = 开。函数形式每次启动时求值，便于用环境变量/配置做开关。 */
  enabled?: boolean | (() => boolean);
  setup(ctx: FeatureContext): FeatureDispose | void;
  routes?: readonly FeatureRoute[];
  settings?: readonly FeatureSettingField[];
  menu?: readonly FeatureMenuItem[];
}

export interface FeatureStatus {
  id: string;
  title: string;
  enabled: boolean;
  running: boolean;
  routes: string[];
  /** 只有声明了 settings 的功能才有 */
  settings?: FeatureSettingsView;
  /** 只有声明了 menu 的功能才有（完整标签） */
  menu?: string[];
}

/** 设置持久化端口：宿主注入文件存储，测试可省略（退化成内存）。 */
export interface FeatureSettingsStore {
  read(id: string): Readonly<Record<string, FeatureSettingValue>>;
  write(id: string, values: Readonly<Record<string, FeatureSettingValue>>): void;
}

export interface FeatureHost {
  register(spec: FeatureSpec): void;
  start(id: string): boolean;
  stop(id: string): boolean;
  startAll(): void;
  disposeAll(): void;
  list(): FeatureStatus[];
  /** 某个功能的 schema + 当前值；没注册过返回 undefined */
  settingsOf(id: string): FeatureSettingsView | undefined;
  /** 校验并写入一批值；任何一项非法都整批拒绝 */
  setSettings(
    id: string,
    patch: Readonly<Record<string, unknown>>,
  ): { ok: true; settings: FeatureSettingsView } | { ok: false; error: string; errors: Record<string, string> };
  /** 正在跑的功能菜单（完整标签，按注册顺序） */
  menuLabels(): string[];
  /** 认领一个功能菜单标签；不认识/功能没跑返回 undefined */
  runMenu(label: string): Promise<{ ok: boolean; message: string } | undefined>;
  handleRoute(ctx: RouteContext): Promise<RouteResult | undefined>;
}

export interface FeatureHostOptions {
  trace: TraceStore;
  say(petId: string, text: string, path: string): void;
  log?(line: string): void;
  settings?: FeatureSettingsStore;
}

function isEnabled(spec: FeatureSpec): boolean {
  if (typeof spec.enabled === 'function') return spec.enabled();
  return spec.enabled ?? true;
}

const NOOP: FeatureDispose = () => {};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 一个字段的值是否合法；返回错误文案，合法返回 null。 */
function fieldError(field: FeatureSettingField, value: unknown): string | null {
  if (field.kind === 'boolean') {
    return typeof value === 'boolean' ? null : '要布尔值';
  }
  if (field.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '要有限数字';
    if (field.min !== undefined && value < field.min) return '不能小于 ' + field.min;
    if (field.max !== undefined && value > field.max) return '不能大于 ' + field.max;
    return null;
  }
  if (typeof value !== 'string') return '要文本';
  if (field.maxChars !== undefined && Array.from(value).length > field.maxChars) {
    return '不能超过 ' + field.maxChars + ' 字';
  }
  return null;
}

/** 默认值也走一遍校验：schema 自己写错时启动就能发现，而不是等用户点开设置。 */
function assertField(field: FeatureSettingField): void {
  const bad = fieldError(field, field.default);
  if (bad !== null) throw new Error('feature 设置 ' + field.key + ' 的默认值不合法：' + bad);
}

function defaultsOf(fields: readonly FeatureSettingField[]): Record<string, FeatureSettingValue> {
  const out: Record<string, FeatureSettingValue> = {};
  for (const field of fields) out[field.key] = field.default;
  return out;
}

/** 已存值只覆盖合法且声明过的 key；坏值/未知 key 静默回默认（文件可能是手改的）。 */
function mergeStored(
  fields: readonly FeatureSettingField[],
  stored: Readonly<Record<string, unknown>> | undefined,
): Record<string, FeatureSettingValue> {
  const out = defaultsOf(fields);
  if (stored === undefined) return out;
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(stored, field.key)) continue;
    const value = stored[field.key];
    if (fieldError(field, value) === null) out[field.key] = value as FeatureSettingValue;
  }
  return out;
}

function menuLabelOf(item: FeatureMenuItem): string {
  return '功能 · ' + item.label;
}

function json(status: number, obj: unknown): RouteResult {
  return { kind: 'json', status, obj };
}

function readPair(body: string | undefined): Record<string, unknown> | null {
  if (body === undefined || body.trim() === '') return null;
  try {
    const parsed: unknown = JSON.parse(body);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function createFeatureHost(options: FeatureHostOptions): FeatureHost {
  const specs = new Map<string, FeatureSpec>();
  const running = new Map<string, FeatureDispose>();
  const contexts = new Map<string, FeatureContext>();
  /** 文件存储不可用时至少本次进程内一致（测试默认走这里） */
  const memory = new Map<string, Record<string, FeatureSettingValue>>();
  const log = options.log ?? ((line: string) => console.warn('[dsh-pet] ' + line));

  const storedOf = (id: string): Readonly<Record<string, unknown>> => {
    if (options.settings !== undefined) return options.settings.read(id);
    const hit = memory.get(id);
    return hit === undefined ? {} : hit;
  };

  const viewOf = (spec: FeatureSpec): FeatureSettingsView => ({
    fields: spec.settings ?? [],
    values: mergeStored(spec.settings ?? [], storedOf(spec.id)),
  });

  const writeStored = (id: string, values: Record<string, FeatureSettingValue>): void => {
    if (options.settings !== undefined) {
      options.settings.write(id, values);
      return;
    }
    memory.set(id, { ...values });
  };

  const settingsFor = (spec: FeatureSpec): FeatureSettings => {
    const descriptor = {
      all: () => viewOf(spec).values,
      get(key: string) {
        return viewOf(spec).values[key];
      },
      set(key: string, value: FeatureSettingValue) {
        const result = api.setSettings(spec.id, { [key]: value });
        if (!result.ok) {
          throw new Error(result.errors[key] ?? result.error);
        }
      },
    };
    return descriptor;
  };

  const contextFor = (spec: FeatureSpec): FeatureContext => ({
    trace: options.trace,
    say: (petId, text, path) => options.say(petId, text, path),
    settings: settingsFor(spec),
  });

  const start = (id: string): boolean => {
    const spec = specs.get(id);
    if (spec === undefined || running.has(id) || !isEnabled(spec)) return false;
    let dispose: FeatureDispose = NOOP;
    const featureCtx = contextFor(spec);
    try {
      dispose = spec.setup(featureCtx) ?? NOOP;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.trace.record({ kind: 'feature.error', path: 'feature.' + id, chars: message.length });
      log('feature ' + id + ' setup 失败：' + message);
      return false;
    }
    running.set(id, dispose);
    contexts.set(id, featureCtx);
    options.trace.record({ kind: 'feature.start', path: 'feature.' + id });
    return true;
  };

  const stop = (id: string): boolean => {
    const dispose = running.get(id);
    if (dispose === undefined) return false;
    running.delete(id);
    contexts.delete(id);
    try {
      dispose();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      options.trace.record({ kind: 'feature.error', path: 'feature.' + id + '.dispose', chars: message.length });
      log('feature ' + id + ' dispose 失败：' + message);
    }
    options.trace.record({ kind: 'feature.stop', path: 'feature.' + id });
    return true;
  };

  const api: FeatureHost = {
    register(spec) {
      if (spec.id.trim() === '') throw new Error('feature id 不能为空');
      if (specs.has(spec.id)) throw new Error('feature 已注册：' + spec.id);
      const keys = new Set<string>();
      for (const field of spec.settings ?? []) {
        if (keys.has(field.key)) throw new Error('feature ' + spec.id + ' 设置 key 重复：' + field.key);
        keys.add(field.key);
        assertField(field);
      }
      const labels = new Set<string>();
      for (const item of spec.menu ?? []) {
        const label = menuLabelOf(item);
        if (labels.has(label)) throw new Error('feature ' + spec.id + ' 菜单标签重复：' + label);
        labels.add(label);
      }
      specs.set(spec.id, spec);
    },

    start,

    stop,

    startAll() {
      for (const spec of specs.values()) start(spec.id);
    },

    disposeAll() {
      // 后注册的先收，跟栈一样；这样依赖别人的功能先走。
      for (const id of [...running.keys()].reverse()) stop(id);
    },

    list() {
      return [...specs.values()].map((spec) => {
        const status: FeatureStatus = {
          id: spec.id,
          title: spec.title,
          enabled: isEnabled(spec),
          running: running.has(spec.id),
          routes: (spec.routes ?? []).map((route) => route.rest),
        };
        if (spec.settings !== undefined && spec.settings.length > 0) status.settings = viewOf(spec);
        if (spec.menu !== undefined && spec.menu.length > 0) status.menu = spec.menu.map(menuLabelOf);
        return status;
      });
    },

    settingsOf(id) {
      const spec = specs.get(id);
      return spec === undefined ? undefined : viewOf(spec);
    },

    setSettings(id, patch) {
      const spec = specs.get(id);
      if (spec === undefined) return { ok: false, error: '没这个功能', errors: {} };
      const fields = new Map((spec.settings ?? []).map((field) => [field.key, field]));
      const current = mergeStored(spec.settings ?? [], storedOf(id));
      const next = { ...current };
      const errors: Record<string, string> = {};
      for (const [key, value] of Object.entries(patch)) {
        const field = fields.get(key);
        if (field === undefined) {
          errors[key] = '没这个设置项';
          continue;
        }
        const bad = fieldError(field, value);
        if (bad !== null) {
          errors[key] = bad;
          continue;
        }
        next[key] = value as FeatureSettingValue;
      }
      if (Object.keys(errors).length > 0) {
        return { ok: false, error: '设置有不合法的值', errors };
      }
      writeStored(id, next);
      options.trace.record({ kind: 'feature.settings', path: 'feature.' + id, chars: Object.keys(patch).length });
      return { ok: true, settings: { fields: spec.settings ?? [], values: next } };
    },

    menuLabels() {
      const labels: string[] = [];
      for (const spec of specs.values()) {
        if (!running.has(spec.id)) continue;
        for (const item of spec.menu ?? []) labels.push(menuLabelOf(item));
      }
      return labels;
    },

    async runMenu(label) {
      for (const spec of specs.values()) {
        if (!running.has(spec.id)) continue;
        const item = (spec.menu ?? []).find((candidate) => menuLabelOf(candidate) === label);
        if (item === undefined) continue;
        const featureCtx = contexts.get(spec.id) ?? contextFor(spec);
        try {
          const message = await item.run(featureCtx, viewOf(spec).values);
          options.trace.record({ kind: 'feature.menu', path: 'feature.' + spec.id, chars: label.length });
          return { ok: true, message: typeof message === 'string' ? message : spec.title + '：好了' };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          options.trace.record({ kind: 'feature.error', path: 'feature.' + spec.id + '.menu', chars: message.length });
          return { ok: false, message };
        }
      }
      return undefined;
    },

    async handleRoute(routeCtx) {
      // 先让功能自己的精确路由认领（features/probe 等）
      for (const spec of specs.values()) {
        if (!running.has(spec.id)) continue;
        for (const route of spec.routes ?? []) {
          if (route.rest !== routeCtx.rest) continue;
          if (route.methods !== undefined && !route.methods.includes(routeCtx.method)) continue;
          return route.handle(routeCtx, contexts.get(spec.id) ?? contextFor(spec));
        }
      }

      // 通用设置路由：GET features / GET|POST features/<id>/settings
      if (routeCtx.rest === 'features') {
        if (routeCtx.method !== 'GET') return json(405, { ok: false, error: 'method not allowed' });
        return json(200, { ok: true, features: api.list(), menu: api.menuLabels() });
      }
      const match = /^features\/([^/]+)\/settings$/u.exec(routeCtx.rest);
      if (match === null) return undefined;
      const id = decodeURIComponent(match[1] ?? '');
      const spec = specs.get(id);
      if (spec === undefined) return json(404, { ok: false, error: 'unknown feature' });
      if (routeCtx.method === 'GET') {
        return json(200, { ok: true, id, settings: viewOf(spec) });
      }
      if (routeCtx.method !== 'POST') return json(405, { ok: false, error: 'method not allowed' });
      const patch = readPair(routeCtx.body);
      if (patch === null) return json(400, { ok: false, error: 'body 要是 JSON 对象' });
      const result = api.setSettings(id, patch);
      if (!result.ok) return json(400, result);
      return json(200, { ok: true, id, settings: result.settings });
    },
  };

  return api;
}
