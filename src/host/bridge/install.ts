/**
 * 把安装包里带的桥插件装进 DSH（哥哥 11-02 方案 A：包里带插件 + 一键装）。
 *
 * 干什么：把 bridge-plugin 拷到 <dshHome>/plugins/body-of-fish-bridge，并在
 * profiles/desktop/package.json 里补 link: 依赖 + dsh.profile.bundles，最后补一个
 * node_modules 里的 junction（DSH 找不到这个链接会静默 skipped，插件页显示「未安装」）。
 *
 * 什么时候用：菜单里点「装桥插件进 DSH」那条（menu/actions 的 installBridgeToDsh）。
 * 什么时候别用：不要拿它装别的插件；不要在 DSH 正在写 profile 的时候并发调。
 *
 * 常见坑：① 源目录两个候选——打包后 resources/bridge-plugin，开发态 packaging/bridge-plugin；
 * ② node_modules 里已有同名**真实目录**时不能删，报冲突让用户自己清；
 * ③ link 指向错（旧路径）要 unlink 再重建，不能只跳过。
 */
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

/** 桥插件目录名（插件页里显示的名字也是它） */
export const BRIDGE_PLUGIN_NAME = 'body-of-fish-bridge';

export type InstallResult = { ok: boolean; message: string };

export type InstallDeps = {
  /** Electron 的 process.resourcesPath（独立版/插件版都有；开发态可能是空串） */
  resourcesPath?: string;
  /** 当前工作目录（开发态从仓库里找 packaging/bridge-plugin） */
  cwd: string;
  /** DSH 家目录（~/.dsh） */
  dshHome: string;
};

/** 建/修 profile/node_modules 里的 junction，回报做了什么（幂等） */
export function ensureBundleLink(dshHome: string): 'created' | 'kept' | 'fixed' | 'conflict' | 'failed' {
  const target = join(dshHome, 'plugins', BRIDGE_PLUGIN_NAME);
  const linkDir = join(dshHome, 'profiles', 'desktop', 'node_modules', BRIDGE_PLUGIN_NAME);
  let stat;
  try {
    stat = lstatSync(linkDir);
  } catch {
    try {
      mkdirSync(join(dshHome, 'profiles', 'desktop', 'node_modules'), { recursive: true });
      symlinkSync(target, linkDir, 'junction');
      return 'created';
    } catch {
      return 'failed';
    }
  }
  if (!stat.isSymbolicLink()) return 'conflict';
  try {
    if (realpathSync(linkDir).toLowerCase() === realpathSync(target).toLowerCase()) return 'kept';
    unlinkSync(linkDir);
    symlinkSync(target, linkDir, 'junction');
    return 'fixed';
  } catch {
    return 'failed';
  }
}

/** 找源目录：打包后的 resources 优先，开发态退回仓库里那份 */
function findSource(deps: InstallDeps): string | undefined {
  const candidates = [
    deps.resourcesPath !== undefined && deps.resourcesPath !== '' ? join(deps.resourcesPath, 'bridge-plugin') : '',
    join(deps.cwd, 'packaging', 'bridge-plugin'),
  ].filter((path) => path !== '');
  return candidates.find((path) => existsSync(join(path, 'package.json')));
}

/** 装（幂等）：已装过就覆盖拷，profile 里已有的项不重复写 */
export function installBridgeToDsh(deps: InstallDeps): InstallResult {
  const source = findSource(deps);
  if (source === undefined) return { ok: false, message: '安装包里没带桥插件（请用 0.4.0 的安装包装）' };
  const target = join(deps.dshHome, 'plugins', BRIDGE_PLUGIN_NAME);
  try {
    mkdirSync(target, { recursive: true });
    cpSync(source, target, { recursive: true, force: true });
    const profileFile = join(deps.dshHome, 'profiles', 'desktop', 'package.json');
    if (existsSync(profileFile)) {
      const raw = JSON.parse(readFileSync(profileFile, 'utf8')) as {
        dependencies?: Record<string, string>;
        dsh?: { profile?: { bundles?: string[] } };
      };
      const depsMap = raw.dependencies ?? {};
      depsMap[BRIDGE_PLUGIN_NAME] = 'link:' + target.split('\\').join('/');
      raw.dependencies = depsMap;
      const profile = raw.dsh?.profile ?? {};
      const bundles = Array.isArray(profile.bundles) ? profile.bundles : [];
      if (!bundles.includes(BRIDGE_PLUGIN_NAME)) bundles.push(BRIDGE_PLUGIN_NAME);
      profile.bundles = bundles;
      raw.dsh = { ...(raw.dsh ?? {}), profile };
      writeFileSync(profileFile, JSON.stringify(raw, null, 2) + '\n', 'utf8');
    }
    const link = ensureBundleLink(deps.dshHome);
    if (link === 'failed') {
      return { ok: true, message: '桥插件装进 DSH 了，但 node_modules 链接没建成：重启 DSH 后插件页可能仍显示「未安装」，需要手动补链接' };
    }
    if (link === 'conflict') {
      return { ok: true, message: '桥插件装进 DSH 了，但 node_modules 里已有同名真实目录挡着：插件页可能仍显示「未安装」，请先清掉它' };
    }
    return { ok: true, message: '桥插件装进 DSH 了（已建链接）：重启 DSH 后生效' };
  } catch (error) {
    return { ok: false, message: '装插件失败：' + (error instanceof Error ? error.message : String(error)) };
  }
}
