/**
 * 「听」：全局热键 Alt+T → 拉起/驱动外部听写脚本（路径由 DSH_PET_EAR_SCRIPT 指定）。
 *
 * 为什么热键在桌宠这一层：Electron 的 globalShortcut 是唯一能全局收键的地方
 * （渲染进程只在窗口聚焦时收得到键，关着窗就废了）。所以主进程只做两件事：
 *   ① 第一次按时拉起常驻的 听.py（它自己管录音、识别、回话、念出来）
 *   ② 之后每次按时往它的 stdin 写一行 `toggle`（按一下开始录、再按一下停）
 *
 * 听.py 的 stdout 是逐行 JSON 事件（ready / rec-start / text / reply / error），
 * 这里只把事件写进 helper 日志，气泡和声音都由 听.py 自己走宿主接口完成。
 *
 * 环境变量不用管：DSH_PET_CONFIG_URL 由宿主注入到本进程，spawn 时自动继承，
 * 听.py 靠它推宿主端口（端口每次重启都变，写死必坏）。
 */
const { spawn } = require('node:child_process');
const { existsSync, mkdirSync, writeFileSync, appendFileSync, readFileSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');

/** 不写死本机路径：默认用 PATH 里的 python，脚本由 DSH_PET_EAR_SCRIPT 指定。 */
const PYTHON = (process.env.DSH_PET_PYTHON || 'python').trim() || 'python';
const BUNDLED_SCRIPT = path.join(__dirname, '..', 'ear.py');
const SCRIPT = (process.env.DSH_PET_EAR_SCRIPT || (existsSync(BUNDLED_SCRIPT) ? BUNDLED_SCRIPT : '')).trim();
const HOTKEY = 'Alt+T';
/** 「看一眼」的默认热键（10-29 加）：和「听」一样可在设置页改 */
const PEEK_HOTKEY = 'Alt+G';
/** Alt+G 双态：短按截图，按住 >=300ms 才开录（11-30 定） */
const G_HOLD_MS = 300;
/** 按住不放最多 30 秒；keyup 丢了也不会一直挂在录音上 */
const G_WATCHDOG_MS = 30_000;
/** 「说一句」的默认热键（10-30 加）：等价于点右键菜单「声音 → 说一句」 */
const SAY_HOTKEY = 'Alt+S';
/** 装好/失败都写一份状态：helper 的 stdout 走宿主管道、看不到，落盘才验得了 */
const LOG_DIR = (process.env.DSH_PET_LOG_DIR || path.join(process.env.TEMP || process.env.TMP || '.', 'dsh-pet-logs')).trim();
const STATUS_FILE = path.join(LOG_DIR, 'ear-status.json');
/** 「听」的事件流水（按热键、录音、识别、回话），排查用 */
const EVENT_LOG = path.join(LOG_DIR, 'ear.log');
/** 热键改在哪：设置页写的就是这个文件（陪伴插件的 companion.json）；测的时候可用 env 换掉 */
const CONFIG_FILE =
  process.env.DSH_PET_EAR_CONFIG ||
  path.join(os.homedir(), '.dsh', 'plugins', 'dsh-pet-extras', 'companion.json');
/** 多久看一眼设置页有没有改热键 */
const HOTKEY_POLL_MS = 5000;

/**
 * 从 companion.json 读热键。读不到/没写就用默认 Alt+T。
 * 合法性不在这里断言——交给 Electron 的 register 返回结果说话（认什么写法它最清楚）。
 */
function readHotkeys() {
  let cfg = {};
  try {
    cfg = JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) || {};
  } catch {
    cfg = {};
  }
  const ear = String((cfg && cfg.earHotkey) || '').trim() || HOTKEY;
  const peek = String((cfg && cfg.peekHotkey) || '').trim() || PEEK_HOTKEY;
  const say = String((cfg && cfg.sayHotkey) || '').trim() || SAY_HOTKEY;
  return { ear, peek, say };
}

