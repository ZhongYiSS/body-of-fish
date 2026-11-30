/**
 * 桌面端「重载配置」契约测试：右键菜单 → POST /dsh-pet-7340/reload → 宿主 syncDesktop()。
 *
 * 背景：桌面宠物的配置只在 Helper 启动时拉一次（renderer.js 的 boot → GET /config），手改配置文件后
 * 桌面端不会自己跟上——此前唯一的生效途径是回设置页点「保存」，而保存只是顺带重启了 Helper。
 * 菜单项「重载配置」把这条路径显式暴露出来（浏览器端刷新页面即可，故为桌面专属）。
 *
 * 为什么必须走「宿主重启 Helper」而不是渲染端就地重拉配置：
 *   ① 每只桌面宠物一个窗口，是宿主启动时按 DSH_PET_PETS 建的——就地重拉改不了宠物数量 / display / size；
 *   ② 本页的余额 / 触发计数 / 工作状态等全局轮询由 events.js 的 loopsStarted 一次性启动，
 *      就地重建 sprite 会漏启新循环（新宠物没有碎碎念/广播轮询）或留下旧定时器。
 * 因此「重载」必须复用 syncDesktop()（串行队列 + 等旧进程真正退出），不得自己实现一套停/起。
 *
 * 本文件钉住跨半侧契约（两半各自构建、无法互相 import，只能读源码断言）：
 *   ① 宿主有 POST /reload 路由，且它调用的正是 syncDesktop()，且**不写任何配置文件**；
 *   ② 桌面端菜单项与宿主路由名一致（从桌面源码抽出路由名再回查宿主：改名漏改一侧即失败）；
 *   ③ 浏览器端不得注入该项。
 *
 * 用 Node 内置 test runner（node:test），不引入任何 npm 依赖。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** 包内文件源码（守卫用；相对 src/host/ 解析） */
const readSource = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const host = readSource('./index.ts');
// 配置与模型六条已搬去 ./routes/config.ts（模块化第 11 步）：/config 的两条写接口与 /reload 都在那边，
// 断言要两侧一起看，否则「路由还在」就成了一句任何注释都能满足的空话。
const configRoutes = readSource('./routes/config.ts');
const hostAll = host + configRoutes;
const sprite = readSource('../../runtime/electron-helper/sprite.js');

describe('桌面端「重载配置」—— 菜单 → 宿主重启 Helper', () => {
  test('宿主：POST /reload 复用 syncDesktop()，且只重启、不写配置文件', () => {
    const block = /if \(rest === 'reload'\) \{([\s\S]*?)\n {2}\}/.exec(configRoutes);
    assert.ok(block, '宿主必须有 /reload 路由');
    const body = block[1];
    assert.ok(/method !== 'POST'/.test(body), 'reload 只接受 POST（重载是动作，不是可缓存的资源）');
    assert.ok(/deps\.syncDesktop\(\)/.test(body), 'reload 必须复用 syncDesktop()：与保存同一条重启路径');
    assert.ok(
      !/writeFile|saveUserConfig|syncUserConfigFromDefault/.test(body),
      'reload 只重启 Helper，绝不碰配置文件（写盘是 PUT /config 的职责）',
    );
  });

  test('桌面端：菜单项存在、动作有分支，且请求的路由名与宿主一致', () => {
    assert.ok(/label: '重载配置', action: 'reload'/.test(sprite), '桌面端右键菜单必须有「重载配置」项');
    assert.ok(/leaf\.action === 'reload'/.test(sprite), 'onMenuAction 必须有 reload 分支（否则点了没反应）');
    const m = /S\.postAction\(BASE \+ '\/([a-z-]+)'/.exec(sprite);
    assert.ok(m, "reloadDesktop() 必须 POST 到 BASE + '/<路由名>'（走 S.postAction：它带能力令牌）");
    const route = m[1];
    assert.ok(
      !/fetch\(BASE \+ '\/reload'/.test(sprite),
      '不许裸 fetch /reload：独立模式下没令牌就是 403，而 .catch 只接网络错 → 静默失效',
    );
    assert.ok(
      /S\.postAction\(BASE \+ '\/pet-display', \{ id: this\.pet\.id, display \}\)/.test(sprite),
      '「显示位置」同样必须走 S.postAction（带令牌、body 自动序列化）',
    );
    assert.ok(
      new RegExp(`rest === '${route}'`).test(hostAll),
      `桌面端请求的路由 /${route} 在宿主不存在（改名只改了一侧）`,
    );
  });

  test('syncDesktop 是唯一的重启入口：两个 /config 写接口、/reload 与 /pet-display 都走它', () => {
    // routes/config.ts 里三条（PUT /config、POST /config、/reload）；index.ts 里一条真调用（/pet-display）
    // 加一处接线转发 `syncDesktop: () => void syncDesktop()`
    const routeCalls = configRoutes.match(/deps\.syncDesktop\(\)/g) ?? [];
    assert.equal(routeCalls.length, 3, 'PUT /config、POST /config、POST /reload 都应走 syncDesktop()');
    const hostCalls = host.match(/void syncDesktop\(\)/g) ?? [];
    assert.equal(hostCalls.length, 2, '/pet-display 一处真调用 + 一处接线转发');
  });
});
