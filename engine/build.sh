#!/bin/sh
# Compiles engine.c to ../engine.wasm (zig supplies clang + a tiny wasm libc)
cd "$(dirname "$0")" && uv run --no-project --with ziglang==0.13.0 python3 -m ziglang cc -target wasm32-wasi -mexec-model=reactor -msimd128 -O3 -ffast-math -fno-math-errno -Wl,--strip-all -o ../engine.wasm engine.c && ls -l ../engine.wasm