/**
 * 宿主接口前缀：`DSH_PET_CONFIG_URL` 形如 http://127.0.0.1:56318/dsh-pet-7340/config。
 * 端口每次重启都变，所以从 env 推，别写死。
 */
function petBase() {
  const url = String(process.env.DSH_PET_CONFIG_URL || '').trim();
  const m = url.match(/^(https?:\/\/[^/]+)(\/[^/]+)?\/config\/?$/);
  if (m) return m[1] + (m[2] || '');
  return 'http://127.0.0.1:3080/dsh-pet-7340';
}

let child = null;
let buffer = '';

function log(msg) {
  console.error('[dsh-pet-desktop-helper] ear: ' + msg);
}

function writeStatus(obj) {
  try {
    mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
    writeFileSync(STATUS_FILE, JSON.stringify(Object.assign({ ts: new Date().toISOString() }, obj), null, 2), 'utf8');
  } catch (e) {
    log('写状态文件失败：' + (e && e.message ? e.message : String(e)));
  }
}

function appendEvent(event, extra) {
  try {
    mkdirSync(path.dirname(EVENT_LOG), { recursive: true });
    appendFileSync(EVENT_LOG, new Date().toISOString() + ' ' + event + ' ' + (extra || '') + '\n', 'utf8');
  } catch {
    /* 日志写不进去不影响主流程 */
  }
}

/**
 * 【汐儿 · 11-16 m24046】把「在听 / 在想」告诉宿主：录音一开始就挂【在听】，
 * 出字之后换【在想】，回答或出错就撤。宿主据此让别的声音和气泡让路。
 * 令牌只从环境变量来（与 triggerMenu / peek 同一套），不落盘。
 */
async function postEarPhase(phase, note = '') {
  try {
    const res = await fetch(petBase() + '/ear', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(process.env.DSH_PET_API_TOKEN ? { 'x-dsh-pet-token': process.env.DSH_PET_API_TOKEN } : {}),
      },
      body: JSON.stringify(note === '' ? { phase } : { phase, note }),
    });
    appendEvent('ear-' + phase, String(res.status));
  } catch (e) {
    appendEvent('ear-phase-error', e && e.message ? e.message : String(e));
  }
}
/**
 * 报告的当前状态 + 心跳续命。
 * 【汐儿 · 11-16 晚 m24151】宿主那边的状态只有 45 秒有效期（防脚本崩了状态挂死），
 * 但哥哥可能按住说一分钟，所以这里每 8 秒重报一次当前状态，直到回 idle。
 */
