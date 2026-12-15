"""Создание только синтетических тестовых примеров Piper с одинаковой длиной файлов для двух движков."""
import json
from pathlib import Path
import random
import struct
import subprocess
import sys
import wave

import onnxruntime
from piper_tts.config import PiperConfig, SynthesisConfig
from piper_tts.voice import PiperVoice

model = Path('irina.onnx')
options = onnxruntime.SessionOptions()
options.intra_op_num_threads = 1
options.inter_op_num_threads = 1
onnxruntime.set_seed(192)
voice = PiperVoice(onnxruntime.InferenceSession(str(model), sess_options=options, providers=['CPUExecutionProvider']),
                   PiperConfig.from_dict(json.loads(Path('irina.onnx.json').read_text())))
directory = Path('inbox')
directory.mkdir(exist_ok=True)
for row in json.load(sys.stdin):
    filename = directory / (row['id'] + '.wav')
    if filename.exists():
        continue
    raw = b''.join(chunk.audio_int16_bytes for chunk in voice.synthesize(row['text'], SynthesisConfig(noise_scale=0.3, noise_w_scale=0.3)))
    speed = len(raw) / (voice.config.sample_rate * 2) / (row['seconds'] - 0.35)
    print(row['id'], 'speed', round(speed, 3), flush=True)
    subprocess.run(['./ffmpeg', '-nostdin', '-loglevel', 'error', '-f', 's16le', '-ar', str(voice.config.sample_rate),
                    '-ac', '1', '-i', 'pipe:0', '-af', f'atempo={speed},apad', '-ar', '16000', '-t', str(row['seconds']),
                    '-threads', '1', '-y', str(filename)], input=raw, check=True)
random.seed(192)
for name in ('silence', 'noise'):
    with wave.open(str(directory / (name + '.wav')), 'wb') as file:
        file.setparams((1, 2, 16000, 0, 'NONE', ''))
        file.writeframes(b''.join(struct.pack('<h', 0 if name == 'silence' else random.randint(-4000, 4000)) for _ in range(80000)))
