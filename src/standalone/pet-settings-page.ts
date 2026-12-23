/** 独立模式的设置页（**一页到底**：不用联网的和要联网的都在这里，不再分两页）。外部同源资源，CSP 不含 unsafe-inline。 */
export const petSettingsPage = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>桌宠设置</title><link rel="stylesheet" href="/standalone-pet/pet.css">
<script src="/standalone-pet/pet.js" defer></script></head><body>
<main><header><span class="fish" aria-hidden="true">🐾</span><p class="local">独立桌宠 / 本机设置</p>
<h1>桌宠设置</h1><p class="intro">一页改完：外观、位置、手感、人格、对话模型、看图、声音与听写。<br>带「联网」标注的才需要网络，其余都是本地生效。</p></header>
<form id="settings">
<div class="gtabs" role="tablist" aria-label="设置大项">
<button class="gtab is-on" type="button" role="tab" data-gtab="look" aria-selected="true">外观</button>
<button class="gtab" type="button" role="tab" data-gtab="model" aria-selected="false">模型</button>
<button class="gtab" type="button" role="tab" data-gtab="watch" aria-selected="false">陪伴</button>
<button class="gtab" type="button" role="tab" data-gtab="more" aria-selected="false">其他</button>
</div>
<div class="gpane is-on" data-gpane="look">
<fieldset><legend>这只宠物</legend>
<div class="pair"><label for="name">名字</label><input id="name" name="name" type="text" maxlength="24" required></div>
<div class="pair"><label for="size">大小（像素）</label><input id="size" name="size" type="number" min="80" max="1200" step="10" required></div>
<label class="check"><input id="desktopVisible" type="checkbox"> 在桌面上显示这只桌宠</label>
<label class="check"><input id="fixedEnabled" type="checkbox"> 固定不动（不掷骰随机走向，只播待机）</label>
<div class="pair"><label for="corner">贴边角落</label><select id="corner" name="corner">
<option value="top-right">右上</option><option value="top-left">左上</option><option value="bottom-right">右下</option><option value="bottom-left">左下</option></select></div>
<div class="pair"><label for="marginX">左右边距（像素）</label><input id="marginX" type="number" min="0" max="4000" step="1" required></div>
<div class="pair"><label for="marginY">上下边距（像素）</label><input id="marginY" type="number" min="0" max="4000" step="1" required></div>
<label class="check"><input id="confineToScreen" type="checkbox"> 锁定在当前屏幕（不让它跑到别的显示器）</label>
</fieldset>
<fieldset><legend>人格（它是谁）</legend>
<label for="persona">人设提示词</label>
<textarea id="persona" rows="6" maxlength="4000" placeholder="留空则使用自带的默认人设。"></textarea>
<p class="hint">这段话就是它的"性格和说话方式"：碎碎念、看一眼、对话共用这一份（写清它是什么身份、怎么称呼你、说话什么调子就够）。清空保存 = 恢复默认人设。</p>
</fieldset>
<fieldset><legend>气泡字体</legend>
<div class="pair"><label for="fontFamily">字体</label><select id="fontFamily" name="fontFamily">
<option value="system">系统默认</option><option value="yahei">微软雅黑</option><option value="youyuan">幼圆</option>
<option value="kaiti">楷体</option><option value="simsun">宋体</option><option value="candy">圆体（candy）</option><option value="comic">Comic Sans</option></select></div>
<div class="pair"><label for="fontSize">字号（像素）</label><input id="fontSize" type="number" min="4" max="200" step="1" required></div>
<label class="check"><input id="followPet" type="checkbox"> 字号跟着宠物大小走</label>
</fieldset>
<fieldset><legend>提示气泡（【在看】【在说】这一层）</legend>
<div class="pair"><label for="hintSize">字号（像素）</label><input id="hintSize" type="range" min="10" max="22" step="1"> <span id="hintSizeOut"></span></div>
<p class="hint">只影响「【在看】/【在说】/开关提示」这层小气泡；头顶对话气泡的字号在上面「气泡字体」里调。</p>
<div class="hint-drag" id="hintDrag"><div class="hint-body"></div><div class="hint-bub" id="hintBub">【在看】</div></div>
<p class="hint">按住这行小字拖，摆到你顺眼的位置，保存后桌面上就按这个位置摆（0,0 是默认位置）。</p>
</fieldset>
<fieldset><legend>手感（拖拽与下落）</legend>
<div class="pair"><label for="gravity">重力</label><input id="gravity" type="number" min="0" max="8000" step="50" required></div>
<div class="pair"><label for="restitution">弹性（0–1）</label><input id="restitution" type="number" min="0" max="1" step="0.01" required></div>
<div class="pair"><label for="groundFriction">地面摩擦</label><input id="groundFriction" type="number" min="0" max="50" step="0.1" required></div>
<div class="pair"><label for="throwPower">投掷力度</label><input id="throwPower" type="number" min="0.05" max="5" step="0.05" required></div>
<label class="check"><input id="ceilingBounce" type="checkbox"> 碰到屏幕顶部会弹</label>
</fieldset>
</div>
<div class="gpane" data-gpane="model">
<div class="profile-row" id="profile-row" hidden>
<span class="profile-label">模型方案</span>
<div class="ptabs" id="profile-tabs" role="tablist"></div>
<button id="profile-add" class="profile-mini" type="button">＋ 新建一套</button>
<button id="profile-rename" class="profile-mini" type="button">改名</button>
<button id="profile-remove" class="profile-mini" type="button">删除这套</button>
</div>
<p class="hint" id="profile-hint" hidden>一套方案 = 对话 + 看图 + 声音 + 听写的整套设置（联网查那块单独存，不跟方案走）。点页签就换（换之前会先把这一套的改动存回去）；新的一套从当前设置复制出来。</p>
<fieldset class="model-section"><legend>模型（联网）</legend>
<div class="mtabs" role="tablist">
<button class="mtab is-on" type="button" data-mtab="chat">对话模型</button>
<button class="mtab" type="button" data-mtab="vision">看图</button>
<button class="mtab" type="button" data-mtab="voice">声音</button>
<button class="mtab" type="button" data-mtab="asr">听写</button>
<button class="mtab" type="button" data-mtab="search">联网查</button>
</div>
<div class="mpane is-on" data-mpane="chat">
<div class="pair"><label for="protocol">接口协议</label><select id="protocol" name="protocol"><option value="openai-compatible">OpenAI 兼容</option><option value="anthropic">Anthropic</option></select></div>
<div class="pair"><label for="maxTokens">单次输出上限（tokens）</label><input id="maxTokens" type="number" min="128" max="4096" step="1" value="1024" required></div>
<label for="baseUrl">接口地址（Base URL）</label><input id="baseUrl" type="url" placeholder="https://example.com/v1" maxlength="2048" spellcheck="false">
<label for="model">模型名称</label><input id="model" type="text" maxlength="200" placeholder="例如 deepseek-chat" spellcheck="false">
<label for="extraHeaders">自定义请求头（可选，每行一条 Key: Value）</label>
<textarea id="extraHeaders" rows="3" spellcheck="false" placeholder="x-opencode-session: body-of-fish"></textarea>
<p class="hint">有些网关（例如 opencode Go）必须带自己的请求头才给用。留空 = 不带。鉴权、Content-Type 这类由程序自己管，写了也会被忽略。</p>
<label for="apiKey">API 密钥 <span id="key-state" class="hint">尚未读取</span></label>
<input id="apiKey" type="password" autocomplete="new-password" maxlength="8192" placeholder="留空保留已保存的密钥">
<label class="check"><input id="enabled" type="checkbox"> 启用 AI 对话</label>
<label class="check"><input id="clearApiKey" type="checkbox"> 清除已保存的密钥，并关闭 AI</label>
<div class="test-row"><button id="test-btn" type="button">测试连接</button><span id="test-result" class="test-result" role="status" aria-live="polite"></span></div>
<p class="hint">没接对话模型时，「陪伴」和「看一眼」会直接提示「未接入聊天模型」——它们必须让模型过一遍人格才说话，不念识图原文。</p>
</div>
<div class="mpane" data-mpane="vision">
<div class="pair"><label for="visionMode">后端</label><select id="visionMode">
<option value="off">关（陪伴、看一眼都不可用）</option><option value="local">本地</option><option value="remote">云端</option></select></div>
<div class="pair"><label for="visionEndpoint">本地地址</label><input id="visionEndpoint" type="text" maxlength="512" placeholder="http://127.0.0.1:1234/v1"></div>
<label for="visionModel">模型名</label><input id="visionModel" type="text" maxlength="200" placeholder="例如 qwen2-vl-7b-instruct / gpt-4o-mini">
<div class="pair"><label for="visionBaseUrl">云端接口地址（留空 = 沿用对话模型）</label><input id="visionBaseUrl" type="url" maxlength="2048" placeholder="https://example.com/v1" spellcheck="false"></div>
<label for="visionApiKey">云端 API 密钥 <span id="vision-key-state" class="hint">尚未读取</span></label>
<input id="visionApiKey" type="password" autocomplete="new-password" maxlength="8192" placeholder="留空保留已保存的密钥">
<label class="check"><input id="clearVisionApiKey" type="checkbox"> 清除识图自己的密钥（回落对话模型那把）</label>
<label class="check"><input id="clearVisionAddress" type="checkbox"> 清除识图自己的地址（本地地址 + 云端接口，回落对话模型）</label>
<label class="check"><input id="lookSendImage" type="checkbox"> 真发图：把截图本身也交给模型，不只是文字描述</label>
<p class="hint">只在<b>模型能看图</b>时才真的发：接 DSH 时看模型声明（没有 image 输入就只发描述）；独立模式问不出来，先点下面那个按钮试一次，接口不收图就自动退回只发描述。开着费 token，图越大越贵；视频通话那种连续截图不会走这条。</p>
<label class="check"><input id="lookVisionWithChat" type="checkbox"> 看图直接用对话模型（不单独跑识图）</label>
<p class="hint">开着：看一眼不再先叫识图出一段描述，截图直接交给<b>对话模型</b>自己看——省一次调用、也省一份钱；他不收图就自动退回「识图出描述」。关着：老样子两段。只管右键「看一眼」这条，<b>定时一眼看和陪伴仍走识图</b>（那边要靠描述判断画面对不对）。</p>
<div class="probe-row"><button id="probeVision" type="button">检测一次：这个模型收图吗</button><span id="probeVisionState" class="hint"></span></div>
<p class="hint">本地 = 本机开着的识图服务（LM Studio、ollama 之类）；云端 = 可以单独填地址与密钥，<b>默认跟随对话</b>——地址、模型名、密钥任一项留空，就用「对话模型」那一份。</p>
<label for="visionHeaders">会话头（每行一条 <code>Key: Value</code>，只对这一项生效；留空 = 不带）</label>
<textarea id="visionHeaders" rows="3" maxlength="4000" spellcheck="false" placeholder="x-whatever-key: 值"></textarea>
</div>
<div class="mpane" data-mpane="voice">
<div class="vtabs" role="tablist">
<button class="vtab is-on" type="button" data-vpick="model">模型直连</button>
<button class="vtab" type="button" data-vpick="tts">本地 TTS</button>
<button class="vtab" type="button" data-vpick="windows">Windows 系统</button>
<button class="vtab" type="button" data-vpick="edge">Edge 在线</button>
</div>
<p class="hint">四块各存一套设置：切过去只换「现在用哪块」，别块的地址、密钥、参考音都不会丢。</p>
<div hidden>
<select id="voiceMode"><option value="off">关</option><option value="local">本地</option><option value="remote">云端</option></select>
<select id="voiceProtocol"><option value="openai">openai</option><option value="sovits">sovits</option><option value="system">system</option><option value="edge">edge</option></select>
</div>
<div class="pair" data-vrow="baseUrl"><label for="voiceBaseUrl">接口地址（留空 = 沿用对话模型）</label><input id="voiceBaseUrl" type="url" maxlength="2048" placeholder="https://example.com/v1" spellcheck="false"></div>
<div class="pair" data-vrow="apiKey"><label for="voiceApiKey">API 密钥 <span id="voice-key-state" class="hint">尚未读取</span></label><input id="voiceApiKey" type="password" autocomplete="new-password" maxlength="8192" placeholder="留空保留已保存的密钥"></div>
<div class="pair" data-vrow="apiKey"><label class="check"><input id="clearVoiceApiKey" type="checkbox"> 清除这块自己的密钥（回落对话模型那把）</label></div>
<div class="pair"><label class="check"><input id="clearVoiceAddress" type="checkbox"> 清除嗓子自己的地址（本地地址 + 接口地址，回落到上面那套默认）</label></div>
<div class="pair" data-vrow="endpoint"><label for="voiceEndpoint">本地地址</label><input id="voiceEndpoint" type="text" maxlength="512" placeholder="http://127.0.0.1:9880"></div>
<label for="voiceModel" id="voiceModelLabel">模型名 / 音色</label><input id="voiceModel" type="text" maxlength="200" placeholder="留空用服务端默认">
<div class="pair" data-vrow="refAudio"><label for="voiceRefAudio">参考音（绝对路径）</label><input id="voiceRefAudio" type="text" maxlength="512" placeholder="D:\\AI\\GPT-SoVITS\\_ref.wav"></div>
<div class="pair" data-vrow="refAudio"><label for="voicePromptText">参考音说的话</label><input id="voicePromptText" type="text" maxlength="500" placeholder="与参考音逐字一致"></div>
<div class="pair"><label for="voiceVolume">播放音量（0–100）</label><input id="voiceVolume" type="range" min="0" max="100" step="5"><span id="voiceVolumeOut" class="test-result"></span></div>
<div class="pair"><label for="voiceStaleSec">排队过期（秒）</label><input id="voiceStaleSec" type="number" min="1" max="600" step="1"><span class="test-result">没轮到的句子超过这么久就作废，内容并进下一句</span></div>
<div class="pair"><label for="voiceGapMs">句子间隔（毫秒）</label><input id="voiceGapMs" type="number" min="0" max="5000" step="100"><span class="test-result">两句之间停多久，0 = 不停</span></div>
<p class="hint">音量只影响「放出来多大声」，不改合成。100 = 原声；0 = 静音（气泡照常）。Windows 自带语音没有音量参数，所以不是 100 时会改用系统媒体播放器播。</p>
<label for="ttsHeaders">会话头（每行一条 <code>Key: Value</code>，只对「模型直连」生效；留空 = 不带）</label>
<textarea id="ttsHeaders" rows="3" maxlength="4000" spellcheck="false" placeholder="x-whatever-key: 值"></textarea>
<p class="hint">GPT-SoVITS 靠「参考音 + 它说的那句话」定音色，两个都要填、且必须对得上；标准接口不用管这两栏。「Windows 自带」离线免费、是机器音；「Edge 在线」不用填地址和 key、要联网。云端时接口地址与密钥可以单独填，留空就沿用对话模型那一份。</p>
</div>
<div class="mpane" data-mpane="asr">
<fieldset><legend>Python 解释器</legend>
<div class="pair"><label for="pythonPath">python.exe 的绝对路径</label><input id="pythonPath" type="text" maxlength="1024" spellcheck="false" placeholder="例如 C:\\Python312\\python.exe；留空 = 用 PATH 里的 python"></div>
<p class="hint">听写靠本机的 Python + faster-whisper。装过多个版本就填那个装过 faster-whisper 的 python.exe；填完保存，下次听写就会用它。选不了文件就直接粘路径。</p>
</fieldset>
<fieldset><legend>听写模型</legend>
<div class="pair"><label for="asrMode">用哪个</label><select id="asrMode"><option value="local">本地模型（faster-whisper）</option><option value="remote">联网模型（OpenAI 兼容 /audio/transcriptions）</option></select></div>
<p class="hint" id="asr-current">当前：还没选听写模型</p>
<p class="hint">本地 = 本机模型目录；联网 = 你填地址、模型名，key 可空。这里不预置任何服务商或默认模型名，填完在下面直接试听。</p>
<div data-asr-row="local">
<div class="pair"><label for="asrLocalRoot">模型目录（填这里再扫描）</label><input id="asrLocalRoot" type="text" maxlength="1024" placeholder="留空 = 自动找（数据目录/models）"><button id="asr-scan" type="button" class="mini">扫描</button></div>
<div class="pair"><label for="asrLocalModel">用哪个模型</label><select id="asrLocalModel"><option value="">（先扫描或填目录）</option></select><span id="asr-scan-state" class="test-result"></span></div>
<p class="hint">找不到模型：先在模型目录里填 faster-whisper 模型所在的那一层（子目录里有 <code>model.bin</code> 或 <code>config.json</code>），再点扫描；留空只会自动找桌宠数据目录下的 <code>models</code>，不写死这台机器的盘符。</p>
</div>
<div data-asr-row="remote">
<div class="pair"><label for="asrBaseUrl">接口地址</label><input id="asrBaseUrl" type="url" maxlength="2048" placeholder="https://你的服务商/v1" spellcheck="false"></div>
<p class="hint">填 base（到 <code>/v1</code>）或完整 <code>.../audio/transcriptions</code> 都认。</p>
<div class="pair"><label for="asrModel">模型名</label><input id="asrModel" type="text" maxlength="200" placeholder="填服务商给的模型名" spellcheck="false"></div>
<label for="asrApiKey">API 密钥 <span id="asr-key-state" class="hint">尚未设置</span></label>
<input id="asrApiKey" type="password" autocomplete="new-password" maxlength="8192" placeholder="可空；留空 = 保留已保存的 key">
<label class="check"><input id="clearAsrApiKey" type="checkbox"> 清除听写用的 key</label>
<p class="hint">联网试听会真发一次请求，可能计费。key 只存在本机配置里，不会写进日志。</p>
</div>
</fieldset>
<fieldset><legend>麦克风与试听</legend>
<div class="pair"><label for="earInputDevice">麦克风</label><select id="earInputDevice"><option value="">系统默认</option></select><button id="ear-mic-refresh" type="button" class="mini">刷新</button></div>
<p class="hint">列的是 Windows 的输入设备，存的是设备名（不是序号，换 USB 口不会错位）。选不到就回系统默认。</p>
<label class="check"><input id="earResident" type="checkbox"> 耳朵常驻：whisper 模型只加载一次</label>
<p class="hint">开着的时候每句听写从 <b>6 秒</b> 降到 <b>3 秒</b>（第一句仍要等模型加载），代价是常驻约 1.5G 内存；闲着 10 分钟会自己收掉。默认关。</p>
<div class="test-row"><button id="asr-env-check" type="button">检查本地环境</button><span id="asr-env-state" class="test-result" role="status" aria-live="polite"></span></div>
<pre id="asr-env-detail" class="test-result"></pre>
<div class="test-row"><button id="ear-test" type="button">录 3 秒试试</button><span id="ear-test-state" class="test-result" role="status" aria-live="polite"></span></div>
<audio id="ear-test-audio" controls hidden></audio>
<pre id="ear-test-text" class="test-result"></pre>
<p class="hint">按当前「本地 / 联网」后端真跑一次；联网可能计费。只录这 3 秒，不常开麦；转写文本和耗时都会显示出来。</p>
</fieldset>
</div>
<div class="mpane" data-mpane="search">
<fieldset><legend>联网查（搜索）</legend>
<div class="pair"><label for="searchProvider">搜索来源</label><select id="searchProvider"><option value="free">免费（抓搜索引擎结果页）</option><option value="deepseek">DeepSeek 搜索（要 key，一条能带六七百字摘要）</option></select></div>
<div class="pair"><label for="searchBaseUrl">接口地址（留空 = https://api.deepseek.com）</label><input id="searchBaseUrl" type="url" maxlength="2048" placeholder="https://api.deepseek.com"></div>
<div class="pair"><label for="searchApiKey">key</label><input id="searchApiKey" type="password" autocomplete="off" maxlength="8192" placeholder="留空 = 保留已保存的那把"><span id="search-key-state" class="hint">没填过</span></div>
<div class="pair"><label for="searchModel">模型（选填，只给兼容别家接口用）</label><input id="searchModel" type="text" maxlength="200" placeholder="DeepSeek 自己不用填"></div>
<label class="check"><input id="clearSearchApiKey" type="checkbox"> 清掉搜索用的 key</label>
<p class="hint"><b>免费</b>是抓必应 / 搜狗 / 360 的结果页（现在 360 优先、会点进前两条读正文），实在抓不到正文才只剩标题和一两句摘要。<b>DeepSeek 搜索</b>走官方 <code>/v1/tools/search</code>，每条结果带 600~800 字长摘要和相关度打分，按次计费（约 0.005 元一次）；没填 key 时自动按免费跑，不会卡住。</p>
<p class="hint">这块跟「模型方案」不联动：切方案不会改搜索来源和 key。</p>
</fieldset>
</div>
</fieldset>
</div>
<div class="gpane" data-gpane="more">
<div class="pair"><label for="contextRollChars">换卷字数（800–20000，越小记得越细）</label><input id="contextRollChars" type="number" min="800" max="20000" step="100"></div>
<div class="pair"><label for="contextCardInject">每次注入几张卡片（1–20）</label><input id="contextCardInject" type="number" min="1" max="20" step="1"></div>
<div class="pair"><label for="mouthQueueMax">嘴边最多排几条（1–10）</label><input id="mouthQueueMax" type="number" min="1" max="10" step="1"></div>
<fieldset><legend>全局快捷键</legend>
<div class="pair"><label for="earHotkey">按住说话</label><input id="earHotkey" type="text" maxlength="32" placeholder="留空 = Alt+T"></div>
<div class="pair"><label for="peekHotkey">看一眼屏幕</label><input id="peekHotkey" type="text" maxlength="32" placeholder="留空 = Alt+G"></div>
<div class="pair"><label for="sayHotkey">说一句</label><input id="sayHotkey" type="text" maxlength="32" placeholder="留空 = Alt+S"></div>
<p class="hint">写成 <code>Alt+T</code> 这种形状（修饰键加主键，可多个修饰键）。留空就用默认；改完保存，桌面壳会自己跟上，不用重启。被别的软件占用时会注册失败，换一个组合试试。</p>
</fieldset>
<fieldset><legend>打断规则（只读）</legend>
<table class="rule-table"><thead><tr><th>等级</th><th>什么时候</th><th>能打断谁</th></tr></thead><tbody>
<tr><td>5</td><td>听一句 / 紧急提醒</td><td>立刻打断，连正在说的 5 也掐</td></tr>
<tr><td>4</td><td>手动（看一眼 / 说一句 / 桥）</td><td>打断 3 / 2 / 1；对 4、5 让路</td></tr>
<tr><td>3</td><td>对话</td><td>打断 2 / 1；对 3 只顶还没开播；对 4、5 让路</td></tr>
<tr><td>2</td><td>主动（陪伴 / 一眼看）</td><td>只打断 1（碎碎念）</td></tr>
<tr><td>1</td><td>碎碎念</td><td>谁都不打断，嘴忙就丢</td></tr>
</tbody></table>
<p class="hint">这是现有的五级台阶，不在设置页改；按住说话的快捷键在上面。听写模型和试听在「模型 → 听写」页。</p>
</fieldset>
</div>
<div class="gpane" data-gpane="watch">
<fieldset><legend>陪伴（看屏幕说话：提示词与评分）</legend>
<p class="hint">她看一眼屏幕，然后按「即时陪伴」的口气说一句。留空 = 用自带的默认提示词。</p>
<label for="watchPrompt">陪伴用的提示词（留空 = 用默认）</label>
<textarea id="watchPrompt" rows="16" maxlength="16000" spellcheck="false" placeholder="留空则使用自带的默认提示词。"></textarea>
<p class="hint">可用占位符：<code>{{persona}}</code> 人设、<code>{{picture}}</code> 图说明、<code>{{window}}</code> 窗口 / 网页 / 视频名、<code>{{bili}}</code> B站剧情梗概（暂未完工）、<code>{{brief}}</code> 现况、<code>{{events}}</code> 最近事件、<code>{{recent}}</code> 刚才的观察、<code>{{said}}</code> 上次开口、<code>{{idle}}</code> 他的状态、<code>{{impNeed}}</code> 这一档的重要性门槛。不要的占位符可以直接删掉。
<button id="watch-prompt-reset" type="button" class="mini">恢复这一栏的默认</button></p>
<label for="subtitleSessData">B站字幕（暂未完工）</label>
<input id="subtitleSessData" type="password" autocomplete="off" maxlength="4096" disabled placeholder="暂未完工">
<label class="check"><input id="clearSubtitleSessData" type="checkbox" disabled> 清除已保存的 SESSDATA（暂未完工）</label>
<p class="hint"><b>暂未完工</b>：这一版先不单独抓 B站字幕。已保存的登录信息不会再用，也不会删；看画面、截图和其他陪伴功能不受影响。</p>
<label for="watchDetailPrompt">「回看」提示词（留空 = 用默认；占位符 <code>{{question}}</code>）</label>
<textarea id="watchDetailPrompt" rows="4" maxlength="4000" spellcheck="false" placeholder="留空则使用自带的默认提示词。"></textarea>
<p class="hint"><button id="watch-detail-reset" type="button" class="mini">恢复这一栏的默认</button></p>
<p class="hint">取景：<b>全屏</b> = 整屏都看；<b>自动</b> = 跟着最前面的那个窗口（每 5 秒看一次，换了就跟着换）；<b>窗口</b> = 只截你在下面选的那个。都只截那一块，裁剪在内存里做。</p>
<div class="pair"><label for="watchMode">取景</label><select id="watchMode"><option value="full">全屏</option><option value="auto">自动（跟着最前面的窗口）</option><option value="window">只截选定的窗口</option></select></div>
<div class="pair"><label for="watchWindowHwnd">选窗口（只有「窗口」模式用）</label><select id="watchWindowHwnd"><option value="0">（没选，按全屏）</option></select> <button id="watch-window-refresh" type="button" class="mini">刷新列表</button></div>
<p class="hint">突变（画面整块换掉）的判定：面积分要到多少、要比上一帧高几倍、两次之间至少隔几秒。数字越大越迟钝。</p>
<div class="pair"><label for="watchCutAbs">突变触发线（0–255）</label><input id="watchCutAbs" type="number" min="1" max="255" step="1"></div>
<div class="pair"><label for="watchCutSpike">要比上一帧高几倍</label><input id="watchCutSpike" type="number" min="1" max="20" step="0.1"></div>
<div class="pair"><label for="watchCutGapSec">突变最短间隔（秒）</label><input id="watchCutGapSec" type="number" min="0" max="60" step="0.1"></div>
<div class="pair"><label for="watchIntegralLight">轻变化灵敏度（越小越敏感）</label><input id="watchIntegralLight" type="number" min="0.5" max="100" step="0.5"></div>
<div class="pair"><label for="watchTalkGapSec">两次开口最短间隔（秒）</label><input id="watchTalkGapSec" type="number" min="2" max="3600" step="1"></div>
<div class="pair"><label for="watchFallbackSec">多久没说话必须说（秒）</label><input id="watchFallbackSec" type="number" min="10" max="36000" step="10"></div>
<div class="pair"><label for="watchStillWidth">兜底图宽（像素）</label><input id="watchStillWidth" type="number" min="320" max="4096" step="32"></div>
<div class="pair"><label for="watchStillHeight">兜底图高（像素）</label><input id="watchStillHeight" type="number" min="200" max="2560" step="20"></div>
<p class="hint">三档节奏：两次出图最短间隔（秒）/ 轻变化累计多少秒就出一张 / 完全没动时多久兜底一张。</p>
<div class="pair"><label for="watchCalmMinGapSec">轻 · 最短间隔</label><input id="watchCalmMinGapSec" type="number" min="1" max="3600" step="1"></div>
<div class="pair"><label for="watchCalmIntegralSec">轻 · 累计秒</label><input id="watchCalmIntegralSec" type="number" min="0.2" max="3600" step="0.1"></div>
<div class="pair"><label for="watchCalmFloorSec">轻 · 兜底秒</label><input id="watchCalmFloorSec" type="number" min="5" max="36000" step="5"></div>
<div class="pair"><label for="watchNormalMinGapSec">正常 · 最短间隔</label><input id="watchNormalMinGapSec" type="number" min="1" max="3600" step="1"></div>
<div class="pair"><label for="watchNormalIntegralSec">正常 · 累计秒</label><input id="watchNormalIntegralSec" type="number" min="0.2" max="3600" step="0.1"></div>
<div class="pair"><label for="watchNormalFloorSec">正常 · 兜底秒</label><input id="watchNormalFloorSec" type="number" min="5" max="36000" step="5"></div>
<div class="pair"><label for="watchDenseMinGapSec">密 · 最短间隔</label><input id="watchDenseMinGapSec" type="number" min="1" max="3600" step="1"></div>
<div class="pair"><label for="watchDenseIntegralSec">密 · 累计秒</label><input id="watchDenseIntegralSec" type="number" min="0.2" max="3600" step="0.1"></div>
<div class="pair"><label for="watchDenseFloorSec">密 · 兜底秒</label><input id="watchDenseFloorSec" type="number" min="5" max="36000" step="5"></div>
<div class="test-row"><button id="watch-stats-btn" type="button">看一眼最近 20 张</button><span id="watch-stats-status" class="test-result" role="status" aria-live="polite"></span></div>
<table id="watch-stats-table" hidden><thead><tr><th>时间</th><th>类型</th><th>分数</th><th>识图</th><th>说了没</th></tr></thead><tbody></tbody></table>
<p class="hint">面板读的是当天 <code>logs\陪伴\日期.jsonl</code>：分数是这一眼的变化分，识图是拿到笔记用了多久，「说了没」会写明是被间隔挡了还是她选择不说。</p>
</fieldset>
</div>
<p class="hint">改完保存会重启桌面小窗（约一秒），网页里的形象不受影响。</p>
<footer><button id="save" type="submit">保存设置</button><p id="status" role="status" aria-live="polite">正在读取设置…</p></footer>
</form></main></body></html>
`;

export const petSettingsStyle = `:root{--blue:#1b5f8a;--blue-soft:#edf5fa;--ink:#22313b;--muted:#6d7f8b;--line:#d8e3ea;--bg:#f6fafc}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 "Microsoft YaHei",system-ui,sans-serif}
main{max-width:760px;margin:28px auto;padding:0 18px 36px}header{padding:0 8px 16px}
.fish{font-size:26px;display:block;margin-bottom:8px}.local{margin:0;color:var(--muted);font-size:13px;letter-spacing:.04em}
h1{margin:4px 0 8px;font-size:27px;color:var(--blue)}.intro{margin:0;color:var(--muted);font-size:14px}
a{color:var(--blue)}form{background:#fff;border:1px solid var(--line);border-radius:12px;padding:6px 22px 16px;box-shadow:0 2px 10px rgba(27,95,138,.05)}
fieldset{border:0;border-top:1px solid var(--line);margin:0;padding:14px 0 6px}fieldset:first-of-type{border-top:0}
legend{font-weight:700;color:var(--blue);padding:0 0 2px}
label{display:block;margin:8px 0 3px;font-size:13px;color:var(--muted)}
input[type=text],input[type=number],input[type=url],input[type=password],textarea,select{width:100%;min-height:34px;padding:5px 9px;border:1px solid var(--line);border-radius:6px;font-size:14px;color:var(--ink);background:#fff}
textarea{min-height:110px;resize:vertical;font-family:inherit;line-height:1.55}
input:focus,select:focus{outline:2px solid var(--blue-soft);border-color:var(--blue)}
.pair{display:inline-block;width:calc(50% - 8px);vertical-align:top;margin-right:12px}
.pair:nth-of-type(even){margin-right:0}
label.check{display:flex;align-items:center;gap:8px;margin:10px 0 2px;color:var(--ink);font-size:14px}
label.check input{width:16px;height:16px}
.hint{color:var(--muted);font-size:12.5px;margin:10px 0 0;line-height:1.55}
.test-row{display:flex;align-items:center;gap:12px;margin:10px 0 2px;flex-wrap:wrap}
#test-btn{background:#fff;color:var(--blue);border:1.5px solid var(--blue);min-height:34px;padding:4px 16px;font-size:13.5px;border-radius:6px;cursor:pointer;font-weight:600}
.test-result{font-size:13px;flex:1 1 180px;min-height:20px}.test-success{color:#1a7f37;font-weight:600}.test-error{color:#cf222e}
footer{display:flex;align-items:center;gap:16px;margin-top:18px;flex-wrap:wrap}
#save{background:var(--blue);color:#fff;border:0;min-height:38px;padding:7px 24px;font-size:15px;border-radius:6px;cursor:pointer;font-weight:600}
#save:disabled{opacity:.6;cursor:wait}
button.mini{background:#fff;color:var(--blue);border:1.5px solid var(--blue);min-height:30px;padding:3px 12px;font-size:13px;border-radius:6px;cursor:pointer;font-weight:600;margin-top:6px}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 2px;border-bottom:1px solid var(--line);padding-bottom:8px}
.tab{background:#fff;color:var(--muted);border:1px solid var(--line);border-radius:6px 6px 0 0;padding:5px 14px;font-size:13.5px;cursor:pointer;font-weight:600}
.tab.is-on{color:#fff;background:var(--blue);border-color:var(--blue)}
.tabpane{display:none}.tabpane.is-on{display:block}.mtabs{display:flex;gap:.35rem;margin:.2rem 0 .7rem}.mtab{border:1px solid #cbd5e1;background:#fff;border-radius:.55rem;padding:.28rem .8rem;font:inherit;font-size:.9rem;color:#475569;cursor:pointer}.mtab.is-on{background:#e0edff;border-color:#93c5fd;color:#1d4ed8;font-weight:600}.mpane{display:none}.mpane.is-on{display:block}
.gtabs{display:flex;gap:6px;margin:14px 0 0;flex-wrap:wrap}
.gtab{padding:7px 14px;border:1px solid var(--line);border-radius:8px 8px 0 0;background:#fff;color:var(--muted);font:inherit;cursor:pointer}
.gtab.is-on{background:var(--blue-soft);color:var(--blue);border-bottom-color:var(--blue-soft);font-weight:600}
.gpane{display:none}.gpane.is-on{display:block}.vtabs{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 10px}.vtab{border:1px solid #c9d8ea;background:#f2f8ff;color:#1f4f8f;border-radius:8px;padding:5px 10px;font:inherit;cursor:pointer}.vtab.is-on{background:#2e7cd6;border-color:#2e7cd6;color:#fff}
.hint-drag{position:relative;height:170px;margin:8px 0 4px;border:1px dashed var(--line);border-radius:10px;background:linear-gradient(180deg,#f6fbff,#eaf3fb);overflow:hidden;touch-action:none}
.hint-body{position:absolute;left:26px;top:34px;width:74px;height:104px;border-radius:10px;background:#cfe3f5}
.hint-body::after{content:"身体";position:absolute;inset:0;display:flex;align-items:center;justify-content:center;color:#5a6b84;font-size:12px}
.hint-bub{position:absolute;left:112px;top:46px;padding:3px 9px;border-radius:9px;background:rgba(18,34,58,.72);color:#eaf4ff;font-size:13px;cursor:grab;user-select:none;white-space:nowrap}
.hint-bub:active{cursor:grabbing}
/* 模型方案页签（哥哥 11-11 m19534）：选中即生效，所以做成"一排卡片"，不是下拉 */
.profile-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:12px 0 4px}
.profile-row[hidden]{display:none}
.profile-label{font-size:13px;color:var(--muted);font-weight:600}
.ptabs{display:flex;gap:6px;flex-wrap:wrap}
.ptab{background:#fff;color:var(--muted);border:1px solid var(--line);border-radius:999px;padding:5px 14px;font-size:13.5px;cursor:pointer;font-weight:600}
.ptab.is-on{color:#fff;background:var(--blue);border-color:var(--blue)}
.ptab:disabled{opacity:.55;cursor:default}
.profile-mini{background:#fff;color:var(--muted);border:1px solid var(--line);border-radius:8px;padding:5px 10px;font-size:12.5px;cursor:pointer}
.profile-mini:hover{color:var(--blue);border-color:var(--blue)}
.rule-table{width:100%;border-collapse:collapse;font-size:12.5px;margin:6px 0}
.rule-table th,.rule-table td{border-bottom:1px solid var(--line);padding:4px 6px;text-align:left;vertical-align:top}
.rule-table th{color:var(--muted);font-weight:600}
#ear-test-audio{width:100%;margin-top:8px}
#watch-stats-table{width:100%;border-collapse:collapse;font-size:12.5px;margin-top:10px}
#watch-stats-table th,#watch-stats-table td{border-bottom:1px solid var(--line);padding:4px 6px;text-align:left}
#watch-stats-table th{color:var(--muted);font-weight:600}#status{margin:0;font-size:13px;color:var(--muted);flex:1 1 200px}
#status[data-error=true]{color:#a13b30}#status[data-ok=true]{color:#1a7f37;font-weight:600}
@media(max-width:560px){main{margin:18px auto}.pair{width:100%;margin-right:0}footer{flex-direction:column;align-items:stretch}#save{width:100%}}
`;

export const petSettingsScript = `
'use strict';
(() => {
  const token = new URLSearchParams(location.hash.slice(1)).get('token') || '';
  history.replaceState(null, '', location.pathname);
  const get = (id) => document.getElementById(id);
  const form = get('settings');
  const save = get('save');
  const status = get('status');
  const testBtn = get('test-btn');
  const testResult = get('test-result');
  const PET = '/standalone-pet/settings';
  const AI = '/standalone-ai/settings';
  const PROFILES = '/standalone-pet/profiles';
  const AUDIO_INPUTS = '/standalone-pet/audio-inputs';
  const ASR_MODELS = '/standalone-pet/asr-models';
  const ASR_ENV = '/standalone-pet/asr-env';
  const ASR_TEST = '/standalone-pet/asr-test';
  // 【汐儿 · 11-16】窗口列表的路由单独一个常量：之前这里手滑写了不存在的 ROUTE，
  // fetch 直接 ReferenceError，又被 loadWindows 里的空 catch 吞掉 → 下拉永远是空的。
  const WINDOWS = '/dsh-pet-7340/windows';
  // 【汐儿 · 11-16 m21833】提示气泡的偏移量：顶部声明，fillPet / 拖拽 / 提交都用这一份
  const hintPos = { x: 0, y: 0 };
  // 【汐儿 · 11-16 下午修】基准点也必须在这里声明：初始化时 showHint() 在 658 行之前就被调用过，
  // 原来 HINT_BASE 写在下面，const 的暂时性死区直接抛 ReferenceError，整个脚本当场死掉——
  // 表现就是「设置全都不见了 + 字号位置改了不生效」。别再把它挪回下面。
  const HINT_BASE = { left: 112, top: 46 };
  // 本地后端参数备忘（哥哥 11-03 报：本地 → 云端 → 再切回本地，地址和模型都被清空要重填）。
  // 服务端一次只存一种后端，切到云端后本地那份就从配置里消失了；页面这边切走前记一份、
  // 切回来时补回空栏即可。存在 localStorage，关掉设置页再打开也还在。
  const MEMO_KEY = 'body-of-fish.local-backend.memo';
  const memo = (() => {
    try { const raw = JSON.parse(localStorage.getItem(MEMO_KEY) || '{}'); return raw && typeof raw === 'object' ? raw : {}; }
    catch { return {}; }
  })();
  const saveMemo = () => { try { localStorage.setItem(MEMO_KEY, JSON.stringify(memo)); } catch { /* 无痕模式写不了，忽略 */ } };
  function message(text, kind) { status.textContent = text; status.dataset.error = String(kind === 'error'); status.dataset.ok = String(kind === 'ok'); }
  async function request(path, method, body) {
    const response = await fetch(path, {
      method, credentials: 'omit', cache: 'no-store', redirect: 'error',
      headers: { 'X-DSH-Pet-Token': token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      if (response.status === 403) throw new Error('打开凭据已失效。请从桌宠菜单重新打开设置。');
      if (response.status === 429) throw new Error('保存过于频繁，请稍等一分钟再试。');
      const detail = await response.json().catch(() => ({}));
      throw new Error(detail.error || '保存失败，请稍后再试');
    }
    return response.json();
  }
  // 一页到底，但配置还是两份：外观/人格/看图/声音在宠物配置里，对话模型在 AI 设置里。
  // 页面是一次提交，脚本替用户分两次写——任何一步失败都明确报出来，不假装"都保存好了"。
  // 游戏陪伴那一组（数字框统一按 number 收）
  const WATCH_NUMBERS = ['watchCutAbs', 'watchCutSpike', 'watchCutGapSec', 'watchIntegralLight',
    'watchTalkGapSec', 'watchFallbackSec',
    'watchStillWidth', 'watchStillHeight', 'watchCalmMinGapSec', 'watchCalmIntegralSec', 'watchCalmFloorSec',
    'watchNormalMinGapSec', 'watchNormalIntegralSec', 'watchNormalFloorSec',
    'watchDenseMinGapSec', 'watchDenseIntegralSec', 'watchDenseFloorSec'];
  let watchDefaults = null;
  const texts = ['name', 'fontFamily', 'corner', 'persona', 'protocol', 'baseUrl', 'model',
    'visionMode', 'visionEndpoint', 'visionModel', 'voiceMode', 'voiceProtocol', 'voiceEndpoint',
    'voiceModel', 'voiceRefAudio', 'voicePromptText'];
  const numbers = ['size', 'marginX', 'marginY', 'fontSize', 'gravity', 'restitution', 'groundFriction',
    'throwPower', 'maxTokens'];
  const flags = ['desktopVisible', 'fixedEnabled', 'confineToScreen', 'followPet', 'ceilingBounce', 'enabled', 'earResident'];
  // 【汐儿 · 11-17 第 5 批（三）】嗓子四块：页签切换 + 每块各存一份
  var VOICE_PICKS = ['model', 'tts', 'windows', 'edge'];
  var voicePickNow = 'model';
  var voiceDraft = {};
  /** 四块各自有没有存过密钥（密钥本身不回显） */
  var voicePresetKeys = {};
  // 【11-25 体检】页面读到的那份配置的版本戳：保存时带回去，磁盘变了就 409（双开互相覆盖）
  var configRevision = '';
  function saveVoiceInputs() {
    var d = voiceDraft[voicePickNow] || (voiceDraft[voicePickNow] = {});
    d.endpoint = get('voiceEndpoint').value.trim();
    d.model = get('voiceModel').value.trim();
    d.refAudioPath = get('voiceRefAudio').value.trim();
    d.promptText = get('voicePromptText').value.trim();
    d.baseUrl = get('voiceBaseUrl').value.trim();
    var key = get('voiceApiKey').value.trim();
    if (key !== '') d.apiKey = key;
  }
  function loadVoiceInputs() {
    var d = voiceDraft[voicePickNow] || {};
    get('voiceEndpoint').value = d.endpoint || '';
    get('voiceModel').value = d.model || '';
    get('voiceRefAudio').value = d.refAudioPath || '';
    get('voicePromptText').value = d.promptText || '';
    get('voiceBaseUrl').value = d.baseUrl || '';
    get('voiceApiKey').value = '';
    var keyState = get('voice-key-state');
    if (keyState) keyState.textContent = voicePresetKeys[voicePickNow] ? '已保存 · 不回显' : '尚未设置';
    get('clearVoiceApiKey').checked = false;
    get('clearVoiceAddress').checked = false;
  }
  var VOICE_ROWS = { model: ['baseUrl', 'apiKey'], tts: ['endpoint', 'refAudio'], windows: [], edge: [] };
  var VOICE_MODEL_LABEL = {
    model: 'TTS 模型名',
    tts: '音色名（GPT-SoVITS 的模型）',
    windows: '音色（留空用系统默认，例如 Microsoft Huihui Desktop）',
    edge: '音色（留空用默认，例如 zh-CN-XiaoxiaoNeural）',
  };
  function showVoicePick(pick) {
    if (VOICE_PICKS.indexOf(pick) < 0) pick = 'model';
    if (pick !== voicePickNow) saveVoiceInputs();
    voicePickNow = pick;
    var tabs = document.querySelectorAll('.vtab');
    for (var i = 0; i < tabs.length; i += 1) {
      tabs[i].classList.toggle('is-on', tabs[i].getAttribute('data-vpick') === pick);
    }
    var rows = document.querySelectorAll('[data-vrow]');
    for (var j = 0; j < rows.length; j += 1) {
      var kind = rows[j].getAttribute('data-vrow');
      rows[j].style.display = VOICE_ROWS[pick].indexOf(kind) >= 0 ? '' : 'none';
    }
    var label = get('voiceModelLabel');
    if (label) label.textContent = VOICE_MODEL_LABEL[pick];
    loadVoiceInputs();
    get('voiceMode').value = pick === 'model' ? 'remote' : 'local';
    get('voiceProtocol').value = pick === 'model' ? 'openai' : pick === 'tts' ? 'sovits' : pick === 'windows' ? 'system' : 'edge';
  }
  function seedVoiceDraft(data) {
    voiceDraft = {};
    voicePresetKeys = (data && data.voicePresetKeys) || {};
    var presets = data && data.voicePresets ? data.voicePresets : {};
    for (var i = 0; i < VOICE_PICKS.length; i += 1) {
      var key = VOICE_PICKS[i];
      voiceDraft[key] = presets[key] ? JSON.parse(JSON.stringify(presets[key])) : {};
    }
    var pick = data && data.voicePick ? data.voicePick : 'model';
    var live = voiceDraft[pick] || (voiceDraft[pick] = {});
    var fillIfEmpty = function (name, value) { if (!live[name] && value) live[name] = value; };
    fillIfEmpty('endpoint', data ? data.voiceEndpoint : '');
    fillIfEmpty('model', data ? data.voiceModel : '');
    fillIfEmpty('baseUrl', data ? data.voiceBaseUrl : '');
    fillIfEmpty('refAudioPath', data ? data.voiceRefAudio : '');
    fillIfEmpty('promptText', data ? data.voicePromptText : '');
    voicePickNow = 'model';
    showVoicePick(pick);
  }

  function fillPet(data) {
    configRevision = typeof data.revision === 'string' ? data.revision : '';
    for (const id of ['name', 'fontFamily', 'corner', 'persona', 'visionMode', 'visionEndpoint', 'visionModel',
      'visionBaseUrl', 'voiceHeaders', 'ttsHeaders', 'voiceMode', 'voiceProtocol', 'voiceEndpoint', 'voiceModel', 'voiceBaseUrl',
      'voiceRefAudio', 'voicePromptText', 'voiceVolume', 'voiceStaleSec', 'voiceGapMs',
      'contextRollChars', 'contextCardInject', 'mouthQueueMax',
      'searchBaseUrl', 'searchModel', 'pythonPath', 'asrLocalRoot', 'asrLocalModel', 'asrBaseUrl', 'asrModel',
      'earInputDevice', 'earHotkey', 'peekHotkey', 'sayHotkey']) {
      const el = get(id); if (el && data[id] !== undefined) el.value = String(data[id]);
    }
    // 联网查的来源 + 「key 有没有填过」（key 本身不回显，输入框清空、清空勾选框复位）
    const sourceSel = get('searchProvider');
    if (sourceSel) sourceSel.value = data.searchProvider === 'deepseek' ? 'deepseek' : 'free';
    const searchState = get('search-key-state');
    if (searchState) searchState.textContent = data.hasSearchApiKey === true ? '已保存 · 不回显' : '没填过（按免费跑）';
    const searchKeyInput = get('searchApiKey'); if (searchKeyInput) searchKeyInput.value = '';
    const clearSearch = get('clearSearchApiKey'); if (clearSearch) clearSearch.checked = false;
    // 嗓子四块：先把四份草稿装好，再按当前那块铺到控件上
    seedVoiceDraft(data);
    // 密钥不回显：只报「有没有」，输入框清空，勾选框复位
    for (const cap of ['vision', 'voice']) {
      const state = get(cap + '-key-state');
      if (state) state.textContent = data['has' + cap[0].toUpperCase() + cap.slice(1) + 'Key'] ? '已保存 · 不回显' : '沿用对话模型';
      const input = get(cap + 'ApiKey'); if (input) input.value = '';
      const clear = get('clear' + cap[0].toUpperCase() + cap.slice(1) + 'ApiKey'); if (clear) clear.checked = false;
      const clearAddr = get('clear' + cap[0].toUpperCase() + cap.slice(1) + 'Address'); if (clearAddr) clearAddr.checked = false;
    }
    for (const id of ['size', 'marginX', 'marginY', 'fontSize', 'gravity', 'restitution', 'groundFriction', 'throwPower']) {
      const el = get(id); if (el && data[id] !== undefined) el.value = String(data[id]);
    }
    for (const id of ['desktopVisible', 'fixedEnabled', 'confineToScreen', 'followPet', 'ceilingBounce', 'earResident', 'lookSendImage', 'lookVisionWithChat']) {
      const el = get(id); if (el) el.checked = data[id] === true;
    }
    // 听写：模式、本地模型下拉、key 状态；地址/模型已在上面按文本框回填
    const asrModeSel = get('asrMode');
    if (asrModeSel) asrModeSel.value = data.asrMode === 'remote' ? 'remote' : 'local';
    const asrKeyState = get('asr-key-state');
    if (asrKeyState) asrKeyState.textContent = data.hasAsrApiKey === true ? '已保存 · 不回显' : '尚未设置';
    const asrKeyInput = get('asrApiKey'); if (asrKeyInput) asrKeyInput.value = '';
    const clearAsr = get('clearAsrApiKey'); if (clearAsr) clearAsr.checked = false;
    const asrModelSel = get('asrLocalModel');
    if (asrModelSel) {
      asrModelSel.innerHTML = '<option value="">（先扫描或填目录）</option>';
      const savedModel = typeof data.asrLocalModel === 'string' ? data.asrLocalModel : '';
      if (savedModel) {
        const opt = document.createElement('option');
        opt.value = savedModel; opt.textContent = savedModel; opt.selected = true;
        asrModelSel.appendChild(opt);
      }
    }
    const micSel = get('earInputDevice');
    if (micSel && typeof data.earInputDevice === 'string' && data.earInputDevice) {
      if (!Array.prototype.some.call(micSel.options, (o) => o.value === data.earInputDevice)) {
        const opt = document.createElement('option');
        opt.value = data.earInputDevice; opt.textContent = data.earInputDevice;
        micSel.appendChild(opt);
      }
      micSel.value = data.earInputDevice;
    }
    showAsrMode();
    void loadAsrModels();
    // 探测结果只在这次页面里有效：重新读配置就把「不收图」的假锁解开，别让旧结论卡住开关
    {
      const state = get('probeVisionState'); if (state) state.textContent = '';
      const box = get('lookSendImage'); if (box) box.disabled = false;
    }
    // 陪伴：四套提示词留空 = 用默认；数字原样回填；默认值留着给「恢复这一栏」
    for (const id of ['watchPrompt', 'watchDetailPrompt']) {
      const el = get(id); if (el) el.value = typeof data[id] === 'string' ? data[id] : '';
    }
    for (const id of WATCH_NUMBERS) {
      const el = get(id); if (el && data[id] !== undefined && data[id] !== null) el.value = String(data[id]);
    }
    const modeSel = get('watchMode');
    if (modeSel) modeSel.value = typeof data.watchMode === 'string' ? data.watchMode : 'auto';
    hintPos.x = Number(data.hintX ?? 0) || 0;
    hintPos.y = Number(data.hintY ?? 0) || 0;
    const hintSizeInput = get('hintSize');
    if (hintSizeInput) hintSizeInput.value = String(data.hintSize ?? 15);
    if (typeof showHint === 'function') showHint();
    const hwndSel = get('watchWindowHwnd');
    if (hwndSel && data.watchWindowHwnd !== undefined) {
      const want = String(data.watchWindowHwnd);
      if (want !== '0' && !Array.prototype.some.call(hwndSel.options, (o) => o.value === want)) {
        const opt = document.createElement('option');
        opt.value = want;
        opt.textContent = '（上次选的窗口 ' + want + '）';
        hwndSel.appendChild(opt);
      }
      hwndSel.value = want;
    }
    const sess = get('subtitleSessData');
    if (sess) {
      // 【汐儿 · 12-03】B站字幕暂未完工：不显示旧凭证，也不给入口改。
      sess.value = '';
      sess.disabled = true;
      sess.placeholder = '暂未完工';
      const clear = get('clearSubtitleSessData');
      if (clear) {
        clear.checked = false;
        clear.disabled = true;
      }
    }
    if (data.watchPromptDefault || data.watchDetailPromptDefault) {
      watchDefaults = {
        game: String(data.watchPromptDefault || ''),
        detail: String(data.watchDetailPromptDefault || ''),
      };
    }
  }
  function fillAi(ai) {
    for (const id of ['protocol', 'baseUrl', 'model', 'maxTokens']) {
      if (ai[id] !== undefined) get(id).value = String(ai[id]);
    }
    get('enabled').checked = ai.enabled === true;
    get('key-state').textContent = ai.hasKey ? '已保存 · 不回显' : '尚未设置';
    if (get('extraHeaders')) get('extraHeaders').value = formatExtraHeaders(ai.extraHeaders);
    get('apiKey').value = '';
    get('clearApiKey').checked = false;
  }
  // 本地后端参数备忘：从本地切到云端前记下「本地地址 / 模型名」，切回本地时补回空栏
  function wireLocalMemo() {
    for (const cap of ['vision', 'voice']) {
      const mode = get(cap + 'Mode'); const endpoint = get(cap + 'Endpoint'); const model = get(cap + 'Model');
      if (!mode || !endpoint || !model) continue;
      const remember = () => {
        const saved = memo[cap] || {};
        memo[cap] = {
          endpoint: endpoint.value.trim() || saved.endpoint || '',
          model: model.value.trim() || saved.model || '',
        };
        saveMemo();
      };
      const restore = () => {
        const saved = memo[cap] || {};
        if (endpoint.value.trim() === '' && saved.endpoint) endpoint.value = saved.endpoint;
        if (model.value.trim() === '' && saved.model) model.value = saved.model;
      };
      let last = mode.value;
      if (last === 'local') remember(); // 页面一打开就是本地：先把现有值记一份
      mode.addEventListener('change', () => {
        if (last === 'local' && mode.value !== 'local') remember();
        if (mode.value === 'local') restore();
        last = mode.value;
      });
    }
  }
  /** 数字框：空 = 不发这个字段；填了非数字就发 NaN（服务端会点名报错，不会静默存 0） */
  function numOrUndef(id) {
    const el = get(id);
    if (!el || el.value.trim() === '') return undefined;
    return Number(el.value);
  }
  function petBody() {
    const body = {
      name: get('name').value.trim(), size: Number(get('size').value),
      desktopVisible: get('desktopVisible').checked, fixedEnabled: get('fixedEnabled').checked,
      corner: get('corner').value, marginX: Number(get('marginX').value), marginY: Number(get('marginY').value),
      confineToScreen: get('confineToScreen').checked, fontFamily: get('fontFamily').value,
      fontSize: Number(get('fontSize').value), followPet: get('followPet').checked,
      hintX: Math.round(hintPos.x), hintY: Math.round(hintPos.y), hintSize: Number(get('hintSize').value),
      gravity: Number(get('gravity').value), restitution: Number(get('restitution').value),
      groundFriction: Number(get('groundFriction').value), throwPower: Number(get('throwPower').value),
      ceilingBounce: get('ceilingBounce').checked, earResident: get('earResident').checked,
      earInputDevice: get('earInputDevice') ? get('earInputDevice').value : '',
      pythonPath: get('pythonPath') ? get('pythonPath').value.trim() : undefined,
      asrMode: get('asrMode') ? get('asrMode').value : undefined,
      asrLocalRoot: get('asrLocalRoot') ? get('asrLocalRoot').value.trim() : undefined,
      asrLocalModel: get('asrLocalModel') ? get('asrLocalModel').value : undefined,
      asrBaseUrl: get('asrBaseUrl') ? get('asrBaseUrl').value.trim() : undefined,
      asrModel: get('asrModel') ? get('asrModel').value.trim() : undefined,
      clearAsrApiKey: get('clearAsrApiKey') ? get('clearAsrApiKey').checked : undefined,
      lookSendImage: get('lookSendImage').checked,
      lookVisionWithChat: get('lookVisionWithChat').checked,
      persona: get('persona').value.trim(),
      visionMode: get('visionMode').value, visionEndpoint: get('visionEndpoint').value.trim(),
      visionModel: get('visionModel').value.trim(), voiceMode: get('voiceMode').value,
      visionBaseUrl: get('visionBaseUrl').value.trim(), clearVisionApiKey: get('clearVisionApiKey').checked,
      clearVisionAddress: get('clearVisionAddress').checked,
      visionHeaders: get('visionHeaders').value, ttsHeaders: get('ttsHeaders').value,
      voiceProtocol: get('voiceProtocol').value, voiceEndpoint: get('voiceEndpoint').value.trim(),
      voiceModel: get('voiceModel').value.trim(), voiceRefAudio: get('voiceRefAudio').value.trim(),
      voicePromptText: get('voicePromptText').value.trim(),
      voiceVolume: Number(get('voiceVolume').value),
      // 空输入框 = 这次不改（别让 Number('') 变成 0，整页被 400 挡回来）
      contextRollChars: numOrUndef('contextRollChars'),
      contextCardInject: numOrUndef('contextCardInject'),
      mouthQueueMax: numOrUndef('mouthQueueMax'),
      voiceStaleSec: numOrUndef('voiceStaleSec'),
      voiceGapMs: numOrUndef('voiceGapMs'),
      voiceBaseUrl: get('voiceBaseUrl').value.trim(), clearVoiceApiKey: get('clearVoiceApiKey').checked,
      clearVoiceAddress: get('clearVoiceAddress').checked,
      // 快捷键：留空 = 用默认（Alt+T / Alt+G / Alt+S），写成空串交给后端删键
      earHotkey: get('earHotkey').value.trim(), peekHotkey: get('peekHotkey').value.trim(),
      sayHotkey: get('sayHotkey').value.trim(),
      // 联网查的来源（11-22 m35769）：来源 + 地址 + 模型，key 只在非空时提交（空 = 保留）
      searchProvider: get('searchProvider') ? get('searchProvider').value : undefined,
      searchBaseUrl: get('searchBaseUrl') ? get('searchBaseUrl').value.trim() : undefined,
      searchModel: get('searchModel') ? get('searchModel').value.trim() : undefined,
      clearSearchApiKey: get('clearSearchApiKey') ? get('clearSearchApiKey').checked : undefined,
      watchPrompt: get('watchPrompt') ? get('watchPrompt').value : undefined,
      watchMode: get('watchMode') ? get('watchMode').value : undefined,
      watchWindowHwnd: get('watchWindowHwnd') ? Number(get('watchWindowHwnd').value) : undefined,
      watchDetailPrompt: get('watchDetailPrompt') ? get('watchDetailPrompt').value : undefined,
      subtitleSessData: get('subtitleSessData') ? get('subtitleSessData').value.trim() : undefined,
      clearSubtitleSessData: get('clearSubtitleSessData') ? get('clearSubtitleSessData').checked : undefined,
      baseRevision: configRevision,
    };
    for (const id of WATCH_NUMBERS) {
      const value = numOrUndef(id); if (value !== undefined) body[id] = value;
    }
    // 密钥只在非空时提交（空 = 保留已保存的那把）
    const visionKey = get('visionApiKey').value; if (visionKey) body.visionApiKey = visionKey;
    const voiceKey = get('voiceApiKey').value; if (voiceKey) body.voiceApiKey = voiceKey;
    const searchKeyEl = get('searchApiKey');
    if (searchKeyEl && searchKeyEl.value) body.searchApiKey = searchKeyEl.value;
    const asrKeyEl = get('asrApiKey');
    if (asrKeyEl && asrKeyEl.value) body.asrApiKey = asrKeyEl.value;
    // 嗓子四块：当前这块 + 四块的草稿一起送（服务端按 pick 套用，别块的字段不丢）
    saveVoiceInputs();
    body.voicePick = voicePickNow;
    body.voicePresets = voiceDraft;
    return body;
  }
  /** 「Key: Value」一行一条 → 对象；坏行忽略。 */
  function readExtraHeaders() {
    const out = {};
    const raw = get('extraHeaders') ? get('extraHeaders').value : '';
    String(raw).split(/\\r?\\n/u).forEach(function (line) {
      const text = line.trim();
      if (text === '') return;
      const at = text.indexOf(':');
      if (at <= 0) return;
      const key = text.slice(0, at).trim();
      const value = text.slice(at + 1).trim();
      if (key !== '') out[key] = value;
    });
    return out;
  }
  /** 对象 → 「Key: Value」多行，回填用。 */
  function formatExtraHeaders(headers) {
    if (!headers || typeof headers !== 'object') return '';
    return Object.keys(headers).map(function (k) { return k + ': ' + String(headers[k]); }).join('\\n');
  }
  function aiBody() {
    return {
      protocol: get('protocol').value, baseUrl: get('baseUrl').value.trim(), model: get('model').value.trim(),
      extraHeaders: readExtraHeaders(),
      apiKey: get('apiKey').value, clearApiKey: get('clearApiKey').checked,
      enabled: get('enabled').checked, maxTokens: Number(get('maxTokens').value),
    };
  }
  get('clearApiKey').addEventListener('change', () => {
    get('apiKey').disabled = get('clearApiKey').checked;
    if (get('clearApiKey').checked) { get('apiKey').value = ''; get('enabled').checked = false; }
  });
  if (testBtn && testResult) {
    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      testResult.className = 'test-result';
      testResult.textContent = '正在测试连接，请稍候…';
      try {
        const response = await fetch('/standalone-ai/test', {
          method: 'POST', credentials: 'omit', cache: 'no-store',
          headers: { 'X-DSH-Pet-Token': token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ protocol: get('protocol').value, baseUrl: get('baseUrl').value.trim(),
            model: get('model').value.trim(), apiKey: get('apiKey').value.trim() }),
        });
        const data = await response.json();
        if (data.ok) {
          testResult.className = 'test-result test-success';
          testResult.textContent = '✓ ' + data.message + (data.reply ? '（回复：' + data.reply + '）' : '');
        } else {
          testResult.className = 'test-result test-error';
          testResult.textContent = '✗ ' + (data.message || data.error || '测试失败');
        }
      } catch (error) {
        testResult.className = 'test-result test-error';
        testResult.textContent = '✗ 请求异常：' + (error && error.message ? error.message : String(error));
      } finally { testBtn.disabled = false; }
    });
  }
  // 【11-25 任务 5】「检测一次」：独立模式的模型元数据里没有 inputModalities，
  // 只能真发一张小图问接口收不收。说不收就把「真发图」勾掉并锁住，等换模型再测。
  {
    const probeBtn = get('probeVision');
    const probeState = get('probeVisionState');
    if (probeBtn && probeState) {
      probeBtn.addEventListener('click', async () => {
        probeBtn.disabled = true;
        probeState.className = 'hint';
        probeState.textContent = '正在发一张小图试探…';
        try {
          const response = await fetch('/standalone-ai/test', {
            method: 'POST', credentials: 'omit', cache: 'no-store',
            headers: { 'X-DSH-Pet-Token': token, 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: 'vision' }),
          });
          const data = await response.json();
          const yes = data.ok === true && data.supportsImages === true;
          const no = data.ok === true && data.supportsImages === false;
          probeState.className = 'hint' + (no ? ' test-error' : '');
          probeState.textContent = (yes ? '✓ ' : no ? '✗ ' : '· ') + (data.message || data.error || '没测出结果');
          const box = get('lookSendImage');
          if (box) {
            if (no) { box.checked = false; box.disabled = true; }
            else box.disabled = false;
          }
        } catch (error) {
          probeState.className = 'hint test-error';
          probeState.textContent = '✗ 请求异常：' + (error && error.message ? error.message : String(error));
        } finally { probeBtn.disabled = false; }
      });
    }
  }
  async function load() {
    if (!token) throw new Error('请从桌宠菜单或本机启动器打开设置，以获得本次运行的访问凭据。');
    // 【汐儿 · 11-16 m22720】以前读宠物设置失败会被吞成空对象 → 表单退回默认值，
    // 哥哥在半空表单上点保存，等于拿一份残缺数据去撞校验。读不到就明说。
    const [ai, pet] = await Promise.all([request(AI, 'GET'), request(PET, 'GET')]);
    fillPet(pet);
    fillAi(ai);
    void loadAudioInputs();
    message('设置只在本机保存。', null);
  }
  async function doSave() {
    if (!form.reportValidity()) return false;
    save.disabled = true;
    message('正在保存…', null);
    const pet = petBody();
    const ai = aiBody();
    get('apiKey').value = '';
    try {
      // 两次写：宠物配置（外观/人格/看图/声音）与 AI 设置（对话模型）。失败就明说哪一步。
      const savedPet = await request(PET, 'POST', pet);
      try {
        const savedAi = await request(AI, 'POST', ai);
        fillPet(savedPet); fillAi(savedAi);
      } catch (error) {
        fillPet(savedPet);
        throw new Error('外观等已保存，但对话模型没存上：' + (error && error.message ? error.message : String(error)));
      }
      get('apiKey').disabled = false;
      // 顺手把这一套记回「方案」里（老版本没有这个接口，失败了也不影响保存本身）
      await request(PROFILES, 'POST', { action: 'snapshot' }).catch(() => null);
      message('已保存，桌面小窗正在重开', 'ok');
      return true;
    } catch (error) { message(error instanceof Error ? error.message : String(error), 'error'); return false; }
    finally { save.disabled = false; }
  }
  document.querySelectorAll('.vtab').forEach((tab) => {
    tab.addEventListener('click', () => showVoicePick(tab.getAttribute('data-vpick')));
  });
  form.addEventListener('submit', (event) => { event.preventDefault(); void doSave(); });
  // 隐藏页签里的必填项报错时用户看不见：先切到那一页，再让浏览器弹提示
  form.addEventListener('invalid', (event) => {
    const pane = paneOf(event.target);
    if (pane && pane !== currentPane) showPane(pane);
  }, true);
  // 【汐儿 · 11-11 m19534】模型方案：一排页签，点一下就整套换（对话 + 看图 + 声音）
  let activeProfileId = '';
  async function refreshSettings() {
    const [ai, pet] = await Promise.all([request(AI, 'GET'), request(PET, 'GET').catch(() => ({}))]);
    fillPet(pet); fillAi(ai);
  }
  function renderProfiles(data) {
    const tabs = get('profile-tabs');
    const row = get('profile-row');
    const hint = get('profile-hint');
    if (!tabs || !row) return;
    activeProfileId = String(data.activeId || '');
    tabs.textContent = '';
    for (const profile of Array.isArray(data.profiles) ? data.profiles : []) {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'tab');
      const on = profile.id === activeProfileId;
      button.className = 'ptab' + (on ? ' is-on' : '');
      button.setAttribute('aria-selected', String(on));
      button.textContent = String(profile.name || profile.id);
      button.addEventListener('click', () => { void switchProfile(profile.id); });
      tabs.appendChild(button);
    }
    row.hidden = false;
    if (hint) hint.hidden = false;
  }
  async function loadProfiles() {
    try { renderProfiles(await request(PROFILES, 'GET')); }
    catch { /* 宿主模式 / 旧版本没有这个接口：这一排就不显示 */ }
  }
  async function switchProfile(id) {
    if (id === activeProfileId) return;
    // 先把当前这一套的改动存回去，再切——不然刚才改的东西会跟着页面一起丢掉
    if (!(await doSave())) return;
    message('正在换方案…', null);
    try {
      renderProfiles(await request(PROFILES, 'POST', { action: 'switch', id }));
      await refreshSettings();
      message('已经换成这套方案，桌面小窗正在重开', 'ok');
    } catch (error) { message(error instanceof Error ? error.message : String(error), 'error'); }
  }
  const addBtn = get('profile-add');
  if (addBtn) addBtn.addEventListener('click', async () => {
    if (!(await doSave())) return;
    const name = window.prompt('新方案叫什么？（比如「DeepSeek」「本地」）', '方案 ' + (document.querySelectorAll('.ptab').length + 1));
    if (name === null) return;
    try {
      renderProfiles(await request(PROFILES, 'POST', { action: 'create', name }));
      await refreshSettings();
      message('新建了一套，后面改的都会存进这一套', 'ok');
    } catch (error) { message(error instanceof Error ? error.message : String(error), 'error'); }
  });
  const renameBtn = get('profile-rename');
  if (renameBtn) renameBtn.addEventListener('click', async () => {
    if (!activeProfileId) return;
    const current = document.querySelector('.ptab.is-on');
    const name = window.prompt('改个名字', current ? current.textContent || '' : '');
    if (name === null) return;
    try { renderProfiles(await request(PROFILES, 'POST', { action: 'rename', id: activeProfileId, name })); message('改好了', 'ok'); }
    catch (error) { message(error instanceof Error ? error.message : String(error), 'error'); }
  });
  const removeBtn = get('profile-remove');
  if (removeBtn) removeBtn.addEventListener('click', async () => {
    if (!activeProfileId) return;
    const current = document.querySelector('.ptab.is-on');
    if (!window.confirm('删掉「' + (current ? current.textContent : '这套') + '」？删了就找不回来了（设定还在另一套里）。')) return;
    try {
      renderProfiles(await request(PROFILES, 'POST', { action: 'remove', id: activeProfileId }));
      await refreshSettings();
      message('删掉了', 'ok');
    } catch (error) { message(error instanceof Error ? error.message : String(error), 'error'); }
  });
  // 【11-16 体检】提示词只有一份了：页签那套早就没有对应的 HTML（没有 data-tab），
  // 留着只会让「恢复默认」点不动。
  const MODEL_TABS = Array.prototype.slice.call(document.querySelectorAll('.mtab'));
  const MODEL_PANES = Array.prototype.slice.call(document.querySelectorAll('.mpane'));
  // 大项页签：外观 / 模型 / 陪伴 / 其他（听写已经并进「模型」，不再单开一页）
  const GPANES = ['look', 'model', 'watch', 'more'];
  let currentPane = 'look';
  function showPane(name) {
    if (name === 'ear') {
      name = 'model';
      showModelTab('asr');
    }
    if (GPANES.indexOf(name) < 0) name = 'look';
    currentPane = name;
    Array.prototype.slice.call(document.querySelectorAll('.gtab')).forEach(function (btn) {
      const on = btn.getAttribute('data-gtab') === name;
      btn.classList.toggle('is-on', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    Array.prototype.slice.call(document.querySelectorAll('.gpane')).forEach(function (pane) {
      pane.classList.toggle('is-on', pane.getAttribute('data-gpane') === name);
    });
  }
  // 有必填项没填时，浏览器只会在隐藏页签里报错、用户看不见 → 先把出问题的页签切出来
  function paneOf(el) {
    const pane = el.closest ? el.closest('.gpane') : null;
    return pane ? pane.getAttribute('data-gpane') : '';
  }
  function showVolume() {
    const out = get('voiceVolumeOut');
    const input = get('voiceVolume');
    if (out && input) out.textContent = input.value === '100' ? '原声' : (input.value === '0' ? '静音' : input.value);
  }
  Array.prototype.slice.call(document.querySelectorAll('.gtab')).forEach(function (btn) {
    btn.addEventListener('click', function () { showPane(btn.getAttribute('data-gtab')); });
  });
  const volumeInput = get('voiceVolume');
  if (volumeInput) volumeInput.addEventListener('input', showVolume);
  const asrModeEl = get('asrMode');
  if (asrModeEl) asrModeEl.addEventListener('change', showAsrMode);
  const asrLocalModelEl = get('asrLocalModel');
  if (asrLocalModelEl) asrLocalModelEl.addEventListener('change', updateAsrCurrent);
  const asrModelEl = get('asrModel');
  if (asrModelEl) asrModelEl.addEventListener('input', updateAsrCurrent);
  const asrBaseUrlEl = get('asrBaseUrl');
  if (asrBaseUrlEl) asrBaseUrlEl.addEventListener('input', updateAsrCurrent);
  const asrScanEl = get('asr-scan');
  if (asrScanEl) asrScanEl.addEventListener('click', function () { void loadAsrModels(); });
  const micRefreshEl = get('ear-mic-refresh');
  if (micRefreshEl) micRefreshEl.addEventListener('click', function () { void loadAudioInputs(); });
  const asrEnvEl = get('asr-env-check');
  if (asrEnvEl) asrEnvEl.addEventListener('click', function () { void runAsrEnvCheck(); });
  const earTestEl = get('ear-test');
  if (earTestEl) earTestEl.addEventListener('click', function () { void runAsrTest(); });
  showPane('look');
  showHint();

  // 【汐儿 · 11-16 m21257】窗口下拉：现列一次（只列有标题、够大的窗口）
  // 听写：本地 / 联网只显示对应那一组（不影响保存：两组值都留在表单里）
  function showAsrMode() {
    const mode = get('asrMode') && get('asrMode').value === 'remote' ? 'remote' : 'local';
    Array.prototype.slice.call(document.querySelectorAll('[data-asr-row]')).forEach(function (row) {
      row.hidden = row.getAttribute('data-asr-row') !== mode;
    });
    updateAsrCurrent();
  }
  function updateAsrCurrent() {
    const current = get('asr-current');
    if (!current) return;
    const mode = get('asrMode') && get('asrMode').value === 'remote' ? 'remote' : 'local';
    if (mode === 'remote') {
      const model = get('asrModel') ? get('asrModel').value.trim() : '';
      const base = get('asrBaseUrl') ? get('asrBaseUrl').value.trim() : '';
      current.textContent = '当前：联网' + (model ? ' · ' + model : ' · 模型名还没填') + (base ? '' : ' · 地址还没填');
      return;
    }
    const select = get('asrLocalModel');
    const selected = select && select.selectedIndex >= 0 ? select.options[select.selectedIndex] : null;
    current.textContent = selected && selected.value ? '当前：本地 · ' + selected.textContent : '当前：还没选模型（填目录后点扫描）';
  }
  async function loadAsrModels() {
    const state = get('asr-scan-state');
    const select = get('asrLocalModel');
    const rootInput = get('asrLocalRoot');
    if (!state || !select) return;
    const keep = select.value;
    state.textContent = '正在扫描…';
    try {
      const root = rootInput ? rootInput.value.trim() : '';
      const data = await request(ASR_MODELS + (root ? '?root=' + encodeURIComponent(root) : ''), 'GET');
      const models = Array.isArray(data.models) ? data.models : [];
      select.innerHTML = '<option value="">（先扫描或填目录）</option>';
      models.forEach(function (item) {
        const option = document.createElement('option');
        option.value = String(item.path || '');
        option.textContent = String(item.name || item.path || '');
        option.title = String(item.path || '');
        select.appendChild(option);
      });
      if (keep && !Array.prototype.some.call(select.options, function (o) { return o.value === keep; })) {
        const option = document.createElement('option');
        option.value = keep; option.textContent = keep;
        select.appendChild(option);
      }
      if (keep) select.value = keep;
      else if (models.length > 0) select.value = String(models[0].path || '');
      state.textContent = models.length > 0
        ? '找到 ' + models.length + ' 个模型' + (root ? '' : '（自动找：' + String(data.root || '') + '）')
        : '这个目录没找到 faster-whisper 模型';
      updateAsrCurrent();
    } catch (error) {
      state.textContent = error && error.message ? error.message : String(error);
      updateAsrCurrent();
    }
  }
  async function loadAudioInputs() {
    const select = get('earInputDevice');
    if (!select) return;
    const keep = select.value;
    try {
      const data = await request(AUDIO_INPUTS, 'GET');
      const devices = Array.isArray(data.devices) ? data.devices : [];
      select.innerHTML = '<option value="">系统默认</option>';
      devices.forEach(function (item) {
        const option = document.createElement('option');
        option.value = String(item.name || item.id || '');
        option.textContent = String(item.name || item.id || '');
        select.appendChild(option);
      });
      if (keep && !Array.prototype.some.call(select.options, function (o) { return o.value === keep; })) {
        const option = document.createElement('option');
        option.value = keep; option.textContent = keep;
        select.appendChild(option);
      }
      if (keep) select.value = keep;
    } catch { /* 列不到设备就保留系统默认，不影响保存 */ }
  }
  async function runAsrEnvCheck() {
    const button = get('asr-env-check');
    const state = get('asr-env-state');
    const detail = get('asr-env-detail');
    if (!button || !state) return;
    button.disabled = true;
    state.className = 'test-result';
    state.textContent = '正在检查 Python / faster-whisper / 模型…';
    if (detail) detail.textContent = '';
    const params = new URLSearchParams();
    const python = get('pythonPath');
    const root = get('asrLocalRoot');
    const model = get('asrLocalModel');
    if (python && python.value.trim()) params.set('python', python.value.trim());
    if (root && root.value.trim()) params.set('root', root.value.trim());
    if (model && model.value) params.set('model', model.value);
    try {
      const data = await request(ASR_ENV + '?' + params.toString(), 'GET');
      const py = data.python || {};
      const pkg = data.packages || {};
      const mod = data.model || {};
      const missing = Array.isArray(pkg.missing) ? pkg.missing : [];
      const lines = [
        'Python：' + (py.ok ? '✓ ' + (py.version || '') + (py.command ? '（' + py.command + '）' : '') : '✗ ' + (py.error || '不可用')),
        'faster-whisper / numpy：' + (pkg.ok ? '✓ 已装' : '✗ ' + (missing.length ? '缺 ' + missing.join('、') : (pkg.error || 'import 失败'))),
        '模型：' + (mod.ok ? '✓ ' + (mod.path || '') : '✗ ' + (mod.error || '目录不对')),
      ];
      if (!pkg.ok && data.pipCommand) lines.push('', '缺包就在命令提示符里跑：' + data.pipCommand);
      if (detail) detail.textContent = lines.join('\\n');
      state.className = 'test-result ' + (data.ready ? 'test-success' : 'test-error');
      state.textContent = data.ready ? '✓ 本地环境通过' : '✗ 环境没通过，看下面哪一项';
    } catch (error) {
      state.className = 'test-result test-error';
      state.textContent = '✗ 请求异常：' + (error && error.message ? error.message : String(error));
    } finally { button.disabled = false; }
  }

  async function runAsrTest() {
    const button = get('ear-test');
    const state = get('ear-test-state');
    const audio = get('ear-test-audio');
    const text = get('ear-test-text');
    if (!button || !state) return;
    button.disabled = true;
    state.textContent = '正在录 3 秒…（说完等一下转写）';
    if (text) text.textContent = '';
    if (audio) { audio.hidden = true; audio.removeAttribute('src'); }
    try {
      const data = await request(ASR_TEST, 'POST', { seconds: 3 });
      state.textContent = data.ms ? '转写完成 · ' + data.ms + ' ms' : '转写完成';
      if (text) text.textContent = data.text ? data.text : '（这段没听出话）';
      if (audio && data.audioBase64) {
        audio.src = 'data:audio/wav;base64,' + data.audioBase64;
        audio.hidden = false;
        audio.play().catch(function () { /* 浏览器不让自动播就等用户点播放键 */ });
      }
    } catch (error) {
      state.textContent = error && error.message ? error.message : String(error);
    } finally {
      button.disabled = false;
    }
  }
  async function loadWindows() {
    const sel = get('watchWindowHwnd');
    if (!sel) return;
    try {
      const res = await fetch(WINDOWS, { headers: { 'x-dsh-pet-token': token } });
      if (!res.ok) return;
      const data = await res.json();
      const list = Array.isArray(data.windows) ? data.windows : [];
      const keep = sel.value;
      sel.innerHTML = '<option value="0">（没选，按全屏）</option>';
      list.forEach((w) => {
        const opt = document.createElement('option');
        opt.value = String(w.hwnd);
        opt.textContent = String(w.title || w.exe || '') + '（' + String(w.exe || '') + '）';
        sel.appendChild(opt);
      });
      sel.value = keep;
      if (sel.value !== keep) sel.value = '0';
    } catch (error) {
      /* 列表拉不到不影响保存 */
    }
  }
  const winRefresh = get('watch-window-refresh');
  if (winRefresh) winRefresh.addEventListener('click', () => { void loadWindows(); });
  void loadWindows();

  // 【汐儿 · 11-16 m21833】提示气泡：字号滑杆 + 拖预览改位置（偏移量存配置，渲染层照着摆）
  function showHint() {
    const bub = get('hintBub');
    const sizeInput = get('hintSize');
    if (sizeInput) {
      const out = get('hintSizeOut');
      if (out) out.textContent = sizeInput.value + 'px';
    }
    if (!bub) return;
    bub.style.left = HINT_BASE.left + hintPos.x + 'px';
    bub.style.top = HINT_BASE.top + hintPos.y + 'px';
    if (sizeInput) bub.style.fontSize = sizeInput.value + 'px';
  }
  (function bindHintDrag() {
    const box = get('hintDrag');
    const bub = get('hintBub');
    if (!box || !bub) return;
    let drag = null;
    bub.addEventListener('pointerdown', function (ev) {
      ev.preventDefault();
      bub.setPointerCapture(ev.pointerId);
      drag = { x: ev.clientX, y: ev.clientY, ox: hintPos.x, oy: hintPos.y };
    });
    bub.addEventListener('pointermove', function (ev) {
      if (!drag) return;
      // 【汐儿 · 11-16 体检 B4】边界必须和 schema 完全一致（hint.x / hint.y 都是 ±400）：
      // 以前上限按预览框宽度算（能拖到 448），拖偏一点保存就被判「桌宠设置无效」。
      // 取整也在这里做：clientX 是小数，带小数点的偏移量同样会让整份设置被拒。
      const clampHint = function (value, lo, hi) {
        return Math.round(Math.max(lo, Math.min(hi, value)));
      };
      hintPos.x = clampHint(drag.ox + (ev.clientX - drag.x), -400, 400);
      hintPos.y = clampHint(drag.oy + (ev.clientY - drag.y), -400, 400);
      showHint();
    });
    const stop = function () { drag = null; };
    bub.addEventListener('pointerup', stop);
    bub.addEventListener('pointercancel', stop);
    const sizeInput = get('hintSize');
    if (sizeInput) sizeInput.addEventListener('input', showHint);
  })();

  function showModelTab(name) {
    MODEL_TABS.forEach((tab) => {
      const on = tab.dataset.mtab === name;
      tab.classList.toggle('is-on', on);
      tab.setAttribute('aria-selected', String(on));
    });
    MODEL_PANES.forEach((pane) => pane.classList.toggle('is-on', pane.dataset.mpane === name));
  }
  MODEL_TABS.forEach((tab) => tab.addEventListener('click', () => showModelTab(tab.dataset.mtab ?? 'chat')));

  // 恢复默认：把内置默认全文填进框里（保存后就是自定义，和空串一个效果）
  const resetBtn = get('watch-prompt-reset');
  if (resetBtn) resetBtn.addEventListener('click', () => {
    if (!watchDefaults || !watchDefaults.game) { message('还没读到默认提示词，稍等一下再点', 'error'); return; }
    const input = get('watchPrompt');
    if (!input) return;
    input.value = watchDefaults.game;
    message('默认提示词已填入，记得点保存', 'ok');
  });
  const detailReset = get('watch-detail-reset');
  if (detailReset) detailReset.addEventListener('click', () => {
    if (!watchDefaults) { message('还没读到默认提示词，稍等一下再点', 'error'); return; }
    if (get('watchDetailPrompt')) get('watchDetailPrompt').value = watchDefaults.detail || '';
    message('「回看」的默认已填入，记得点保存', 'ok');
  });
  // 结果面板（哥哥 m18312）：最近 20 张图的分数 / 识图耗时 / 有没有说话
  const statsBtn = get('watch-stats-btn');
  const statsTable = get('watch-stats-table');
  const statsStatus = get('watch-stats-status');
  const REASON_TEXT = { cut: '突变', mark: '累计', floor: '兜底' };
  const DROP_TEXT = { gap: '间隔没到', busy: '手上忙', nothing: '她不想说', slow: '太慢了' };
  async function loadStats() {
    if (!statsBtn || !statsTable) return;
    statsBtn.disabled = true;
    if (statsStatus) { statsStatus.className = 'test-result'; statsStatus.textContent = '正在读…'; }
    try {
      const response = await fetch('/dsh-pet-7340/watch-stats', { headers: { 'X-DSH-Pet-Token': token }, cache: 'no-store' });
      const data = await response.json();
      const rows = Array.isArray(data.entries) ? data.entries : [];
      const tbody = statsTable.querySelector('tbody');
      tbody.textContent = '';
      for (const row of rows) {
        const tr = document.createElement('tr');
        const said = row.said ? '说了：' + row.said : '没说（' + (DROP_TEXT[row.drop] || row.drop || '—') + '）';
        const cells = [
          String(row.t || '').replace('T', ' ').slice(11, 19),
          REASON_TEXT[row.reason] || row.reason || '—',
          row.score === undefined || row.score === null ? '—' : String(row.score),
          row.noteMs === undefined || row.noteMs === null ? '—' : (row.noteMs / 1000).toFixed(1) + 's',
          said,
        ];
        for (const text of cells) {
          const td = document.createElement('td');
          td.textContent = text;
          tr.appendChild(td);
        }
        tbody.appendChild(tr);
      }
      statsTable.hidden = rows.length === 0;
      if (statsStatus) statsStatus.textContent = rows.length === 0 ? '今天还没有出过图' : '最近 ' + rows.length + ' 张';
    } catch (error) {
      if (statsStatus) { statsStatus.className = 'test-result test-error'; statsStatus.textContent = '读不到：' + (error && error.message ? error.message : String(error)); }
    } finally { statsBtn.disabled = false; }
  }
  if (statsBtn) statsBtn.addEventListener('click', () => { loadStats().catch(() => {}); });
  wireLocalMemo();
  load().then(() => loadStats()).then(() => loadProfiles()).catch((error) => message(error instanceof Error ? error.message : String(error), 'error'));
})();
`;