let earPhaseNow = 'idle';
let earHeartbeat = null;
function reportEarPhase(phase, note = '') {
  earPhaseNow = phase;
  // note 只跟着「这一次」发出去（心跳续命不带，免得每 8 秒重复冒一句提示）
  void postEarPhase(phase, note);
  if (earHeartbeat !== null) {
    clearInterval(earHeartbeat);
    earHeartbeat = null;
  }
  // 【汐儿 · 11-16 晚 m24524】心跳只给「在听」续命（长按说话怕中途掉状态）。
  // 以前「在想」也心跳——生成+合成那一两秒心跳又补一次【在想】，于是出声前闪一下；
  // 而且她开始说话后心跳还在把他按回「在想」，字和声的起点也对不上。
  if (phase === 'listen') {
    earHeartbeat = setInterval(() => {
      if (earPhaseNow === 'listen') void postEarPhase('listen');
    }, 8000);
    if (typeof earHeartbeat.unref === 'function') earHeartbeat.unref();
  }
}
function handleLine(line) {
  const text = String(line || '').trim();
  if (!text) return;
  let event = null;
  try {
    event = JSON.parse(text);
  } catch {
    log('输出不是 JSON：' + text.slice(0, 200));
    return;
  }
  if (!event || !event.event) return;
  appendEvent(event.event, event.text || event.message || event.file || '');
  if (event.event === 'ready') {
    log('就绪 pid=' + event.pid);
    return;
  }
  if (event.event === 'rec-start') {
    log('开始录 ' + (event.file || ''));
    reportEarPhase('listen');
    return;
  }
  if (event.event === 'rec-stop') {
    // 【汐儿 · 11-16 晚 m24332】哥哥按停之后要立刻从【在听】变【在想】。
    // 以前只有 ASR 出字（text）才切，中间那几秒一直挂在【在听】。
    log('停止录音，等她出字');
    reportEarPhase('think');
    return;
  }
  if (event.event === 'rec-cancel') {
    log('丢掉这段录音');
    reportEarPhase('idle');
    return;
  }
  if (event.event === 'text') {
    // 【汐儿 · 11-16 夜 m24648】这里不再补报一次 think：
    // rec-stop 已经报过，宿主进入 chatWithPet 也会自己设 think；
    // 重复报一次会把延迟 1.2 秒的【在想】重新计时，看着像「说话前又闪一下」。
    log('听到：' + event.text);
    return;
  }
  if (event.event === 'reply') {
    // 【汐儿 · 11-17 m24756】这里**不再**报 idle：reply 只是「文字回复到了」，声音还要合成两秒才出来。
    // 早报 idle 就会出现「【在想】先灭、两三秒后才【在说】」——哥哥说的「说话前闪一下」。
    // 真正的收尾交给宿主：第一句音频真的开播时它会 setEarPhase('idle')。
    log('回：' + event.text);
    return;
  }
  if (event.event === 'error') {
    const why = String(event.message || '').trim();
    log('出错：' + why);
    // 【11-18】听不清要让她自己说一声（自从删掉听.py 的自冒泡，这条就只剩日志了）
    reportEarPhase('idle', why.slice(0, 40));
  }
}

function ensureDaemon() {
  if (child) return true;
  // 绝对路径才做存在检查；命令名（python/python3）交给 spawn 报错，不能拿 existsSync 误判成不存在。
  const pythonIsPath = path.isAbsolute(PYTHON) || /[\\/]/u.test(PYTHON);
  if (pythonIsPath && !existsSync(PYTHON)) {
    log('找不到 python：' + PYTHON);
    return false;
  }
  if (!SCRIPT) {
    log('没有配置听脚本：请把 DSH_PET_EAR_SCRIPT 指向听.py');
    return false;
  }
  if (!existsSync(SCRIPT)) {
    log('找不到脚本：' + SCRIPT);
    return false;
  }
  try {
    child = spawn(PYTHON, [SCRIPT], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) {
    log('拉不起来：' + (e && e.message ? e.message : String(e)));
    child = null;
    return false;
  }
  const proc = child;
  // 管道写失败要接住：听.py 一旦死掉，进程对象还在，下一次 stdin.write 会抛 EPIPE 未捕获
  // （Electron 主进程里就是一条红色的 uncaught exception 弹窗）。
  proc.stdin.on('error', (e) => log('管道错误：' + (e && e.message ? e.message : String(e))));
  buffer = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (chunk) => {
    buffer += chunk;
    let idx = buffer.indexOf('\n');
    while (idx >= 0) {
      handleLine(buffer.slice(0, idx));
      buffer = buffer.slice(idx + 1);
      idx = buffer.indexOf('\n');
    }
  });
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data', (chunk) => {
    const text = String(chunk || '').trim();
    if (text) log('stderr: ' + text.slice(0, 400));
  });
  // 【汐儿 · 11-16 晚】脚本一死就把状态撤干净：心跳是每 8 秒重报一次，
  // 不在这里停掉的话，它会一直报「在听」，宿主那边的 45 秒兜底永远等不到 —— 变成永久闭嘴。
  proc.on('error', (e) => {
    log('进程错误：' + (e && e.message ? e.message : String(e)));
    reportEarPhase('idle');
  });
  proc.on('exit', (code) => {
    appendEvent('exit', 'code=' + code);
    log('进程退出 code=' + code + '（下次按热键会重新拉起）');
    reportEarPhase('idle');
    if (child === proc) child = null;
  });
  appendEvent('spawn', 'pid=' + proc.pid);
  return true;
}

