#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""用本机 faster-whisper 把音频转成文字（离线，CPU）。

用途：① 给 GPT-SoVITS 找参考音的真实台词（prompt_text 必须和参考音对得上，
否则合成出来就是含混的哼叫）；② 验收合成结果到底念清楚没有。

注意：faster-whisper 1.2.1 自带的解码要新版 PyAV，本机 PyAV 旧了会报
`open() got an unexpected keyword argument 'metadata_errors'`，
所以先用 ffmpeg 解成 16k 单声道 f32 再喂 numpy。

用法：python 听写.py <音频> [<音频2> ...]
"""
import os
import subprocess
import sys

import numpy as np
from faster_whisper import WhisperModel

HERE = os.path.dirname(os.path.abspath(__file__))
MODEL_DIR = os.environ.get('DSH_PET_ASR_MODEL') or ''
FFMPEG = os.environ.get('DSH_PET_FFMPEG') or os.path.join(HERE, 'ffmpeg.exe')


def load_audio(path, sr=16000):
    cmd = [FFMPEG, '-nostdin', '-hide_banner', '-loglevel', 'error',
           '-i', path, '-f', 'f32le', '-acodec', 'pcm_f32le',
           '-ac', '1', '-ar', str(sr), '-']
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).copy()


def main():
    sys.stdout.reconfigure(encoding='utf-8')
    args = [a for a in sys.argv[1:]]
    model_dir = MODEL_DIR
    if '--model' in args:
        idx = args.index('--model')
        if idx + 1 < len(args):
            model_dir = args[idx + 1]
            del args[idx:idx + 2]
    if not args:
        print('用法：python 听写.py [--model 模型目录] <音频> [...]')
        return 2
    if not model_dir:
        print('没有指定本地听写模型：用 --model 或环境变量 DSH_PET_ASR_MODEL')
        return 2

    print('加载 %s ...' % os.path.basename(model_dir.rstrip('\\/')), flush=True)
    model = WhisperModel(model_dir, device='cpu', compute_type='int8', local_files_only=True)
    for path in args:
        try:
            audio = load_audio(path)
        except Exception as e:
            print('FILE=%s\nDECODE_ERR=%s\n-' % (path, e))
            continue
        segs, info = model.transcribe(audio, language='zh', beam_size=5, vad_filter=True)
        text = ''.join(s.text for s in segs).strip()
        print('FILE=%s' % path)
        print('LANG=%s DUR=%.2fs' % (info.language, info.duration))
        print('TEXT=%s' % (text if text else '(空)'))
        print('-')
    return 0


if __name__ == '__main__':
    sys.exit(main())
