#!/usr/bin/env python3
"""下载 PP-OCRv4 server 版 ONNX 模型到 server/models/（rapidocr 精度增强）。

rapidocr_onnxruntime 默认内置的是 mobile（轻量）模型，游戏这种艺术字场景识别
精度偏低。server 版模型更大更准，下载后 ocr.py 会自动检测并加载，无需配置。

用法（在目标机器上，用装好后端依赖的 python 执行）：
    python scripts/download_rapid_models.py
"""
from __future__ import annotations

import sys
import urllib.request
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent / "server" / "models"
MODELS = {
    "ch_PP-OCRv4_det_server.onnx": (
        "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.1/onnx/PP-OCRv4/det/ch_PP-OCRv4_det_server.onnx",
        "cfa39a3f298f6d3fc71789834d15da36d11a6c59b489fc16ea4733728012f786",
    ),
    "ch_PP-OCRv4_rec_server.onnx": (
        "https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.1/onnx/PP-OCRv4/rec/ch_PP-OCRv4_rec_server.onnx",
        "6a2676219be9907c7fc9cf61ebaa843bf2898777def567925b78886fcd90c07a",
    ),
}


def sha256(path: Path) -> str:
    import hashlib

    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def download(name: str, url: str, expect: str) -> None:
    target = BASE / name
    if target.exists() and sha256(target) == expect:
        print(f"[ok] 已存在且校验通过: {target}")
        return
    if target.exists():
        print(f"[..] 文件已存在但校验不符，重新下载: {target}")
    BASE.mkdir(parents=True, exist_ok=True)
    print(f"[..] 下载 {name} ...")
    urllib.request.urlretrieve(url, target)  # noqa: S310 - 官方固定 URL
    actual = sha256(target)
    if actual != expect:
        print(f"[!!] SHA256 不匹配: 期望 {expect}，实际 {actual}", file=sys.stderr)
        sys.exit(1)
    print(f"[ok] 完成: {target} ({target.stat().st_size / 1e6:.1f} MB，校验通过)")


def main() -> None:
    for name, (url, expect) in MODELS.items():
        download(name, url, expect)
    print("[ok] 全部就绪。重启答题服务即可自动加载 server 版模型。")


if __name__ == "__main__":
    main()