/** 按住热键会以 ~30ms 的间隔重复触发（Windows 的自动重复），得把重复的丢掉 */
let lastHotkeyAt = 0;
let hotkeyFired = false;

/**
 * 按键当下就让她闭嘴，不等 python 起。
 * 【汐儿 · 11-22 m35406】哥哥报「一定要一句说完才能打断」：原来打断只写在 听.py 的 rec_start 里，
 * 而 python 是按键那一刻才拉起的（冷启 1~2 秒），再叠 urllib 的 3 秒超时 —— 按键到闭嘴能拖 3 秒，
 * ear.log 里实测 15:44:42 按键 → 15:44:45 stop-loud 超时。这里 fire-and-forget，失败不影响录音。
 */
function stopLoudNow() {
  try {
    void fetch(petBase() + '/stop-loud?pet=main', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(process.env.DSH_PET_API_TOKEN ? { 'x-dsh-pet-token': process.env.DSH_PET_API_TOKEN } : {}),
      },
      body: '{}',
    })
      .then((res) => appendEvent('stop-loud-now', String(res.status)))
      .catch((e) => appendEvent('stop-loud-now-error', e && e.message ? e.message : String(e)));
  } catch (e) {
    appendEvent('stop-loud-now-error', e && e.message ? e.message : String(e));
  }
}

function toggle() {
  const now = Date.now();
  if (now - lastHotkeyAt > 400) hotkeyFired = false;
  lastHotkeyAt = now;
  if (hotkeyFired) return;
  hotkeyFired = true;
  appendEvent('hotkey', '');
  // 开始说话这一下先掐掉她正在念的（正在录的那一下按停不必再掐）
  if (earPhaseNow !== 'listen') stopLoudNow();
  if (!ensureDaemon()) return;
  if (!child || !child.stdin || !child.stdin.writable) {
    log('管道没准备好，这次按了不算');
    return;
  }
  try {
    child.stdin.write('toggle\n');
  } catch (e) {
    log('按了没送进去：' + (e && e.message ? e.message : String(e)));
    child = null; // 下次按热键重新拉起
  }
}

/** 按住键的自动重复也一并丢（与 toggle 同一套去重） */
let lastPeekAt = 0;
let peekFired = false;

/**
 * 按一个右键菜单项，等价于点它（看一眼 / 声音：说一句都走这里）。
 * 做成通用的是因为热键会越来越多：壳这边不需要知道"看了以后做什么"，
 * 具体逻辑全在宿主（陪伴、发声）里。
 */
async function triggerMenu(label, event) {
  const url = petBase() + '/menu/click';
  try {
    const res = await fetch(url, {
      method: 'POST',
      // 能力令牌：不带就是 403「请从桌宠菜单重新打开设置」——「热键按了没反应」正是这个坑
      // （键其实收到了，POST 被门禁吞掉）。令牌只从环境变量来，不落盘。
      headers: {
        'content-type': 'application/json',
        ...(process.env.DSH_PET_API_TOKEN ? { 'x-dsh-pet-token': process.env.DSH_PET_API_TOKEN } : {}),
      },
      body: JSON.stringify({ owner: '本鱼陪伴', label, pet: 'main' }),
    });
    const text = await res.text();
    appendEvent(event + '-result', res.status + ' ' + String(text || '').slice(0, 120));
  } catch (e) {
    appendEvent(event + '-error', e && e.message ? e.message : String(e));
  }
}

/**
 * 「看一眼」热键：走宿主现成的菜单触发接口，等价于点右键菜单第一项「看一眼」。
 * 具体做什么（截图/识图/不看模式只聊一句）全在陪伴插件里，这边不发命令。
 */
