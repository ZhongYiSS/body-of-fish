import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { BRIDGE_PLUGIN_NAME, ensureBundleLink, installBridgeToDsh } from './install';

const roots: string[] = [];

/** 造一套「安装包 resources + DSH 家目录」 */
function sandbox(options: { withSource?: boolean; withProfile?: boolean } = {}): { resources: string; dshHome: string; cwd: string } {
  const root = mkdtempSync(join(tmpdir(), 'pet-bridge-'));
  roots.push(root);
  const resources = join(root, 'resources');
  const dshHome = join(root, 'dsh');
  const cwd = join(root, 'cwd');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(dshHome, { recursive: true });
  if (options.withSource !== false) {
    const plugin = join(resources, 'bridge-plugin');
    mkdirSync(join(plugin, 'lib'), { recursive: true });
    writeFileSync(join(plugin, 'package.json'), '{ "name": "body-of-fish-bridge" }\n', 'utf8');
    writeFileSync(join(plugin, 'lib', 'index.js'), '// bridge\n', 'utf8');
  }
  if (options.withProfile !== false) {
    mkdirSync(join(dshHome, 'profiles', 'desktop'), { recursive: true });
    writeFileSync(
      join(dshHome, 'profiles', 'desktop', 'package.json'),
      JSON.stringify({ name: 'desktop', dependencies: { other: 'link:/tmp/other' }, dsh: { profile: { bundles: ['other'] } } }, null, 2) + '\n',
      'utf8',
    );
  }
  return { resources, dshHome, cwd };
}

const profileOf = (dshHome: string): { dependencies: Record<string, string>; dsh: { profile: { bundles: string[] } } } =>
  JSON.parse(readFileSync(join(dshHome, 'profiles', 'desktop', 'package.json'), 'utf8')) as {
    dependencies: Record<string, string>;
    dsh: { profile: { bundles: string[] } };
  };

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    if (root !== undefined) rmSync(root, { recursive: true, force: true });
  }
});

describe('装桥插件进 DSH', () => {
  it('安装包里没带插件就说清楚，不写任何东西', () => {
    const box = sandbox({ withSource: false });
    const result = installBridgeToDsh({ resourcesPath: box.resources, cwd: box.cwd, dshHome: box.dshHome });
    assert.equal(result.ok, false);
    assert.match(result.message, /安装包里没带桥插件/u);
    const profile = profileOf(box.dshHome);
    assert.deepEqual(profile.dsh.profile.bundles, ['other']);
  });

  it('装进去：拷文件、补 link: 依赖与 bundles、建链接', () => {
    const box = sandbox();
    const result = installBridgeToDsh({ resourcesPath: box.resources, cwd: box.cwd, dshHome: box.dshHome });
    assert.equal(result.ok, true, result.message);
    assert.equal(readFileSync(join(box.dshHome, 'plugins', BRIDGE_PLUGIN_NAME, 'lib', 'index.js'), 'utf8'), '// bridge\n');
    const profile = profileOf(box.dshHome);
    assert.match(profile.dependencies[BRIDGE_PLUGIN_NAME], /^link:/u);
    assert.deepEqual(profile.dsh.profile.bundles, ['other', BRIDGE_PLUGIN_NAME]);
    assert.equal(profile.dependencies.other, 'link:/tmp/other');
    assert.equal(ensureBundleLink(box.dshHome), 'kept');
  });

  it('装两遍不重复写 bundles（幂等）', () => {
    const box = sandbox();
    installBridgeToDsh({ resourcesPath: box.resources, cwd: box.cwd, dshHome: box.dshHome });
    const again = installBridgeToDsh({ resourcesPath: box.resources, cwd: box.cwd, dshHome: box.dshHome });
    assert.equal(again.ok, true, again.message);
    const profile = profileOf(box.dshHome);
    assert.equal(profile.dsh.profile.bundles.filter((name) => name === BRIDGE_PLUGIN_NAME).length, 1);
  });

  it('node_modules 里已有同名真实目录时只报冲突，不删它', () => {
    const box = sandbox();
    mkdirSync(join(box.dshHome, 'profiles', 'desktop', 'node_modules', BRIDGE_PLUGIN_NAME), { recursive: true });
    const result = installBridgeToDsh({ resourcesPath: box.resources, cwd: box.cwd, dshHome: box.dshHome });
    assert.equal(result.ok, true);
    assert.match(result.message, /真实目录挡着/u);
    assert.equal(ensureBundleLink(box.dshHome), 'conflict');
  });

  it('链接指向旧路径时重建，回报 fixed', () => {
    const box = sandbox();
    const oldTarget = join(box.dshHome, 'plugins', 'stale');
    mkdirSync(join(box.dshHome, 'profiles', 'desktop', 'node_modules'), { recursive: true });
    mkdirSync(oldTarget, { recursive: true });
    symlinkSync(oldTarget, join(box.dshHome, 'profiles', 'desktop', 'node_modules', BRIDGE_PLUGIN_NAME), 'junction');
    {
      const result = installBridgeToDsh({ resourcesPath: box.resources, cwd: box.cwd, dshHome: box.dshHome });
      assert.equal(result.ok, true, result.message);
      assert.match(result.message, /已建链接/u);
      assert.equal(ensureBundleLink(box.dshHome), 'kept');
    }
  });
});
