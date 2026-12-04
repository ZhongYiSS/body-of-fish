#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""本鱼的耳朵：按热键录一段用户说的话，转成文字，交给她回一句，再用嗓子念出来。

这次只做「听」这一层，说的部分复用现成的：
  转文字 → `听写.py`（faster-whisper medium，离线）
  回一句 → 身体宿主 `POST http://127.0.0.1:7340/dsh-pet-7340/chat?pet=<pet>`（聊天走它自己的记忆/人格）
           请求体带 `voice: true`：宿主在正文前贴【语音·转写可能有错别字，按意思理解】，
           模型（本地配置的 / 桥过去的 DSH）看见就知道这是转写、按意思理解、自己纠同音错字。
           只在 POST /chat 且 voice:true 时贴，打字进来的消息一个字不动。
  念出来 → 身体宿主 `POST …/services/voice`（用设置页里配的嗓子：system / edge / sovits）
            —— 不再读附属插件目录的 companion.json：独立版没有那个文件，会一直"没声音"
  鉴权   → 所有宿主请求都带 `x-dsh-pet-token`（读 env `DSH_PET_API_TOKEN`，宿主注入给 helper）

录音用 winmm 的 MCI（ctypes 直连，不用装包）。设备能录的格式实测只有这几种：
不设格式（默认 11025Hz/8bit/单声道）、`48000/16/2`、`44100/16/2`、`32000/16/1`；
**`44100/16/1` 的 set 会返回 OK 但 record 报 328**（16k、8k、11025/16/1 的 set 直接被拒）。
所以这里用 **32000Hz/16bit/单声道**，录完交给 听写.py 里的 ffmpeg 转 16k。

本进程是常驻的，由身体 Electron 主进程（runtime/electron-helper/main.js）拉起，
走 stdin/stdout 一行一条 JSON 的口令：
  stdin  ← start / stop / cancel / quit
  stdout → {"event":"ready"} / {"event":"rec-start"} / {"event":"rec-stop"} / {"event":"rec-cancel","file":…}
           / {"event":"text","text":…} / {"event":"reply","text":…} / {"event":"error","message":…}

