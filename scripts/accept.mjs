#!/usr/bin/env node
/**
 * accept.mjs —— 身体（桌宠）真链路验收：不看日志说了什么，看真实副作用。
 *
 * 干什么：
 *   1) 连 /dsh-pet-7340/state，确认桌宠活着、有 pet；
 *   2) 连 /self-check，打印「模型 / 看 / 耳朵 / 嗓子 / 桥 / 记忆」六项；
 *   3) --chat "…" 时发一条对话，验 回复非空 + 记忆多一轮 + 气泡真的变了；
 *   4) --look 时按一次「一眼看」，验端点回 ok（真链路：截屏 → 模型 → 嘴）。
 *      端点叫 /dsh-pet-7340/look-now——别用 /look，那是桥插件「看一张本地图片」的，
 *      同一条路由链上先匹配到它，会回 400「file 必填」。
 *   通过打 PASS，不通过打 FAIL，最后一行是汇总；退出码 0=全过，1=有失败。
 *
 * 什么时候用：
 *   - 每次装机后（比 tsc / 单测更靠得住，那俩只证明代码编译过）；
 *   - 改了看 / 想 / 说任何一块之后；
 *   - 哥哥说「不对劲」时，先用它定位是哪一层。
 *
 * 什么时候别用：
 *   - 桌宠没在跑（先起 `node lib/standalone.js` 或 DSH 里的桌宠插件）；
 *   - DSH 插件模式且不知道令牌（本脚本只认 standalone-runtime.json 里的 token，或 --token 手动给）。
 *
 * 常见坑：
 *   - 端口/令牌来自 $DSH_HOME/dsh-pet/standalone-runtime.json；DSH 插件模式那份文件可能没有 → 用 --port/--token；
 *   - --chat 会真的花一次模型钱，也会真的出声（不想吵加 --no-voice 没用，嘴是服务端定的）；
 *   - 记忆条数是「今天的」，跨零点会看着像掉了；
 *   - 退出码只看 FAIL 项；自检里的「没法判」（耳朵没开过麦、桥没装）不算失败。
 */
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const value = (name, fallback) => {
  const at = args.indexOf(name);
  return at >= 0 && args[at + 1] !== undefined ? args[at + 1] : fallback;
};

const PET = 'main';
let port = Number(value('--port', 0)) || 0;
let token = value('--token', '');
let base = value('--base', '');

if (base === '') {
  const runtimeFile = join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'dsh-pet', 'standalone-runtime.json');
  try {
    const info = JSON.parse(readFileSync(runtimeFile, 'utf8'));
    if (!port && Number.isInteger(info.port)) port = info.port;
    if (!token && typeof info.token === 'string') token = info.token;
  } catch {
    /* 没有那份文件就靠 --port / --base，下面会报清楚 */
  }
  if (!port) port = 3080;
  base = 'http://127.0.0.1:' + String(port);
}

const headers = token === '' ? {} : { 'x-dsh-pet-token': token };
const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail });
  console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (detail === '' ? '' : '  —— ' + detail));
};

const call = async (path, method = 'GET', body) => {
  const url = base + path;
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
};

const memorySnapshot = async () => {
  const res = await call('/dsh-pet-7340/chat?pet=' + PET + '&rounds=200');
  const messages = res.json?.messages;
  if (!Array.isArray(messages)) return { count: -1, last: '' };
  const tail = messages[messages.length - 1];
  return { count: messages.length, last: typeof tail?.content === 'string' ? tail.content : '' };
};

const bubbleText = async () => {
  const res = await call('/dsh-pet-7340/state');
  const pets = res.json?.pets;
  const pet = pets !== null && typeof pets === 'object' ? pets[PET] : undefined;
  // /state 里的 say 是一个带计数器的槽：{ counter, data: { text, duration } }。
  // （11-26 抓到的假绿：这里原来只认字符串，永远读到 ''，气泡那条从来没真验过。）
  const raw = pet?.say;
  if (typeof raw === 'string') return raw;
  const text = raw?.data?.text;
  return typeof text === 'string' ? text : '';
};

/**
 * 等气泡真的变：本地回话是「先出字 → 再合成 → 出声那一刻才写气泡」，
 * chat 接口回来时气泡往往还没写（约 1~3 秒）。不等就会误报「气泡没变」。
 * 最多等 15 秒，等不到就返回最后读到的值（交给调用方判红）。
 */