async function peek() {
  const now = Date.now();
  if (now - lastPeekAt > 400) peekFired = false;
  lastPeekAt = now;
  if (peekFired) return;
  peekFired = true;
  appendEvent('peek', '');
  // 11-09 晚：一级分支标题带状态（`看一眼 · 开 2 分钟：现在看一眼`），标签不再是常量，
  // 先从 /state 的菜单快照里找那一项的真实标签；找不到（宿主还没刷新）再用旧常量兜一次。
  // 【0.6 第 4 步】一眼看整组搬进「看」层，默认标签跟着改；还是先从 /state 找真实标签
  let label = '看：常驻 · 现在看一眼';
  try {
    const res = await fetch(petBase() + '/state', {
      headers: process.env.DSH_PET_API_TOKEN ? { 'x-dsh-pet-token': process.env.DSH_PET_API_TOKEN } : {},
    });
    const data = await res.json();
    // 11-09 晚：/state 的菜单快照在 sections.menu.data.items（外面还包一层 data），别读成 sections.menu.items
    const snap = data?.sections?.menu?.data ?? data?.sections?.menu;
    const items = Array.isArray(snap?.items) ? snap.items : [];
    const hit = items.find(
      (item) => item && item.owner === '本鱼陪伴' && String(item.label || '').endsWith('：现在看一眼'),
    );
    if (hit) label = String(hit.label);
  } catch (e) {
    appendEvent('peek-state-error', e && e.message ? e.message : String(e));
  }
  await triggerMenu(label, 'peek');
}

/**
 * Alt+G 按下去：先把这一眼截下来存到宿主，短按 /look-now、长按语音 /chat 共用。
 * 这里不等结果，keyup 时短按会等它；长按由 听.py 转写后走 /chat，宿主自己等。
 */
async function captureLook() {
  try {
    const res = await fetch(petBase() + '/look-capture?pet=main', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(process.env.DSH_PET_API_TOKEN ? { 'x-dsh-pet-token': process.env.DSH_PET_API_TOKEN } : {}),
      },
      body: '{}',
    });
    const text = await res.text();
    appendEvent('g-shot', res.status + ' ' + String(text || '').slice(0, 120));
  } catch (e) {
    appendEvent('g-shot-error', e && e.message ? e.message : String(e));
  }
}

/**
 * Alt+G 短按：打 /look-now，用 keydown 存下的那张看一眼，不等语音。
 */
async function lookNow() {
  try {
    const res = await fetch(petBase() + '/look-now?pet=main&held=1', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(process.env.DSH_PET_API_TOKEN ? { 'x-dsh-pet-token': process.env.DSH_PET_API_TOKEN } : {}),
      },
      body: '{}',
    });
    const text = await res.text();
    appendEvent('g-tap-look', res.status + ' ' + String(text || '').slice(0, 120));
  } catch (e) {
    appendEvent('g-tap-look-error', e && e.message ? e.message : String(e));
  }
}

/** 按住键的自动重复也丢一份（和 peek 同一套去重，各算各的） */
let lastSayAt = 0;
let sayFired = false;

/** 「说一句」热键：直接打宿主的 /say（菜单里已经没有这一项了，走菜单会 delivered:false） */
async function saySomething() {
  const now = Date.now();
  if (now - lastSayAt > 400) sayFired = false;
  lastSayAt = now;
  if (sayFired) return;
  sayFired = true;
  appendEvent('say', '');
  try {
    const res = await fetch(petBase() + '/say', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(process.env.DSH_PET_API_TOKEN ? { 'x-dsh-pet-token': process.env.DSH_PET_API_TOKEN } : {}),
      },
      body: '{}',
    });
    const text = await res.text();
    appendEvent('say-result', res.status + ' ' + String(text || '').slice(0, 120));
  } catch (e) {
    appendEvent('say-error', e && e.message ? e.message : String(e));
  }
}

/** Alt+G 当前状态：idle / down（还没到 300ms）/ hold（已开录） */
let gState = 'idle';
let gTimer = null;
let gWatchdog = null;
let gRecording = false;
/** keydown 那张截图的请求；短按要等它落地再去 /look-now */
let gShotPromise = null;

