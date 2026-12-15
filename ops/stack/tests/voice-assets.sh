#!/usr/bin/env bash
# Подключается из двух изолированных тестов. Пути и trap созданы вызывающим сценарием.
archive=local-whisper-mcp-1.2.0-linux-x64.tar.gz
cd "$assets"
sha256sum -c --status <<'SUMS'
7e143e986ce8d76510df5272ecee206bf8e259a77bb9074369767482b16021b3  local-whisper-mcp-1.2.0-linux-x64.tar.gz
cd702189cb5e608c8bc487f4b151db593c4455925b37cc06ef76b44861911db1  whisper.tar.gz
60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe  ggml-base.bin
1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b  ggml-small.bin
4b728cb782e535c3042df35a7f29c08a720e72ceb3ad681d5bc786db4011fadd  irina.onnx
f525573fbc96f2f8c07cb4a1299496bd1aee3b807c81a27f408a6a282310491f  irina.onnx.json
0d709a0bed1a43f24cd2c420878c63afea4580671b6949ad19ed124572f3bc3d  ffmpeg
SUMS
cd "$work"
tar xf "$assets/whisper.tar.gz"
tar xf "$assets/$archive"
ln -s "$assets"/{ffmpeg,ggml-base.bin,ggml-small.bin,irina.onnx,irina.onnx.json} .
for library in runtimes/linux-x64/libggml*.so; do ln -s "$(basename "$library")" "$library.0"; done
ln -s libwhisper.so runtimes/linux-x64/libwhisper.so.1
gcc -Wall -Wextra -Werror -O2 -DMODEL_DIR='"./"' -Iwhisper.cpp-1.8.5/include -Iwhisper.cpp-1.8.5/ggml/include \
  "$root/workers/speech/recognize.c" -o recognize -Lruntimes/linux-x64 -Wl,-rpath-link,runtimes/linux-x64 -lwhisper