const waitBubbleChange = async (before) => {
  for (let i = 0; i < 30; i += 1) {
    const now = await bubbleText();
    if (now !== '' && now !== before) return now;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return bubbleText();
};

const main = async () => {
  console.log('[accept] ' + base + (token === '' ? '（没带令牌，写操作会被门禁挡）' : ''));
  // 1 活着
  try {
    const state = await call('/dsh-pet-7340/state');
    const hasPet = state.json?.pets?.[PET] !== undefined;
    record('桌宠在跑', state.status === 200 && hasPet, 'HTTP ' + String(state.status) + (hasPet ? '' : '，但没找到 pet=' + PET));
  } catch (e) {
    record('桌宠在跑', false, '连不上：' + (e instanceof Error ? e.message : String(e)));
    console.log('\n[accept] 连不上就先别往下验：先起桌宠。');
    process.exit(1);
  }

  // 2 自检
  const self = await call('/dsh-pet-7340/self-check');
  const items = Array.isArray(self.json?.items) ? self.json.items : [];
  record('自检端点', self.status === 200 && items.length > 0, items.length > 0 ? self.json.message : '没拿到 items');
  for (const item of items) {
    const mark = item.ok === true ? 'ok  ' : item.ok === false ? 'fail' : 'info';
    console.log('      · [' + mark + '] ' + item.label + '：' + item.detail);
  }

  // 3 对话（可选）
  if (flag('--chat')) {
    const text = value('--chat', '验收：听得到我说话吗？');
    const before = await memorySnapshot();
    const bubbleBefore = await bubbleText();
    const replied = await call('/dsh-pet-7340/chat?pet=' + PET + '&surface=any', 'POST', { text });
    const reply = typeof replied.json?.text === 'string' ? replied.json.text : '';
    const after = await memorySnapshot();
    const bubbleAfter = await waitBubbleChange(bubbleBefore);
    record('对话回了话', replied.json?.ok === true && reply !== '', reply === '' ? String(replied.json?.message ?? replied.text).slice(0, 160) : reply.slice(0, 60));
    // 窗口会封顶（chatMemoryRounds 轮 × 2 条），满了以后条数不再涨：那时看最后一条有没有换。
    const grew = after.count > before.count;
    const moved = after.last !== '' && after.last !== before.last;
    record(
      '记忆多一轮',
      before.count >= 0 && (grew || moved),
      '前 ' + String(before.count) + ' 条 → 后 ' + String(after.count) + ' 条' + (grew ? '' : '（窗口已封顶，看末条换了没）'),
    );
    // 桥开着时，POST /chat 只是把话转给 DSH 会话（reply = 「已转给本鱼，等她回话」），
    // 气泡要等那边回来才变——这一条不该判红，但要如实说明。
    const viaBridge = /已转给|等她回话/.test(reply);
    record(
      '气泡真的变了',
      viaBridge || (bubbleAfter !== '' && bubbleAfter !== bubbleBefore),
      viaBridge ? '桥模式：已转给 DSH 会话，气泡由那边回来再冒' : bubbleAfter.slice(0, 40),
    );
  } else {
    console.log('      （没给 --chat，跳过对话链路）');
  }

  // 4 一眼看（可选）
  if (flag('--look')) {
    // 端点叫 look-now：/look 是桥插件「看一张本地图片」那条，同名会先被它吃掉。
    const looked = await call('/dsh-pet-7340/look-now?pet=' + PET, 'POST', {});
    record('看一眼走得通', looked.json?.ok === true, String(looked.json?.message ?? 'HTTP ' + looked.status));
  } else {
    console.log('      （没给 --look，跳过看一眼链路）');
  }

  // 5 陪伴一拍（可选）：临时起一拍、跑完就停，验「陪伴看一眼→（按住/说一句）」这条链没断。
  if (flag('--companion')) {
    const tick = await call('/dsh-pet-7340/companion-tick?pet=' + PET, 'POST', {});
    const t = tick.json?.tick;
    record(
      '陪伴跑得动',
      tick.json?.ok === true && typeof t === 'string',
      t === undefined ? String(tick.json?.message ?? 'HTTP ' + tick.status) : '这一拍：' + String(t),
    );
  } else {
    console.log('      （没给 --companion，跳过陪伴链路）');
  }

  // 6 动作 / 实况（可选）：这两条搬家后最怕「路由没接上」，所以**不打真动作**——
  // 用一次非法参数验校验层活着（bad-request），再用 GET /pose 验实况端点活着。
  if (flag('--motion')) {
    const bad = await call('/dsh-pet-7340/position?pet=' + PET + '&surface=any', 'POST', { x: 'bad', y: 'bad', mode: 'instant' });
    const wired = bad.status === 200 && bad.json?.reason === 'bad-request';
    record('动作路由接着呢', wired, wired ? '/position 校验层活着（bad-request），没真挪宠物' : JSON.stringify(bad.json ?? bad.text).slice(0, 140));
    const pose = await call('/dsh-pet-7340/pose?pet=' + PET);
    const poseOk = pose.status === 200 && (pose.json?.ok === true || pose.json?.reason === 'pose-unavailable' || pose.json?.reason === 'pet-not-displayed');
    record('实况端点接着呢', poseOk, poseOk ? String(pose.json?.ok === true ? '拿到桌面端快照' : pose.json?.reason) : JSON.stringify(pose.json ?? pose.text).slice(0, 140));
  } else {
    console.log('      （没给 --motion，跳过动作/实况路由）');
  }

  // 7 投喂 / 气泡 / 占用锁（可选）：四条同一次搬家，验「接线通了」但**不往屏上写东西**——
  // /broadcast 故意不带 text（期望 ok:false），/bubble/clear 幂等，/lock 拿了立刻放。
  if (flag('--gate')) {
    const bad = await call('/dsh-pet-7340/broadcast?pet=' + PET + '&surface=any', 'POST', {});
    const wired = bad.status === 200 && bad.json?.ok === false;
    record('投喂路由接着呢', wired, wired ? String(bad.json?.reason ?? 'ok:false') + '（没真冒气泡）' : JSON.stringify(bad.json ?? bad.text).slice(0, 140));
    const clr = await call('/dsh-pet-7340/bubble/clear?pet=' + PET + '&surface=any', 'POST', {});
    const clrOk = clr.status === 200 && clr.json?.ok === true;
    record('收气泡接着呢', clrOk, clrOk ? 'ok（幂等）' : JSON.stringify(clr.json ?? clr.text).slice(0, 140));
    const got = await call('/dsh-pet-7340/lock?pet=' + PET + '&surface=any', 'POST', { ttl: 5000 });
    const lockId = got.json?.lockId;
    const rel = got.json?.ok === true && typeof lockId === 'string'
      ? await call('/dsh-pet-7340/lock/release?pet=' + PET, 'POST', { lockId })
      : { status: 0, json: null };
    const lockOk = got.status === 200 && got.json?.ok === true && rel.json?.ok === true;
    record('占用锁接着呢', lockOk, lockOk ? '拿锁→放锁都对' : JSON.stringify({ get: got.json, rel: rel.json }).slice(0, 160));
  } else {
    console.log('      （没给 --gate，跳过投喂/气泡/锁路由）');
  }

  // 8 说话三条（可选）：/stop-loud 幂等、/say-loud 空文本回 400 —— **不真出声**（半夜不吓人）
  if (flag('--voice')) {
    const stop = await call('/dsh-pet-7340/stop-loud?pet=' + PET, 'POST', {});
    record('闭嘴路由接着呢', stop.status === 200 && stop.json?.ok === true, stop.status === 200 ? 'ok' : String(stop.status));
    const empty = await call('/dsh-pet-7340/say-loud?pet=' + PET, 'POST', { text: '' });
    const emptyOk = empty.status === 400 && empty.json?.ok === false;
    record('念一句路由接着呢', emptyOk, emptyOk ? '空文本回 400（没出声）' : JSON.stringify(empty.json ?? empty.text).slice(0, 140));
  } else {
    console.log('      （没给 --voice，跳过说话三条路由）');
  }

  // 8.5 对外服务（可选）：GET /services/asr 与 /services/snapshot —— 只读，不冒泡、不出声、不叫模型
  if (flag('--services')) {
    const asr = await call('/dsh-pet-7340/services/asr?pet=main', 'GET');
    const asrOk = asr.status === 200 && asr.json?.ok === true && typeof asr.json?.resident === 'boolean';
    record('耳朵问询接着呢', asrOk, asrOk ? 'resident=' + String(asr.json.resident) : JSON.stringify(asr.json ?? asr.text).slice(0, 140));
    const snap = await call('/dsh-pet-7340/services/snapshot?pet=main', 'GET');
    const snapOk = snap.status === 200 && snap.json?.ok === true && typeof snap.json?.state === 'object';
    record('状态快照接着呢', snapOk, snapOk ? Object.keys(snap.json.state ?? {}).length + ' 个字段' : JSON.stringify(snap.json ?? snap.text).slice(0, 140));
  } else {
    console.log('      （没给 --services，跳过对外服务两条）');
  }

  // 8.6 摘要与借眼（可选）：短文本走本地切句（不叫模型）、/look 给不存在的图回 404
  if (flag('--summary')) {
    const short = await call('/dsh-pet-7340/summarize?pet=main', 'POST', { text: '先修好了抓屏。第二眼只要两百毫秒。', maxChars: 60 });
    const sumOk =
      short.status === 200 &&
      short.json?.ok === true &&
      short.json?.source === 'short' &&
      Array.isArray(short.json?.sentences) &&
      short.json.sentences.length > 0;
    record('摘要短句接着呢', sumOk, sumOk ? '两句：' + String(short.json.text) : JSON.stringify(short.json ?? short.text).slice(0, 140));
    const missing = await call('/dsh-pet-7340/look?pet=main', 'POST', { file: 'D:/不存在的图.png' });
    record('借眼路由接着呢', missing.status === 404 && missing.json?.ok === false, '不存在的图回 ' + String(missing.status));
  } else {
    console.log('      （没给 --summary，跳过摘要与借眼两条）');
  }

  // 9 配置与模型（可选）：GET /config、/config/meta、/models —— 只读，**不 GET /reload**（会重启桌面壳）
  if (flag('--config')) {
    const cfg = await call('/dsh-pet-7340/config', 'GET');
    // 聚合是「按宠物 id 直接挂字段」：{ main:{...}, test1:{...} }，不是 { pets:[...] }
    const ids = cfg.json && typeof cfg.json === 'object' ? Object.keys(cfg.json) : [];
    const cfgOk = cfg.status === 200 && ids.length > 0 && cfg.json.main !== undefined;
    record('配置读得到', cfgOk, cfgOk ? ids.length + ' 只：' + ids.join(',') : JSON.stringify(cfg.json ?? cfg.text).slice(0, 140));
    const meta = await call('/dsh-pet-7340/config/meta', 'GET');
    const userPath = typeof meta.json?.user === 'string' ? meta.json.user : '';
    record('配置文件位置问得到', meta.status === 200 && userPath.endsWith('.jsonc') === true, userPath || String(meta.status));
    const models = await call('/dsh-pet-7340/models', 'GET');
    const list = models.json?.providers;
    const modelsOk = models.status === 200 && Array.isArray(list);
    record('服务商清单问得到', modelsOk, modelsOk ? String(list.length) + ' 家' : JSON.stringify(models.json ?? models.text).slice(0, 140));
  } else {
    console.log('      （没给 --config，跳过配置与模型三条）');
  }

  // 9.5 状态轮询（可选）：GET /state 立刻全量、带 since+timeout 走长轮询（超时后照样回 200）
  if (flag('--state')) {
    const snap = await call('/dsh-pet-7340/state', 'GET');
    const snapOk = snap.status === 200 && typeof snap.json?.counter === 'number';
    record('轮询状态读得到', snapOk, snapOk ? '版本 ' + String(snap.json.counter) : JSON.stringify(snap.json ?? snap.text).slice(0, 140));
    const waited = await call('/dsh-pet-7340/state?since=' + String(snap.json?.counter ?? 0) + '&timeout=200', 'GET');
    const waitOk = waited.status === 200 && typeof waited.json?.counter === 'number';
    record('长轮询挂得住', waitOk, waitOk ? '等完回版本 ' + String(waited.json.counter) : JSON.stringify(waited.json ?? waited.text).slice(0, 140));
  } else {
    console.log('      （没给 --state，跳过状态轮询两条）');
  }

  // 9.6 第三方右键菜单（可选）：注册一个临时 owner → 拉事件 → 清掉（不留垃圾）
  if (flag('--menu')) {
    const owner = 'accept-probe';
    const reg = await call('/dsh-pet-7340/menu/item?owner=' + owner, 'POST', {
      owner,
      labels: ['验收探针'],
    });
    record('菜单注册接着呢', reg.status === 200 && reg.json?.ok === true, reg.json?.ok === true ? '注册了 1 项' : JSON.stringify(reg.json ?? reg.text).slice(0, 140));
    const ev = await call('/dsh-pet-7340/menu/events?owner=' + owner + '&wait=1', 'GET');
    record('菜单事件读得到', ev.status === 200 && ev.json?.ok === true, ev.json?.ok === true ? '到手 ' + String(Object.keys(ev.json.events ?? {}).length) + ' 类事件' : JSON.stringify(ev.json ?? ev.text).slice(0, 140));
    // 点一条认不出的标签：走完整个分发路径但不产生任何副作用（不写配置、不冒气泡）
    const click = await call('/dsh-pet-7340/menu/click', 'POST', { owner, label: '这不是一个菜单项' });
    record('菜单点击不炸', click.status === 200, '回 ' + String(click.status) + ' ' + JSON.stringify(click.json ?? {}).slice(0, 80));
    const gone = await call('/dsh-pet-7340/menu/item?owner=' + owner, 'DELETE');
    record('菜单能撤掉', gone.status === 200 && gone.json?.ok === true, '撤掉 ' + String(gone.json?.removed ?? '?') + ' 项');
  } else {
    console.log('      （没给 --menu，跳过右键菜单三条）');
  }

  // 9.7 现场两条（可选）：POST /ear 归位 idle（不出声）、POST /lyric 空串隐藏（幂等）
  if (flag('--live')) {
    const ear = await call('/dsh-pet-7340/ear', 'POST', { phase: 'idle' });
    record('听的口型收得下', ear.status === 200 && ear.json?.ok === true, '现在相位 ' + String(ear.json?.phase ?? '?'));
    const lyric = await call('/dsh-pet-7340/lyric?pet=main&surface=desktop', 'POST', { text: '' });
    record('歌词叶子接得住', lyric.status === 200 && lyric.json?.ok === true, JSON.stringify(lyric.json ?? lyric.text).slice(0, 100));
  } else {
    console.log('      （没给 --live，跳过现场两条）');
  }

  // 9.8 素材与播放回执（可选）：/thumb 不存在的动画 → 404、/pic/memes 非法素材根 → 400、
  //     /playback/<不认识> → 404。三条都只读判定，不碰真文件、不点播。
  if (flag('--media')) {
    const thumb = await call('/dsh-pet-7340/thumb/main/accept-probe-%E4%B8%8D%E5%AD%98%E5%9C%A8.webm', 'GET');
    record('动画素材换个 404', thumb.status === 404, '回 ' + String(thumb.status));
    // 素材根里带分隔符（反斜杠）→ 显式 400。用 `..` 那种穿越不算：它会被 resolveExisting
    // 挡住回 404（同样安全，但那是「找不到」不是「名字非法」）。
    const bad = await call('/dsh-pet-7340/pic/memes/a%5Cb/x.png', 'GET');
    record('素材根校验接着呢', bad.status === 400, '回 ' + String(bad.status));
    const pb = await call('/dsh-pet-7340/playback/accept-probe', 'GET');
    record('播放回执认编号', pb.status === 404, '回 ' + String(pb.status));
  } else {
    console.log('      （没给 --media，跳过素材与播放回执三条）');
  }

  const failed = results.filter((item) => !item.ok);
  console.log('');
  console.log('[accept] ' + String(results.length - failed.length) + '/' + String(results.length) + ' 通过' + (failed.length === 0 ? '，全绿' : '，失败：' + failed.map((item) => item.name).join('、')));
  process.exit(failed.length === 0 ? 0 : 1);
};

main().catch((error) => {
  console.error('[accept] 挂了：' + (error instanceof Error ? error.stack ?? error.message : String(error)));
  process.exit(1);
});
