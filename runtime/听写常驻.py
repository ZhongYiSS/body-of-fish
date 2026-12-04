#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""常驻的耳朵：whisper 模型只加载一次，之后一行一句地转写（给 `听.py` 用）。

干什么
    监听 stdin 的 JSON 行，每来一句 `{"wav": "绝对路径"}` 就转写一次音频，
    结果写一行 JSON 回 stdout。模型在进程起来时加载一次，后面每次只做解码，
    省掉每句重载 1.5G 模型的 2.5~3 秒。

什么时候用
    `听.py`（Alt+T 那条路）判断「听常驻」开着的时候，起本进程并复用它；
    也可以手动跑来自测：`python 听写常驻.py --file a.wav --file b.wav`。

什么时候别用
    ① 想验证 `prompt_text` 和参考音对不对（那种一次性的核对，直接跑 `听写.py` 就行，
       别为了两句话让模型在内存里常驻）；
    ② 机器内存紧（medium 模型常驻约 1.5G 常驻集）——`听.py` 会在闲置 10 分钟后自己收掉。

协议（一行一条，UTF-8）
    进：{"wav":"临时目录\rec-xxx.wav"}  /  {"cmd":"ping"}  /  {"cmd":"quit"}
    出：{"ok":true,"event":"ready","loadMs":1234}          ← 进程起来、模型加载完（只会有一条）
        {"ok":true,"text":"……","dur":3.2,"ms":780,"threads":22}
        {"ok":false,"error":"……"}
        {"ok":true,"event":"pong"}

常见坑
    * faster-whisper 自带的解码要新版 PyAV，本机 PyAV 旧了会报
      `open() got an unexpected keyword argument 'metadata_errors'` →
      所以跟 `听写.py` 一样，先用 ffmpeg 解成 16k 单声道 f32，再喂 numpy。
    * Windows 上管道不能用 select 做超时；调用方读的时候要在子线程里读，别在主线程死等。
    * `cpu_threads` 取「核数-2」是为了别把整机顶满（实测 4.35s → 3.85s），
      核数很大时也别超过 16，再多反而不涨反跌。
"""
import json
import os
import subprocess
import sys
import time

import numpy as np
from faster_whisper import WhisperModel

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = os.environ.get('DSH_PET_ASR_MODEL') or ''
FFMPEG = os.environ.get('DSH_PET_FFMPEG') or os.path.join(HERE, 'ffmpeg.exe')


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + '\n')
    sys.stdout.flush()


def load_audio(path, sr=16000):
    cmd = [FFMPEG, '-nostdin', '-hide_banner', '-loglevel', 'error',
           '-i', path, '-f', 'f32le', '-acodec', 'pcm_f32le',
           '-ac', '1', '-ar', str(sr), '-']
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).copy()


def pick_threads():
    cores = os.cpu_count() or 4
    return max(1, min(16, cores - 2))


def main():
    # stdin 也要 UTF-8：中文路径按 cp936 读会 UnicodeDecodeError 直接把进程带走（实测踩到）
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    sys.stderr.reconfigure(encoding='utf-8')

    # 手动自测：--file a.wav [--file b.wav]，不读 stdin，转完就退
    files = []
    argv = sys.argv[1:]
    for i, a in enumerate(argv):
        if a == '--file' and i + 1 < len(argv):
            files.append(argv[i + 1])

    if not MODEL_DIR:
        emit({'ok': False, 'event': 'error', 'error': '没有指定本地听写模型（DSH_PET_ASR_MODEL）'})
        return 2

    t0 = time.time()
    threads = pick_threads()
    # cpu_threads 是构造函数参数（不是 transcribe 的），写在 transcribe() 上会 TypeError
    model = WhisperModel(MODEL_DIR, device='cpu', compute_type='int8',
                         cpu_threads=threads, local_files_only=True)
    load_ms = int((time.time() - t0) * 1000)
    emit({'ok': True, 'event': 'ready', 'loadMs': load_ms, 'threads': threads})

    def transcribe(path):
        t = time.time()
        audio = load_audio(path)
        segs, info = model.transcribe(audio, language='zh', beam_size=5, vad_filter=True)
        text = ''.join(s.text for s in segs).strip()
        return {'ok': True, 'text': text, 'dur': round(float(info.duration or 0), 2),
                'ms': int((time.time() - t) * 1000), 'threads': threads}

    if files:
        for p in files:
            try:
                emit(transcribe(p))
            except Exception as e:
                emit({'ok': False, 'error': str(e)})
        return 0

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as e:
            emit({'ok': False, 'error': 'bad-json: %s' % e})
            continue
        cmd = str(req.get('cmd') or '')
        if cmd == 'quit':
            return 0
        if cmd == 'ping':
            emit({'ok': True, 'event': 'pong'})
            continue
        wav = str(req.get('wav') or '').strip()
        if not wav:
            emit({'ok': False, 'error': 'no-wav'})
            continue
        if not os.path.exists(wav):
            emit({'ok': False, 'error': 'not-found: %s' % wav})
            continue
        try:
            emit(transcribe(wav))
        except Exception as e:
            emit({'ok': False, 'error': str(e)})
    return 0


if __name__ == '__main__':
    sys.exit(main())