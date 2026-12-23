/** 首次运行向导页：选 Python / faster-whisper 模型，试听，存进桌宠配置。 */
export const setupPage = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>身体 · 首次设置</title>
<link rel="stylesheet" href="/standalone-pet/setup.css">
</head>
<body>
<main>
  <header>
    <p class="eyebrow">身体 · 首次运行</p>
    <h1>先把耳朵接上</h1>
    <p class="lead">听写要用本机的 Python 和 faster-whisper 模型。ffmpeg、听写脚本已经随包，不用在这里选。</p>
  </header>

  <section class="card">
    <div class="env">
      <div class="env-head">
        <strong>环境检查</strong>
        <button id="env-check" type="button" class="mini">重新检查</button>
      </div>
      <p id="env-python" class="env-line">Python：检查中…</p>
      <p id="env-packages" class="env-line">faster-whisper / numpy：检查中…</p>
      <p id="env-model" class="env-line">模型：检查中…</p>
      <div id="env-help" class="env-help" hidden>
        <p class="hint">缺依赖就在命令提示符里跑：<code id="env-pip"></code> <button id="copy-pip" type="button" class="mini">复制</button></p>
        <p class="hint">模型下载：Hugging Face 的 <code>Systran/faster-whisper-*</code> 模型页；解压后目录里要有 <code>model.bin</code> 或 <code>config.json</code>。</p>
      </div>
    </div>

    <label for="pythonPath">Python 解释器</label>
    <div class="row">
      <input id="pythonPath" type="text" maxlength="1024" spellcheck="false" placeholder="例如 C:\\Python312\\python.exe；留空 = 用 PATH 里的 python">
      <button id="pick-python" type="button">选择…</button>
    </div>
    <p class="hint">选 python.exe，不是 pythonw.exe；装过多个版本就选带 faster-whisper 的那个。</p>

    <label for="asrRoot">模型目录</label>
    <div class="row">
      <input id="asrRoot" type="text" maxlength="1024" spellcheck="false" placeholder="放 faster-whisper 模型的那一层目录">
      <button id="pick-root" type="button">选择…</button>
      <button id="scan" type="button" class="mini">扫描</button>
    </div>
    <p class="hint">子目录里要有 <code>model.bin</code> 或 <code>config.json</code>。留空只找桌宠数据目录下的 <code>models</code>。</p>

    <label for="asrModel">用哪个模型</label>
    <select id="asrModel"><option value="">（先填目录或扫描）</option></select>
    <p id="scan-state" class="hint" role="status"></p>

    <div class="actions">
      <button id="test" type="button">录 3 秒试试</button>
      <button id="save" type="button" class="primary">保存并重开桌面</button>
      <button id="skip" type="button" class="quiet">先跳过</button>
    </div>
    <p id="status" class="status" role="status" aria-live="polite"></p>
    <audio id="hear" controls hidden></audio>
    <pre id="transcript" class="transcript"></pre>
  </section>

  <p class="hint foot">保存后桌面会重开一次，之后按 Alt+T 就能听写。想改用联网听写或换麦克风，去桌宠右键菜单的「设置」。</p>
