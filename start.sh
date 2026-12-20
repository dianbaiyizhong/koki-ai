#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

# 使用本机已装齐依赖的 conda 环境，可用 KOKI_PYTHON 覆盖
PY="${KOKI_PYTHON:-/Users/huanghaoming/miniconda3/envs/rapidocr/bin/python}"

# OCR 后端：ocrmac（默认，macOS Vision，快且准）/ rapidocr（跨平台）
# 该环境已同时装好 ocrmac 与 rapidocr_onnxruntime，可随时用环境变量切换。
export KOKI_OCR_BACKEND="${KOKI_OCR_BACKEND:-ocrmac}"

if [ ! -f server/data/bank.sqlite ]; then
  "$PY" scripts/build_bank.py
fi

exec "$PY" -m server.app
