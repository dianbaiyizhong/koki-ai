#!/usr/bin/env python3
"""采集梦幻西游召唤兽头像并按中文目录归类。

头像 URL 规则与图鉴页面 sideImgUrl 一致：
  https://xyq.res.netease.com/zt/2020/chargif4/{id}.png
其中 summon 表键（sum_id）对应侧边栏头像；进阶/变异造型 ID 也有对应头像（45x45 RGBA）。

归类：
  <大类>/[等级/]<召唤兽名字>/头像.png             <- 图鉴 261 只召唤兽的根级头像
  <大类>/[等级/]<召唤兽名字>/<形态标签>/头像.png   <- 该造型对应的头像（若存在）
  avatars.json                                    <- id -> 相对路径 / 名字 索引
"""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

AVATAR_TPL = "https://xyq.res.netease.com/zt/2020/chargif4/{id}.png"
DEFAULT_ROOT = Path(__file__).resolve().parent.parent / "xyq_pets_frames"


def http_get(url: str, timeout: float = 20.0) -> bytes | None:
    for _ in range(2):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            time.sleep(0.4)
        except Exception:  # noqa: BLE001
            time.sleep(0.4)
    return None


def probe(url: str) -> tuple[int, int]:
    """返回 (id, 文件大小)，不存在返回 0。"""
    i = int(url.rsplit("/", 1)[-1][:-4])
    try:
        req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=12) as r:
            return i, int(r.headers.get("Content-Length") or 0)
    except Exception:  # noqa: BLE001
        return i, 0


def main() -> int:
    ap = argparse.ArgumentParser(description="采集召唤兽头像并按中文目录归类")
    ap.add_argument("--root", type=Path, default=DEFAULT_ROOT, help="帧资源根目录（含 _meta 与 manifest.json）")
    ap.add_argument("--workers", type=int, default=16, help="并发请求数")
    ap.add_argument("--refresh", action="store_true", help="强制重新探测头像 ID 列表")
    args = ap.parse_args()

    root = args.root.resolve()
    meta = root / "_meta"
    manifest_path = root / "manifest.json"
    if not meta.is_dir() or not manifest_path.is_file():
        sys.exit(f"[error] 找不到元数据目录或 manifest.json：{root}")

    summon = json.loads((meta / "gsync_paged_list.json").read_text(encoding="utf-8"))["data"][0]["json_data"]["summon"]
    frames = json.loads((meta / "frame.json").read_text(encoding="utf-8"))
    master = json.loads((meta / "zhaohuanshou.json").read_text(encoding="utf-8")) if (meta / "zhaohuanshou.json").is_file() else {}
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    # 候选 ID：召唤兽、造型、主表及其进阶/形态引用
    candidates = (
        {int(k) for k in summon}
        | {int(k.split("-", 1)[0]) for k in frames}
        | {int(k) for k in master}
        | {int(v["JinJieShape"]) for v in master.values() if str(v.get("JinJieShape", "")).isdigit()}
        | {int(v["ByShape"]) for v in master.values() if str(v.get("ByShape", "")).isdigit()}
    )

    cache = meta / "avatar_probe.json"
    if cache.is_file() and not args.refresh:
        sizes = {int(k): v for k, v in json.loads(cache.read_text(encoding="utf-8")).items()}
        if not candidates.issubset(set(sizes)):
            args.refresh = True
    if args.refresh or not cache.is_file():
        print(f"[avatar] 探测 {len(candidates)} 个候选 ID 的头像 ...", flush=True)
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            sizes = dict(pool.map(probe, [AVATAR_TPL.format(id=i) for i in sorted(candidates)]))
        cache.write_text(json.dumps({str(k): v for k, v in sizes.items()}), encoding="utf-8")

    available = sorted(i for i, n in sizes.items() if n > 0)
    print(f"[avatar] 可用头像 {len(available)} 个（图鉴召唤兽 {len(set(map(int, summon)) & set(available))} 只）",
          flush=True)

    # 中文归属映射
    pet_roots: dict[str, str] = {}
    form_dirs: dict[int, list[str]] = {}
    names: dict[int, str] = {}
    for e in manifest.get("entries", []):
        mid = int(e["model_id"])
        rel = e["rel_dir"].strip("/")
        real = os.path.realpath(root / rel)
        rel = os.path.relpath(real, root)  # 归一化符号链接别名
        parts = rel.split("/")
        if e.get("sum_id") not in ("", "-", None):
            pet_root = "/".join(parts[: 3 if e.get("subcat") else 2])
            pet_roots[str(e["sum_id"])] = pet_root
        if mid not in form_dirs:
            form_dirs[mid] = []
        if rel not in form_dirs[mid]:
            form_dirs[mid].append(rel)
        if e.get("pet_name"):
            names[mid] = e["pet_name"]
    for sid, info in summon.items():
        names.setdefault(int(sid), info["name"].strip())
    for sid, info in master.items():
        names.setdefault(int(sid), info["Name"].strip())

    # 每张头像只下载一次
    raw: dict[int, bytes] = {}
    def already_saved(i: int) -> bool:
        p = pet_roots.get(str(i))
        if p and (root / p / "头像.png").is_file():
            return True
        return i in form_dirs and all((root / d / "头像.png").is_file() for d in form_dirs[i])

    to_fetch = [i for i in available if not already_saved(i)]
    if to_fetch:
        print(f"[avatar] 下载 {len(to_fetch)} 张头像 ...", flush=True)
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            results = list(pool.map(lambda i: (i, http_get(AVATAR_TPL.format(id=i))), to_fetch))
        for i, data in results:
            if data:
                raw[i] = data
        print(f"[avatar] 下载成功 {len(raw)}/{len(to_fetch)}", flush=True)

    # 写入磁盘并生成索引
    index: dict[str, dict] = {}
    written = 0
    fallback_dir = root / "其他召唤兽" / "头像"
    for i in available:
        targets: list[Path] = []
        if str(i) in pet_roots:
            targets.append(root / pet_roots[str(i)] / "头像.png")
        for d in form_dirs.get(i, []):
            targets.append(root / d / "头像.png")
        if not targets:
            targets.append(fallback_dir / f"{i}.png")
        targets = list(dict.fromkeys(targets))

        cached = next((p for p in targets if p.is_file() and p.stat().st_size > 0), None)
        if cached is not None:
            payload = cached.read_bytes()
        else:
            payload = raw.get(i) or http_get(AVATAR_TPL.format(id=i))
            if not payload:
                print(f"[warn] 下载失败：{i}", flush=True)
                continue

        for t in targets:
            if t.is_file() and t.stat().st_size > 0:
                continue
            t.parent.mkdir(parents=True, exist_ok=True)
            t.write_bytes(payload)
            written += 1
        index[str(i)] = {
            "file": os.path.relpath(targets[0], root).replace(os.sep, "/"),
            "name": names.get(i, ""),
            "summon": str(i) in summon,
        }

    (root / "avatars.json").write_text(
        json.dumps({"count": len(index), "avatars": index}, ensure_ascii=False,
                   separators=(",", ":")),
        encoding="utf-8",
    )
    print(f"[avatar] 写入 {written} 个头像文件，索引 {len(index)} 条 -> {root / 'avatars.json'}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