function clearGTimers() {
  if (gTimer) {
    clearTimeout(gTimer);
    gTimer = null;
  }
  if (gWatchdog) {
    clearTimeout(gWatchdog);
    gWatchdog = null;
  }
}

/**
 * keydown 立刻开录；300ms 只用来判定长按。
 * 听.py 冷启约 0.5 秒，原来到 300ms 才拉，实测 0.8 秒的按住会松手后才 rec-start，开头整段丢。
 */
function startGHold() {
  if (!ensureDaemon()) return;
  if (!child || !child.stdin || !child.stdin.writable) {
    log('Alt+G 按住：听.py 管道没准备好');
    return;
  }
  try {
    child.stdin.write('start\n');
    gRecording = true;
    appendEvent('g-hold', 'rec');
  } catch (e) {
    log('Alt+G 按住：写 start 失败：' + (e && e.message ? e.message : String(e)));
    gRecording = false;
    child = null;
    return;
  }
  gWatchdog = setTimeout(() => {
    appendEvent('g-watchdog', 'stop');
    endGHold('watchdog');
  }, G_WATCHDOG_MS);
}

/** 短按：让 听.py 停录并丢掉这一小段，不进转写也不发聊天 */
function cancelGHold(why) {
  clearGTimers();
  if (gRecording) {
    try {
      if (child && child.stdin && child.stdin.writable) child.stdin.write('cancel\n');
    } catch (e) {
      log('Alt+G 短按：写 cancel 失败：' + (e && e.message ? e.message : String(e)));
    }
    appendEvent('g-cancel', why);
  }
  gRecording = false;
  gState = 'idle';
}

/** keydown 立刻开录；300ms 到点后只改成长按状态。 */
function onGHookDown() {
  if (gState !== 'idle') return;
  gState = 'down';
  appendEvent('g-down', '');
  stopLoudNow();
  clearGTimers();
  gShotPromise = captureLook();
  startGHold();
  gTimer = setTimeout(() => {
    gTimer = null;
    if (gState !== 'down') return;
    gState = 'hold';
    appendEvent('g-hold', 'start');
  }, G_HOLD_MS);
}

/** 松手/超时：正在录就写 stop；不在这里做转写，听.py 自己走 */
function endGHold(why) {
  clearGTimers();
  if (gRecording) {
    try {
      if (child && child.stdin && child.stdin.writable) child.stdin.write('stop\n');
    } catch (e) {
      log('Alt+G 松手：写 stop 失败：' + (e && e.message ? e.message : String(e)));
    }
    appendEvent('g-hold', 'stop ' + why);
  }
  gRecording = false;
  gState = 'idle';
}

/** keyup：没到 300ms 就是短按截图；到了就是停录 */
function onGHookUp() {
  if (gState === 'idle') return;
  if (gState === 'down') {
    cancelGHold('tap');
    appendEvent('g-tap', 'look');
    const shot = gShotPromise;
    gShotPromise = null;
    void (async () => {
      if (shot) await shot.catch(() => undefined);
      await lookNow();
    })();
    return;
  }
  endGHold('up');
}

/**
 * 起 PowerShell 低层键盘钩子（keyhook.ps1）。
 *
 * 为什么不用 globalShortcut：Electron 只给 keydown 不给 keyup，分不出「点一下」和「按住」。
 * 为什么用 PowerShell + Add-Type：不引原生 npm 依赖，打包时不用重编；ps1 在 app.asar 里
 * PowerShell 打不开，所以先读出来写进 LOG_DIR 再执行。钩子只观察、不吞键。
 */