也可以手动跑：`python 听.py --self-test 3`（录 3 秒，走完整条链路，打印结果）。
"""
import ctypes
import ctypes.wintypes
import json
import os
import re
import shutil
import subprocess
import sys
import time
import wave
import tempfile

# 输出一律 UTF-8：宿主用管道读，Windows 默认 GBK 遇上中文会 UnicodeEncodeError（实测踩到）。
try:
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')
except Exception:
    pass

# 本机 AppData\Local\Temp 写不进去（EPERM），MCI 的 "new type waveaudio" 需要临时目录
_tmp = os.path.join(os.environ.get('DSH_PET_TEMP') or tempfile.gettempdir(), 'body-of-fish', 'tmp')
try:
    os.makedirs(_tmp, exist_ok=True)
except OSError:
    _tmp = os.path.join(os.path.expanduser('~'), '.body-of-fish', 'tmp')
    os.makedirs(_tmp, exist_ok=True)
os.environ['TEMP'] = _tmp
os.environ['TMP'] = _tmp

HERE = os.path.dirname(os.path.abspath(__file__))


def _default_model_root():
    """本机模型目录：环境变量优先，其次 DSH 数据目录，最后系统的 BodyOfFish 数据目录。"""
    env = (os.environ.get('DSH_PET_ASR_MODELS') or '').strip()
    if env:
        return env
    home = (os.environ.get('DSH_HOME') or '').strip()
    if home:
        return os.path.join(home, 'body-of-fish', 'models')
    base = (os.environ.get('LOCALAPPDATA') or os.path.expanduser('~'))
    return os.path.join(base, 'BodyOfFish', 'models')


ASR = os.path.join(HERE, '听写.py')
# 【汐儿 · 11-20 0.6 第 1 步】常驻的耳朵：模型只加载一次（见 听写常驻.py 头部）。
# 要不要走它，问宿主的 /services/asr（= 用户自己开的 ear.resident，或者陪伴正开着）。
ASR_RESIDENT = os.path.join(HERE, '听写常驻.py')
RESIDENT_IDLE_SEC = 600
_res = {'proc': None, 'queue': None, 'last': 0.0, 'model': '', 'allowed_at': 0.0, 'allowed': False}
OUT_DIR = os.path.join(os.path.dirname(_tmp), 'body')
FFPLAY = os.environ.get('DSH_PET_FFPLAY') or shutil.which('ffplay') or ''
# 【汐儿 · 11-29】录音改走 ffmpeg dshow：能按设备名选麦克风；没有 ffmpeg 就退回 MCI（只录默认）。
# 听写模型目录不再写死，真正的路径从 /services/asr 的 asr 段读（见 _local_model_path）。
FFMPEG = os.environ.get('DSH_PET_FFMPEG') or os.path.join(HERE, 'ffmpeg.exe')
# 试听时由设置页经 --config-json 传进来的覆盖配置（含 key，只在本机临时文件里）。
_CONF_OVERRIDE = None
_CONF_CACHE = {'at': 0.0, 'data': {}}


def _host_origin():
    """身体宿主地址：跟着 DSH 的端口走（端口每次重启都会变），默认 3080。"""
    import urllib.parse
    raw = os.environ.get('DSH_PET_CONFIG_URL') or 'http://127.0.0.1:3080/dsh-pet-7340/config'
    try:
        u = urllib.parse.urlsplit(raw)
        if u.scheme and u.netloc:
            return '%s://%s' % (u.scheme, u.netloc)
    except Exception:
        pass
    return 'http://127.0.0.1:3080'


PET_HOST = _host_origin() + '/dsh-pet-7340'

# 独立版的门禁：身体宿主要求带 x-dsh-pet-token（令牌由宿主经 env 注入给 Electron helper，
# helper 再 spawn 本进程时自动继承）。不带就一律 403——以前"录到了没反应"就是这个原因。
API_TOKEN = (os.environ.get('DSH_PET_API_TOKEN') or '').strip()


def _headers(extra=None):
    h = {'Content-Type': 'application/json'}
    if API_TOKEN:
        h['x-dsh-pet-token'] = API_TOKEN
    if extra:
        h.update(extra)
    return h


def service_conf(force=False):
    """问宿主这一句怎么听：resident / inputDevice / asr（模式、地址、模型、key）。

    15 秒缓存，避免每句话都打一次本地 HTTP；试听用 --config-json 时直接返回文件内容，
    不依赖宿主端口。宿主偶尔忙到一秒不响应，旧代码把这个空结果也缓存十五秒，下一次就误报
    「没有找到本地听写模型」——所以只缓存成功结果，失败时沿用上一次成功值。
    """
    global _CONF_CACHE
    if _CONF_OVERRIDE is not None:
        data = _CONF_OVERRIDE
        ear = data.get('ear') if isinstance(data.get('ear'), dict) else {}
        return {'resident': bool(ear.get('resident')), 'inputDevice': str(ear.get('inputDevice') or ''),
                'asr': data.get('asr') if isinstance(data.get('asr'), dict) else {}}
    now = time.time()
    if not force and now - _CONF_CACHE['at'] < 15:
        return _CONF_CACHE['data']
    data = {}
    try:
        import urllib.parse
        import urllib.request
        url = '%s/services/asr?pet=%s' % (PET_HOST, urllib.parse.quote(_pet))
        req = urllib.request.Request(url, method='GET', headers=_headers())
        # 一次 2 秒、失败再试一次：宿主正在合成/回话时会短暂卡住，1 秒太容易空手而归。
        for attempt in range(2):
            try:
                with urllib.request.urlopen(req, timeout=2) as r:
                    obj = json.loads(r.read().decode('utf-8', 'replace'))
                if isinstance(obj, dict) and obj:
                    data = obj
                    break
            except Exception:
                pass
            if attempt == 0:
                time.sleep(0.2)
    except Exception:
        data = {}
    if data:
        _CONF_CACHE = {'at': now, 'data': data}
        return data
    last = _CONF_CACHE.get('data') if isinstance(_CONF_CACHE, dict) else None
    if isinstance(last, dict) and last:
        return last
    return {}


def _asr_config():
    asr = service_conf().get('asr')
    return asr if isinstance(asr, dict) else {}


def _input_device():
    return str(service_conf().get('inputDevice') or '')


winmm = ctypes.WinDLL('winmm')
_mci_send = winmm.mciSendStringW
_mci_send.argtypes = [ctypes.wintypes.LPCWSTR, ctypes.wintypes.LPWSTR,
                      ctypes.wintypes.UINT, ctypes.wintypes.HANDLE]
_mci_send.restype = ctypes.wintypes.DWORD

ALIAS = 'dsh_ear'


def emit(**kw):
    sys.stdout.write(json.dumps(kw, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def mci(cmd, buf=260):
    b = ctypes.create_unicode_buffer(buf)
    rc = _mci_send(cmd, b, buf, None)
    if rc:
        err = ctypes.create_unicode_buffer(260)
        winmm.mciGetErrorStringW(rc, err, 260)
        raise RuntimeError('MCI %r 失败(%d): %s' % (cmd, rc, err.value))
    return b.value


# —— 录音 ——
# 首选 ffmpeg dshow：能按设备名选麦克风，Win10/11 的端点名（例如「麦克风 (K3)」）能直接喂进去。
# 没有 ffmpeg / 非 Windows 时退回 MCI（只录系统默认），老机器不至于全哑。
_recording = False
_cur_path = None
_pet = 'main'
_rec_mode = 'mci'
_rec_proc = None
_rec_raw = None
_rec_device = ''


def _ffmpeg_path():
    env = (os.environ.get('DSH_PET_FFMPEG') or '').strip()
    if env and os.path.exists(env):
        return env
    if os.path.exists(FFMPEG):
        return FFMPEG
    found = shutil.which('ffmpeg')
    return found or ''


def list_input_devices():
    """列 Windows 输入端点（dshow）。返回设备名列表；没有 ffmpeg 就返回空。"""
    ff = _ffmpeg_path()
    if not ff or os.name != 'nt':
        return []
    try:
        p = subprocess.run(
            [ff, '-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
            capture_output=True, timeout=15, text=True, encoding='utf-8', errors='replace')
        text = (p.stderr or '') + '\n' + (p.stdout or '')
        names = []
        for m in re.finditer(r'"([^"]+)" [(]audio[)]', text):
            name = m.group(1).strip()
            if name and name not in names:
                names.append(name)
        return names
    except Exception:
        return []


def _start_ffmpeg(device):
    """起 ffmpeg 录 raw PCM；成功返回 True，设备打不开时抛错，没 ffmpeg 返回 False。"""
    global _rec_mode, _rec_proc, _rec_raw, _rec_device
    ff = _ffmpeg_path()
    if not ff or os.name != 'nt':
        return False
    device = (device or '').strip()
    if not device:
        devices = list_input_devices()
        if not devices:
            return False
        device = devices[0]
    _rec_raw = _cur_path + '.raw'
    args = [ff, '-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-i', 'audio=' + device,
            '-ac', '1', '-ar', '16000', '-f', 's16le', '-y', _rec_raw]
    flags = 0x08000000 if os.name == 'nt' else 0
    proc = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                            stderr=subprocess.PIPE, creationflags=flags)
    time.sleep(0.25)
    if proc.poll() is not None:
        err = b''
        try:
            err = proc.stderr.read() or b''
        except Exception:
            pass
        try:
            proc.wait(timeout=1)
        except Exception:
            pass
        raise RuntimeError('麦克风打不开（%s）：%s' % (device, err.decode('utf-8', 'replace')[-300:]))
    _rec_mode, _rec_proc, _rec_device = 'ffmpeg', proc, device
    return True


def _stop_ffmpeg():
    global _rec_proc, _rec_raw
    proc, raw = _rec_proc, _rec_raw
    _rec_proc, _rec_raw = None, None
    if proc is not None:
        try:
            proc.stdin.write(b'q')
            proc.stdin.flush()
        except Exception:
            pass
        try:
            proc.wait(timeout=4)
        except Exception:
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        try:
            if proc.stderr is not None:
                proc.stderr.read()
        except Exception:
            pass
    if raw and os.path.exists(raw):
        try:
            data = open(raw, 'rb').read()
            if data:
                with wave.open(_cur_path, 'wb') as w:
                    w.setnchannels(1)
                    w.setsampwidth(2)
                    w.setframerate(16000)
                    w.writeframes(data)
        finally:
            try:
                os.remove(raw)
            except Exception:
                pass


def _start_mci():
    mci('open new type waveaudio alias %s' % ALIAS)
    try:
        mci('set %s time format milliseconds' % ALIAS)
        # 32000/16/单声道：实测唯一能录的单声道 16bit 格式（44100/16/1 会报 328）
        mci('set %s format tag pcm bitspersample 16 samplespersec 32000 channels 1' % ALIAS)
    except Exception:
        pass  # 设不上就用设备默认，听写.py 那边照样能转
    mci('record %s' % ALIAS)


def rec_start(interrupt=True, prefer_mci=False):
    global _recording, _cur_path, _rec_mode
    if _recording:
        return
    os.makedirs(OUT_DIR, exist_ok=True)
    if interrupt:
        stop_loud()  # 正在听也是新输入：先掐掉还在念的那句（哥哥 11-01）
    _cur_path = os.path.join(OUT_DIR, '听-%s.wav' % time.strftime('%H%M%S'))
    device = _input_device()
    started = False
    # Alt+G 的 keydown 要尽快真开录：没指定设备时优先 MCI（实测 120ms，ffmpeg 约 370ms）。
    # 指定了设备就必须走 ffmpeg，MCI 只会录系统默认设备，会让他以为选错了。
    if prefer_mci and not device:
        try:
            _start_mci()
            _rec_mode = 'mci'
            started = True
        except Exception as e:
            emit(event='record-fallback', message='MCI: %s' % e)
    if not started:
        try:
            started = _start_ffmpeg(device)
        except Exception as e:
            # 用户明确选了设备却打不开：报错，不要悄悄录默认设备（他会以为选错了）
            if device:
                raise
            emit(event='record-fallback', message=str(e))
    if not started:
        if device:
            raise RuntimeError('选了麦克风「%s」，但没找到可用的 ffmpeg，无法按设备录音' % device)
        _rec_mode = 'mci'
        _start_mci()
    elif _rec_mode != 'mci':
        _rec_mode = 'ffmpeg'
    _recording = True
    emit(event='rec-start', file=_cur_path, device=device, backend=_rec_mode)
    # 【汐儿 · 11-17】头顶那句「我在听…」改由身体的副气泡【在听】来说，
    # 这里不再写主气泡（以前它 60 秒不撤，看着像卡住）。


def rec_stop():
    global _recording, _rec_mode
    if not _recording:
        return None
    _recording = False
    if _rec_mode == 'ffmpeg':
        _stop_ffmpeg()
    else:
        try:
            mci('stop %s' % ALIAS)
            mci('save %s "%s"' % (ALIAS, _cur_path))
        finally:
            try:
                mci('close %s' % ALIAS)
            except Exception:
                pass
    return _cur_path


# —— 转文字：优先常驻的耳朵，连不上就退回每句重起的老路 ——
def _resident_allowed():
    """这一句要不要走常驻？env 能强开强关（自测用），否则问宿主（缓存 15 秒）。"""
    env = os.environ.get('DSH_PET_ASR_RESIDENT')
    if env in ('0', '1'):
        return env == '1'
    return bool(service_conf().get('resident'))


def _res_reader(proc, box):
    for line in proc.stdout:
        box.put(line)
    box.put(None)


def _res_close():
    proc = _res['proc']
    _res['proc'] = None
    _res['queue'] = None
    if proc is None:
        return
    try:
        proc.stdin.write('{"cmd":"quit"}\n')
        proc.stdin.flush()
    except Exception:
        pass
    try:
        proc.wait(timeout=3)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def _res_start(model=None):
    import queue
    import threading
    model = str(model or '')
    if _res['proc'] is not None and _res['model'] == model:
        return
    if _res['proc'] is not None:
        _res_close()
    _res['model'] = model
    flags = 0x08000000 if os.name == 'nt' else 0  # CREATE_NO_WINDOW：别闪黑框
    # 子进程也钉成 UTF-8：Windows 默认 cp936，中文路径会读崩（听写常驻.py 里另有 reconfigure 兜底）
    env = dict(os.environ)
    env['PYTHONIOENCODING'] = 'utf-8'
    if model:
        env['DSH_PET_ASR_MODEL'] = model
    proc = subprocess.Popen([sys.executable, ASR_RESIDENT],
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            stderr=subprocess.DEVNULL, text=True, encoding='utf-8',
                            errors='replace', bufsize=1, creationflags=flags, env=env)
    box = queue.Queue()
    threading.Thread(target=_res_reader, args=(proc, box), daemon=True).start()
    try:
        first = box.get(timeout=40)  # 等模型加载完的那条 ready
        if not first:
            raise RuntimeError('常驻耳朵没起来')
        info = json.loads(first)
        if not info.get('ok'):
            raise RuntimeError('常驻耳朵报错: %s' % info.get('error'))
    except Exception:
        # 没等到 ready 也得把子进程收掉：以前 proc 只有成功后才记进 _res，
        # 这里一抛异常就没人管它了，留一个 1.5G 的 python 挂在后台（11-20 体检）。
        try:
            proc.kill()
            proc.wait(timeout=3)
        except Exception:
            pass
        raise
    _res['proc'] = proc
    _res['queue'] = box
    emit(event='asr', mode='resident-start', loadMs=info.get('loadMs'))


def _res_transcribe(wav, model=None):
    # 闲着超过 10 分钟就把模型收掉，别白占 1.5G 内存
    if _res['proc'] is not None and _res['last'] and time.time() - _res['last'] > RESIDENT_IDLE_SEC:
        _res_close()
    if _res['proc'] is None or _res['model'] != str(model or ''):
        _res_start(model)
    t = time.time()
    _res['proc'].stdin.write(json.dumps({'wav': wav}, ensure_ascii=False) + '\n')
    _res['proc'].stdin.flush()
    line = _res['queue'].get(timeout=90)
    if line is None:
        _res_close()
        raise RuntimeError('常驻耳朵退出了')
    obj = json.loads(line)
    if not obj.get('ok'):
        raise RuntimeError('常驻耳朵: %s' % obj.get('error'))
    _res['last'] = time.time()
    emit(event='asr', mode='resident', ms=int((time.time() - t) * 1000))
    return str(obj.get('text') or '').strip()


def _model_dirs(root):
    try:
        return sorted(os.path.join(root, name) for name in os.listdir(root)
                      if os.path.isdir(os.path.join(root, name)))
    except Exception:
        return []


def _is_model_dir(path):
    return os.path.exists(os.path.join(path, 'model.bin')) or os.path.exists(os.path.join(path, 'config.json'))


def _local_model_path(asr):
    """把 asr.localModel / localRoot / env 拼成一个真实模型目录；找不到就明确报错。"""
    if not asr:
        raise RuntimeError('没读到听写设置（宿主没响应），不是模型没配；请再按一次 Alt+T')
    local = str(asr.get('localModel') or '').strip()
    root = str(asr.get('localRoot') or '').strip() or _default_model_root()
    candidates = []
    if local:
        candidates.append(local)
        if root and not os.path.isabs(local):
            candidates.append(os.path.join(root, local))
    if root:
        candidates.extend(d for d in _model_dirs(root) if _is_model_dir(d))
    env = (os.environ.get('DSH_PET_ASR_MODEL') or '').strip()
    if env:
        candidates.insert(0, env)
    for path in candidates:
        if path and os.path.exists(path) and _is_model_dir(path):
            return path
    raise RuntimeError('没有找到本地听写模型：请在设置页「模型 → 听」里选一个 faster-whisper 模型目录')


def _remote_endpoint(base):
    url = (base or '').strip().rstrip('/')
    if not url:
        raise RuntimeError('联网听写没填接口地址')
    if url.endswith('/audio/transcriptions'):
        return url
    if url.endswith('/v1'):
        return url + '/audio/transcriptions'
    return url + '/v1/audio/transcriptions'


def _remote_transcribe(wav, asr):
    import uuid
    import urllib.error
    import urllib.request
    endpoint = _remote_endpoint(str(asr.get('baseUrl') or ''))
    model = str(asr.get('model') or '').strip()
    api_key = str(asr.get('apiKey') or '').strip()
    boundary = '----dshpet' + uuid.uuid4().hex
    body = bytearray()

    def field(name, value):
        body.extend(('--%s\r\nContent-Disposition: form-data; name="%s"\r\n\r\n%s\r\n'
                     % (boundary, name, value)).encode('utf-8'))

    if model:
        field('model', model)
    with open(wav, 'rb') as f:
        audio = f.read()
    body.extend(('--%s\r\nContent-Disposition: form-data; name="file"; filename="audio.wav"\r\n'
                 'Content-Type: audio/wav\r\n\r\n' % boundary).encode('utf-8'))
    body.extend(audio)
    body.extend(('\r\n--%s--\r\n' % boundary).encode('utf-8'))
    headers = {'Content-Type': 'multipart/form-data; boundary=' + boundary,
               'Content-Length': str(len(body))}
    if api_key:
        headers['Authorization'] = 'Bearer ' + api_key
    req = urllib.request.Request(endpoint, data=bytes(body), method='POST', headers=headers)
    started = time.time()
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            raw = r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        detail = e.read()[:600].decode('utf-8', 'replace')
        raise RuntimeError('联网听写失败 HTTP %s：%s' % (e.code, detail))
    except Exception as e:
        raise RuntimeError('联网听写请求失败：%s' % e)
    try:
        obj = json.loads(raw)
    except Exception:
        raise RuntimeError('联网听写返回的不是 JSON：' + raw[:300])
    if isinstance(obj, dict) and isinstance(obj.get('result'), dict):
        text = obj['result'].get('text')
    else:
        text = obj.get('text') if isinstance(obj, dict) else None
    emit(event='asr', mode='remote', ms=int((time.time() - started) * 1000))
    return str(text or '').strip()


def transcribe(wav):
    asr = _asr_config()
    if asr.get('mode') == 'remote':
        return _remote_transcribe(wav, asr)
    model = _local_model_path(asr)
    if _resident_allowed():
        try:
            return _res_transcribe(wav, model)
        except Exception as e:
            _res_close()
            emit(event='asr', mode='fallback', message=str(e))
    t = time.time()
    r = subprocess.run([sys.executable, ASR, '--model', model, wav], capture_output=True,
                       text=True, encoding='utf-8', errors='replace')
    emit(event='asr', mode='fresh', ms=int((time.time() - t) * 1000))
    if r.returncode != 0:
        raise RuntimeError('听写失败: ' + (r.stderr or '')[-400:])
    texts = [l[5:].strip() for l in r.stdout.splitlines() if l.startswith('TEXT=')]
    text = ' '.join(t for t in texts if t).strip()
    # whisper 对静音/噪声会吐「(音)」「（音乐）」「[掌声]」这类标记，当成没说话。
    # 不写正则（括号/字符类混在一起很容易写歪，13:41 那次就报 unbalanced parenthesis）。
    if text:
        plain = []
        depth = 0
        for ch in text:
            if ch in '([（':
                depth += 1
            elif ch in ')]）':
                if depth:
                    depth -= 1
            elif depth == 0:
                plain.append(ch)
        if not ''.join(plain).strip():
            return ''
    return text


# —— 交给她回一句 ——
def chat(pet, text):
    import urllib.parse
    import urllib.request
    url = '%s/chat?pet=%s&surface=desktop' % (PET_HOST, urllib.parse.quote(pet))
    # voice=True：宿主会在这句正文前贴「【语音·转写可能有错别字，按意思理解】」，
    # 让本地模型和 DSH 那边都按意思理解、自己纠同音错字（哥哥 2026-11-26 要的前缀）。
    data = json.dumps({'text': text, 'voice': True}, ensure_ascii=False).encode('utf-8')
    req = urllib.request.Request(url, data=data, method='POST',
                                 headers=_headers())
    with urllib.request.urlopen(req, timeout=120) as r:
        obj = json.loads(r.read().decode('utf-8', 'replace'))
    reply = obj.get('text') or obj.get('reply') or ''
    if not reply:
        raise RuntimeError('她没回话: ' + json.dumps(obj, ensure_ascii=False)[:300])
    return reply


# —— 打断正在念的那句 ——
# 哥哥 2026-11-01：「加一个新输入（正在听或者正在看）打断语音」。
# 一开始录就调宿主 /stop-loud，别让上一句的朗读盖住这次要说的话。
def stop_loud():
    try:
        import urllib.parse
        import urllib.request
        url = '%s/stop-loud?pet=%s' % (PET_HOST, urllib.parse.quote(_pet))
        req = urllib.request.Request(url, data=b'{}', method='POST', headers=_headers())
        with urllib.request.urlopen(req, timeout=1) as r:
            r.read()
        return True
    except Exception as e:
        emit(event='stop-loud-error', message=str(e))
        return False


# —— 念出来 ——
# 不再在这里念：回复由宿主 /chat 写（气泡 + 声音一起，时长按音频算），
# 这边再念一遍就是"同一句话听两遍"。嗓子的配置也全在身体设置页里。

def handle_stop(pet):
    wav = rec_stop()
    # 【汐儿 · 11-16 晚 m24332】先报「停了」：身体那边立刻从【在听】切【在想】，
    # 不用等底下的 ASR 出字（以前中间几秒一直挂着【在听】）。
    emit(event='rec-stop')
    if not wav or not os.path.exists(wav) or os.path.getsize(wav) < 2000:
        emit(event='error', message='没录到东西（文件太小）')
        return
    try:
        text = transcribe(wav)
    except Exception as e:
        emit(event='error', message=str(e))
        return
    if not text:
        emit(event='error', message='这段没听出话')
        return
    emit(event='text', text=text)
    try:
        reply = chat(pet, text)
    except Exception as e:
        emit(event='error', message='她没接话: %s' % e)
        return
    emit(event='reply', text=reply)
    # 声音由宿主负责（/chat 里 sayWithVoice：气泡和语音同步），这里只管文字事件


def handle_cancel():
    """短按/放弃：停录并把这段删掉，不转写也不发聊天。"""
    wav = rec_stop()
    emit(event='rec-cancel', file=wav or '')
    if not wav:
        return
    try:
        if os.path.exists(wav):
            os.remove(wav)
    except OSError:
        pass


def main(argv):
    global _pet, _CONF_OVERRIDE
    pet = 'main'
    if '--pet' in argv:
        pet = argv[argv.index('--pet') + 1]
    _pet = pet
    if '--config-json' in argv:
        path = argv[argv.index('--config-json') + 1]
        try:
            with open(path, 'r', encoding='utf-8') as f:
                loaded = json.load(f)
            _CONF_OVERRIDE = loaded if isinstance(loaded, dict) else {}
        except Exception as e:
            print(json.dumps({'ok': False, 'error': '读不了试听配置: %s' % e}, ensure_ascii=False))
            return 1
    if '--list-devices' in argv:
        print(json.dumps(list_input_devices(), ensure_ascii=False))
        return 0
    if '--test' in argv:
        secs = 3.0
        try:
            secs = float(argv[argv.index('--test') + 1])
        except Exception:
            pass
        started = time.time()
        wav = None
        try:
            rec_start(interrupt=False)
            time.sleep(max(1.0, min(10.0, secs)))
            wav = rec_stop()
            if not wav or not os.path.exists(wav) or os.path.getsize(wav) < 2000:
                raise RuntimeError('没录到东西（检查麦克风）')
            text = transcribe(wav)
            print(json.dumps({'ok': True, 'text': text, 'ms': int((time.time() - started) * 1000),
                              'wav': wav, 'backend': _rec_mode}, ensure_ascii=False))
        except Exception as e:
            print(json.dumps({'ok': False, 'error': str(e)}, ensure_ascii=False))
        return 0
    if '--self-test' in argv:
        secs = float(argv[argv.index('--self-test') + 1]) if len(argv) > argv.index('--self-test') + 1 else 3.0
        rec_start()
        time.sleep(secs)
        handle_stop(pet)
        return 0
    emit(event='ready', pid=os.getpid())
    last_toggle = 0.0
    for line in sys.stdin:
        cmd = line.strip().lower()
        if cmd == 'toggle':
            now = time.time()
            if now - last_toggle < 0.6:
                emit(event='ignored', message='按太快，忽略这一下')
                continue
            last_toggle = now
            if _recording:
                handle_stop(pet)
            else:
                try:
                    rec_start()
                except Exception as e:
                    emit(event='error', message='开不了录音: %s' % e)
        elif cmd == 'start':
            # Alt+G 的 keydown 显式开录：不走 0.6 秒的连按去重，否则短按后再按会被吞掉
            if not _recording:
                try:
                    # 身体在 keydown 已经打过 stop-loud，这里别再同步等一遍 HTTP
                    rec_start(interrupt=False, prefer_mci=True)
                except Exception as e:
                    emit(event='error', message='开不了录音: %s' % e)
        elif cmd == 'stop':
            handle_stop(pet)
        elif cmd == 'cancel':
            handle_cancel()
        elif cmd in ('quit', 'exit'):
            break
    # 退出前先把常驻的耳朵收掉：不然身体关了，那个 1.5G 的 python 还挂着
    _res_close()
    if _recording:
        try:
            rec_stop()
        except Exception:
            pass
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