</main>
<script src="/standalone-pet/setup.js"></script>
</body>
</html>`;
export const setupStyle = `:root { color-scheme: dark; --bg: #0d1118; --card: #171d27; --line: #2b3442; --text: #e7edf6; --muted: #93a1b5; --accent: #6fb6ff; --ok: #67d29a; --bad: #ff8d8d; }
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body { background: radial-gradient(circle at 20% 0%, #1d2b3d 0, var(--bg) 46%); color: var(--text); font: 15px/1.55 "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif; }
main { width: min(720px, calc(100% - 32px)); margin: 28px auto 36px; }
.eyebrow { margin: 0 0 4px; color: var(--accent); font-size: 12px; letter-spacing: .12em; }
h1 { margin: 0 0 8px; font-size: 30px; line-height: 1.2; }
.lead { margin: 0 0 20px; color: var(--muted); }
.card { background: color-mix(in srgb, var(--card) 92%, transparent); border: 1px solid var(--line); border-radius: 16px; padding: 22px; box-shadow: 0 18px 50px #0008; }
label { display: block; margin: 18px 0 7px; font-weight: 600; }
label:first-child { margin-top: 0; }
.row { display: flex; gap: 8px; align-items: center; }
input, select { width: 100%; min-width: 0; border: 1px solid var(--line); border-radius: 9px; background: #0f141d; color: var(--text); padding: 10px 12px; font: inherit; }
input:focus, select:focus { outline: 2px solid #2d6da8; border-color: var(--accent); }
button { border: 1px solid var(--line); border-radius: 9px; background: #202937; color: var(--text); padding: 10px 14px; font: inherit; cursor: pointer; white-space: nowrap; }
button:hover { border-color: #4d647e; background: #263243; }
button:disabled { opacity: .45; cursor: default; }
button.mini { padding: 9px 11px; }
button.primary { background: #1f5f9e; border-color: #2c79c4; }
button.primary:hover { background: #246cb4; }
button.quiet { background: transparent; color: var(--muted); }
.hint { margin: 7px 0 0; color: var(--muted); font-size: 13px; }
.hint code { color: #c9d8ea; }
.foot { margin-top: 16px; }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 24px; }
.status { min-height: 22px; margin: 12px 0 0; color: var(--muted); font-size: 14px; }
.status.ok { color: var(--ok); }
.status.bad { color: var(--bad); }
.env { margin: 0 0 20px; padding: 12px 14px; border: 1px solid #33445a; border-radius: 11px; background: #101722; }
.env-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 6px; }
.env-line { margin: 4px 0; color: var(--muted); font-size: 14px; }
.env-line.ok { color: var(--ok); }
.env-line.bad { color: var(--bad); }
.env-help { margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--line); }
.env-help .hint { margin: 6px 0; }
.transcript { min-height: 0; margin: 10px 0 0; padding: 0; color: #cfe0f3; white-space: pre-wrap; font: inherit; }
@media (max-width: 560px) { main { margin-top: 18px; } .row { flex-wrap: wrap; } .row input { flex-basis: 100%; } }`;
export const setupScript = `'use strict';
(() => {
  const token = (() => {
    const raw = location.hash.replace(/^#/, '');
    const value = new URLSearchParams(raw).get('token') || '';
    history.replaceState(null, '', location.pathname + location.search);
    return value;
  })();
  const $ = (id) => document.getElementById(id);
  const python = $('pythonPath');
  const root = $('asrRoot');
  const model = $('asrModel');
  const scanState = $('scan-state');
  const status = $('status');
  const transcript = $('transcript');
  const hear = $('hear');
  let revision = '';
  let savedModel = '';
  let saveAnyway = false;

  function say(text, kind) {
    status.textContent = text;
    status.className = kind ? 'status ' + kind : 'status';
  }

  async function api(path, init) {
    const options = Object.assign({ cache: 'no-store' }, init || {});
    const headers = Object.assign({}, options.headers || {});
    if (token) headers['X-DSH-Pet-Token'] = token;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    options.headers = headers;
    const response = await fetch(path, options);
    let data = {};
    try { data = await response.json(); } catch (_) { data = {}; }
    if (!response.ok) throw new Error(String(data.error || ('请求失败（' + response.status + '）')));
    return data;
  }

  function setModels(list, preferred) {
    model.textContent = '';
    const items = Array.isArray(list) ? list : [];
    if (items.length === 0) {
      model.append(new Option('（这个目录里没找到模型）', ''));
      scanState.textContent = '没扫到模型。检查目录里是不是有 model.bin 或 config.json。';
      return;
    }
    for (const item of items) {
      const name = String(item && item.name ? item.name : '');
      if (name) model.append(new Option(name, name));
    }
    const wanted = preferred || savedModel;
    if (wanted && items.some((item) => String(item && item.name ? item.name : '') === wanted)) model.value = wanted;
    scanState.textContent = '找到 ' + items.length + ' 个模型。';
  }

  function setEnvLine(id, label, ok, detail) {
    const el = $(id);
    el.textContent = label + '：' + (ok ? '✓ ' : '✗ ') + detail;
    el.className = 'env-line ' + (ok ? 'ok' : 'bad');
  }

  function envSummary(report) {
    const parts = [];
    if (!report.python || !report.python.ok) parts.push('Python 不可用');
    if (!report.packages || !report.packages.ok) {
      const missing = report.packages && Array.isArray(report.packages.missing) ? report.packages.missing : [];
      parts.push(missing.length ? '缺 ' + missing.join('、') : 'faster-whisper / numpy 没装好');
    }
    if (!report.model || !report.model.ok) parts.push('模型目录不对');
    return parts.length ? parts.join('；') : '都通过了';
  }

  async function checkEnv() {
    const params = new URLSearchParams();
    if (python.value.trim()) params.set('python', python.value.trim());
    if (root.value.trim()) params.set('root', root.value.trim());
    if (model.value) params.set('model', model.value);
    try {
      const data = await api('/standalone-pet/asr-env?' + params.toString());
      const py = data.python || {};
      const pkg = data.packages || {};
      const mod = data.model || {};
      setEnvLine('env-python', 'Python', py.ok === true, py.ok === true ? (String(py.version || '') + '（' + String(py.command || '') + '）') : String(py.error || '没找到'));
      const missing = Array.isArray(pkg.missing) ? pkg.missing : [];
      setEnvLine('env-packages', 'faster-whisper / numpy', pkg.ok === true, pkg.ok === true ? '已装' : (missing.length ? '缺 ' + missing.join('、') : String(pkg.error || 'import 失败')));
      setEnvLine('env-model', '模型', mod.ok === true, mod.ok === true ? String(mod.path || '') : String(mod.error || '目录不对'));
      $('env-help').hidden = data.ready === true;
      $('env-pip').textContent = String(data.pipCommand || 'python -m pip install faster-whisper numpy');
      return data;
    } catch (error) {
      setEnvLine('env-python', 'Python', false, error.message);
      setEnvLine('env-packages', 'faster-whisper / numpy', false, '没查成');
      setEnvLine('env-model', '模型', false, '没查成');
      $('env-help').hidden = false;
      $('env-pip').textContent = 'python -m pip install faster-whisper numpy';
      return null;
    }
  }

  async function scan() {
    scanState.textContent = '正在扫描…';
    try {
      const data = await api('/standalone-pet/asr-models?root=' + encodeURIComponent(root.value.trim()));
      setModels(data.models, model.value || savedModel);
    } catch (error) {
      scanState.textContent = error.message;
    }
  }

  async function load() {
    try {
      const data = await api('/standalone-pet/settings');
      revision = typeof data.revision === 'string' ? data.revision : '';
      python.value = String(data.pythonPath || '');
      root.value = String(data.asrLocalRoot || '');
      savedModel = String(data.asrLocalModel || '');
      await scan();
      if (savedModel && model.value !== savedModel) {
        const option = new Option(savedModel, savedModel);
        model.append(option);
        model.value = savedModel;
      }
      await checkEnv();
      if (!python.value) say('还没选 Python？点右边的「选择…」，或者在 PATH 里能直接跑 python 也行。');
      else if (!model.value) say('选好模型后，先「录 3 秒试试」。');
    } catch (error) {
      say(error.message, 'bad');
    }
  }

  async function pick(kind) {
    if (!window.petSetup || typeof window.petSetup.pick !== 'function') {
      say('这个窗口不能弹系统选择框，请直接把路径粘进来。', 'bad');
      return;
    }
    try {
      const picked = await window.petSetup.pick(kind);
      if (!picked) return;
      if (kind === 'python') {
        python.value = picked;
        saveAnyway = false;
        await checkEnv();
      } else {
        root.value = picked;
        saveAnyway = false;
        await scan();
        await checkEnv();
      }
    } catch (error) {
      say(error.message || String(error), 'bad');
    }
  }

  async function test() {
    if (!model.value) { say('先用「扫描」选一个模型。', 'bad'); return; }
    say('正在录 3 秒并转写…第一次加载模型会慢一点。');
    transcript.textContent = '';
    hear.hidden = true;
    try {
      const data = await api('/standalone-pet/asr-test', {
        method: 'POST',
        body: JSON.stringify({
          seconds: 3,
          pythonPath: python.value.trim(),
          localRoot: root.value.trim(),
          localModel: model.value,
        }),
      });
      transcript.textContent = data.text ? ('听到：' + data.text) : '录到了，但没听出字。再试一次，或者换模型。';
      if (data.audioBase64) {
        hear.src = 'data:audio/wav;base64,' + data.audioBase64;
        hear.hidden = false;
        hear.play().catch(() => {});
      }
      say('试听成功。', 'ok');
    } catch (error) {
      say(error.message, 'bad');
      await checkEnv();
    }
  }

  function resetSaveGuard() {
    saveAnyway = false;
    $('save').textContent = '保存并重开桌面';
  }

  async function save() {
    if (!model.value) { say('先选一个模型。', 'bad'); return; }
    say('正在检查环境…');
    const env = await checkEnv();
    if (!env) {
      say('环境检查没完成，没法确认依赖；修好再保存，或点「先跳过」。', 'bad');
      return;
    }
    if (!env.ready && !saveAnyway) {
      saveAnyway = true;
      $('save').textContent = '仍然保存（环境未通过）';
      say('环境检查没过：' + envSummary(env) + '。再点一次「仍然保存」才会写配置。', 'bad');
      return;
    }
    say('正在保存…');
    try {
      const body = {
        pythonPath: python.value.trim(),
        asrMode: 'local',
        asrLocalRoot: root.value.trim(),
        asrLocalModel: model.value,
      };
      if (revision) body.baseRevision = revision;
      await api('/standalone-pet/settings?quiet=1', { method: 'POST', body: JSON.stringify(body) });
      say('保存好了，正在让桌面重读…', 'ok');
      try {
        await api('/dsh-pet-7340/reload', { method: 'POST', body: '{}' });
      } catch (_) { /* 重开时连接可能先断，配置已经落盘 */ }
      if (window.petSetup && typeof window.petSetup.close === 'function') window.petSetup.close();
      else say('保存好了，可以关掉这个窗口，然后重新打开身体。', 'ok');
    } catch (error) {
      say(error.message, 'bad');
    }
  }

  function close() {
    if (window.petSetup && typeof window.petSetup.close === 'function') window.petSetup.close();
    else say('可以关掉这个窗口了。');
  }

  $('pick-python').addEventListener('click', () => pick('python'));
  $('pick-root').addEventListener('click', () => pick('root'));
  $('scan').addEventListener('click', async () => { await scan(); await checkEnv(); });
  $('env-check').addEventListener('click', async () => { resetSaveGuard(); await checkEnv(); });
  $('test').addEventListener('click', () => test());
  $('save').addEventListener('click', () => save());
  $('skip').addEventListener('click', () => close());
  for (const field of [python, root, model]) {
    field.addEventListener('input', resetSaveGuard);
    field.addEventListener('change', resetSaveGuard);
  }
  $('copy-pip').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText($('env-pip').textContent || '');
      say('pip 命令已复制。', 'ok');
    } catch (_) {
      say('复制失败，手动选中命令复制。', 'bad');
    }
  });
  load();
})();`;