function startGHook(out, onExit) {
  let scriptPath = '';
  try {
    mkdirSync(LOG_DIR, { recursive: true });
    scriptPath = path.join(LOG_DIR, 'keyhook.ps1');
    writeFileSync(scriptPath, readFileSync(path.join(__dirname, 'keyhook.ps1')));
  } catch (e) {
    out('Alt+G 钩子脚本落盘失败：' + (e && e.message ? e.message : String(e)));
    return { active: () => false, dispose: () => {} };
  }
  const ps = process.env.SystemRoot
    ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
  let proc;
  try {
    proc = spawn(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (e) {
    out('Alt+G 钩子起不来：' + (e && e.message ? e.message : String(e)));
    return { active: () => false, dispose: () => {} };
  }
  let alive = true;
  let stopping = false;
  let notified = false;
  const notifyExit = (why) => {
    if (stopping || notified) return;
    notified = true;
    alive = false;
    appendEvent('g-hook-exit', why);
    out('Alt+G 钩子退出（' + why + '），退回单按看一眼');
    onExit();
  };
  const feed = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      const msg = line.trim();
      if (msg === 'ready') {
        appendEvent('g-hook-ready', String(proc.pid));
      } else if (msg === 'down') {
        onGHookDown();
      } else if (msg === 'up') {
        onGHookUp();
      } else if (msg.startsWith('hook-failed') || msg.startsWith('fatal:')) {
        appendEvent('g-hook-error', msg);
      }
    }
  };
  proc.stdout.setEncoding('utf8');
  proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', feed);
  proc.stderr.on('data', feed);
  proc.on('error', (e) => {
    appendEvent('g-hook-error', e && e.message ? e.message : String(e));
    notifyExit('error');
  });
  proc.on('exit', (code) => {
    appendEvent('g-hook-exit', String(code));
    notifyExit(String(code));
  });
  return {
    active: () => alive,
    dispose: () => {
      stopping = true;
      clearGTimers();
      if (gRecording) endGHold('dispose');
      try {
        proc.kill();
      } catch {
        /* 已经退了 */
      }
    },
  };
}

/**
 * 装热键。只在 app ready 之后调用一次。
 * @param {{ globalShortcut: object, log?: (s: string) => void }} opts
 * @returns {{ dispose: () => void }}
 */
function installEar(opts) {
  const shortcuts = opts && opts.globalShortcut;
  const out = opts && typeof opts.log === 'function' ? opts.log : log;
  const disposeDaemon = () => {
    try {
      if (child && child.stdin && child.stdin.writable) child.stdin.write('quit\n');
    } catch (e) {
      out('收尾写 quit 失败：' + (e && e.message ? e.message : String(e)));
    }
    try {
      if (child) child.kill();
    } catch (e) {
      out('收尾杀进程失败：' + (e && e.message ? e.message : String(e)));
    }
    child = null;
  };
  if (!shortcuts) {
    out('没有 globalShortcut，热键没装');
    return { dispose: disposeDaemon };
  }

  // 三个热键共用一套注册/轮询逻辑：ear = 听，peek = 看一眼（10-29 加），say = 说一句（10-30 加）
  const slots = [
    { key: 'ear', def: HOTKEY, handler: () => toggle(), label: '听' },
    { key: 'peek', def: PEEK_HOTKEY, handler: () => { void peek(); }, label: '看一眼' },
    { key: 'say', def: SAY_HOTKEY, handler: () => { void saySomething(); }, label: '说一句' },
  ];
  for (const slot of slots) slot.current = null;
  let timer = null;
  /** Alt+G 的键盘钩子；起不来就退回 globalShortcut 单按看一眼 */
  let hook = null;
  const bind = (slot, accelerator) => {
    if (!accelerator) return false;
    // 每次按键都留一行证据：哥哥说"按了没反应"时，先看是键没触发还是触发了但动作失败
    // （注册成功 ≠ 按得动；也可能是别的窗口抢了焦点）。证据在 ear-events.log 里。
    const wrapped = () => {
      appendEvent('trigger', slot.key + ' ' + accelerator);
      try {
        slot.handler();
      } catch (e) {
        appendEvent('trigger-error', slot.key + ' ' + (e && e.message ? e.message : String(e)));
      }
    };
    try {
      return shortcuts.register(accelerator, wrapped) === true;
    } catch (e) {
      out('注册热键异常（' + accelerator + '）：' + (e && e.message ? e.message : String(e)));
      return false;
    }
  };
  const report = (want) =>
    writeStatus({
      hotkey: slots[0].current,
      requested: want.ear,
      registered: Boolean(slots[0].current),
      peekHotkey: hook && hook.active() ? want.peek : slots[1].current,
      peekRequested: want.peek,
      peekRegistered: Boolean(hook && hook.active()) || Boolean(slots[1].current),
      sayHotkey: slots[2].current,
      sayRequested: want.say,
      sayRegistered: Boolean(slots[2].current),
      helperPid: process.pid,
      python: PYTHON,
      script: SCRIPT,
      pythonExists: existsSync(PYTHON),
      scriptExists: existsSync(SCRIPT),
    });

  /** 起 Alt+G 钩子；失败/退出回调里补回旧的 globalShortcut 单按行为 */
  const startHook = () => {
    hook = startGHook(out, () => {
      const acc = readHotkeys().peek;
      if (bind(slots[1], acc)) {
        slots[1].current = acc;
        out('Alt+G 退回单按看一眼：' + acc);
      }
      report(readHotkeys());
    });
  };

  const want = readHotkeys();
  startHook();
  if (hook && hook.active()) {
    slots[1].current = want.peek;
  } else if (bind(slots[1], want.peek)) {
    slots[1].current = want.peek;
  }
  for (const slot of slots) {
    // peek 交给 Alt+G 钩子；钩子失败时 onExit 会补 globalShortcut
    if (slot.key === 'peek') continue;
    const acc = want[slot.key];
    if (bind(slot, acc)) {
      slot.current = acc;
      out(slot.label + '热键已装：' + acc);
    } else {
      out(slot.label + '热键注册失败（可能被别的程序占了）：' + acc);
    }
  }
  report(want);

  // 先把耳朵常驻拉起来：第一次按住 Alt+G 不要等 python 冷启动
  ensureDaemon();

  // 设置页改了就自己跟上：每 5 秒看一眼 companion.json 里的 earHotkey / peekHotkey
  timer = setInterval(() => {
    const next = readHotkeys();
    let changed = false;
    for (const slot of slots) {
      // Alt+G 由钩子按 keydown/keyup 自己分；钩子活着时不注册/轮询 globalShortcut
      if (slot.key === 'peek' && hook && hook.active()) continue;
      const acc = next[slot.key];
      if (acc === slot.current) continue;
      changed = true;
      const old = slot.current;
      if (old) {
        try {
          shortcuts.unregister(old);
        } catch {
          /* 忽略 */
        }
        slot.current = null;
      }
      if (bind(slot, acc)) {
        slot.current = acc;
        appendEvent('hotkey-change', slot.key + ' old=' + (old || '') + ' new=' + acc);
        out(slot.label + '热键换成：' + acc);
      } else if (old && bind(slot, old)) {
        slot.current = old;
        appendEvent('hotkey-change-fail', slot.key + ' want=' + acc + ' 仍用=' + old);
        out(slot.label + '热键 ' + acc + ' 注册不上（被占了？），还用 ' + old);
      } else {
        appendEvent('hotkey-change-fail', slot.key + ' want=' + acc);
        out(slot.label + '热键 ' + acc + ' 注册不上，现在没有可用的热键');
      }
    }
    if (changed) report(next);
  }, HOTKEY_POLL_MS);
  timer.unref?.();

  return {
    dispose: () => {
      if (timer) clearInterval(timer);
      timer = null;
      if (hook) hook.dispose();
      for (const slot of slots) {
        try {
          if (slot.current) shortcuts.unregister(slot.current);
        } catch {
          /* 忽略 */
        }
        slot.current = null;
      }
      disposeDaemon();
    },
  };
}

module.exports = { installEar, HOTKEY, PEEK_HOTKEY, SAY_HOTKEY };
