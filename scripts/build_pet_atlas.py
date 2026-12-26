#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
扫描已下载的召唤兽动画帧目录，生成前端图谱所需的轻量索引 atlas.json。

用法：
  python3 scripts/build_pet_atlas.py [--root ./xyq_pets_frames]

索引结构：
{
  "version": 1,
  "generated_at": "...",
  "stats": {"pets": ..., "forms": ..., "frame_groups": ..., "frames": ...},
  "categories": ["神兽", "普通召唤兽", ...],
  "actions": ["站立", "行走", "施法", "攻击"],
  "variants": ["普通", "变异", "三星变异"],
  "pets": [
    {
      "key": "普通召唤兽/35级/兔子怪",
      "name": "兔子怪",
      "category": "普通召唤兽",
      "subcat": "35级",
      "thumb": "普通召唤兽/35级/兔子怪/未进阶/普通/站立/stand0000.png",
      "forms": [
        {
          "key": "普通召唤兽/35级/兔子怪/未进阶",
          "label": "未进阶",
          "variants": {
            "普通": {
              "站立": {"prefix": "stand", "width": 4, "start": 0, "count": 12}
            }
          }
        }
      ]
    }
  ]
}

帧文件 URL：<base>/frames/<form.key>/<variant>/<action>/<filename>
其中 filename = prefix + str(start + i).zfill(width) + '.png'，
若帧号不连续则使用 files 数组显式列出。
"""

from __future__ import annotations

import argparse
import json
import os
import re
import time
from collections import OrderedDict
from pathlib import Path

ACTIONS = ("站立", "行走", "施法", "攻击", "倒地")
VARIANTS = ("普通", "变异", "三星变异")
TRAILING_DIGITS = re.compile(r"(\d+)$")


def frame_spec(folder: Path) -> dict | None:
    """推断一个动作目录内的帧命名规律，尽量压缩为 prefix/width/start/count。"""
    try:
        names = sorted(f.name for f in folder.iterdir() if f.is_file() and f.name.endswith(".png"))
    except OSError:
        return None
    if not names:
        return None

    parsed = []
    for name in names:
        stem = name[:-4]
        match = TRAILING_DIGITS.search(stem)
        if not match:
            return {"files": names}
        parsed.append((int(match.group(1)), stem[: match.start()], len(match.group(1))))

    shapes = {(p, w) for _, p, w in parsed}
    if len(shapes) != 1:
        return {"files": names}
    prefix, width = next(iter(shapes))
    nums = sorted(n for n, _, _ in parsed)
    if nums == list(range(nums[0], nums[0] + len(nums))):
        return {"prefix": prefix, "width": width, "start": nums[0], "count": len(nums)}
    return {"files": names}


def scan_frames(root: Path) -> tuple[list[dict], dict]:
    manifest_path = root / "manifest.json"
    if not manifest_path.exists():
        raise FileNotFoundError(f"找不到 {manifest_path}，请先运行 crawl_xyq_pet_frames.py")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    pets: OrderedDict[str, dict] = OrderedDict()
    seen_dirs: set[str] = set()  # 别名链接指向同一真实目录，统计时去重
    frame_groups = 0
    total_frames = 0
    form_count = 0
    avatar_count = 0

    for entry in manifest.get("entries", []):
        rel_dir = entry.get("rel_dir", "").strip("/")
        form_dir = root / rel_dir
        if not form_dir.is_dir():
            continue

        pet_key = "/".join(p for p in (entry.get("category", ""), entry.get("subcat", ""), entry.get("pet_name", "")) if p)
        if not pet_key:
            continue

        variants: dict[str, dict[str, dict]] = {}
        for vname in VARIANTS:
            vdir = form_dir / vname
            if not vdir.is_dir():
                continue
            actions: dict[str, dict] = {}
            for aname in ACTIONS:
                action_dir = vdir / aname
                spec = frame_spec(action_dir)
                if spec:
                    actions[aname] = spec
                    real = os.path.realpath(action_dir)
                    if real not in seen_dirs:
                        seen_dirs.add(real)
                        frame_groups += 1
                        total_frames += spec.get("count", len(spec.get("files", [])))
            if actions:
                variants[vname] = actions

        if not variants:
            continue  # 0 帧占位造型不进入图谱

        label_parts = [p for p in (entry.get("stage", ""), entry.get("form", ""), entry.get("evolve", "")) if p and p != "造型"]
        label = "_".join(label_parts) or "造型"

        form = {
            "key": rel_dir,
            "label": label,
            "variants": variants,
        }
        form_count += 1

        if pet_key not in pets:
            parts = rel_dir.split("/")
            pet_root = "/".join(parts[: 3 if entry.get("subcat") else 2])
            avatar_file = root / pet_root / "头像.png"
            avatar = f"{pet_root}/头像.png" if avatar_file.is_file() else ""
            if avatar:
                avatar_count += 1
            thumb = ""
            for vname, actions in variants.items():
                for aname in ("站立", "行走", "施法", "攻击", "倒地"):
                    spec = actions.get(aname)
                    if not spec:
                        continue
                    fname = (
                        f"{spec['prefix']}{spec['start']:0{spec['width']}d}.png"
                        if "prefix" in spec
                        else spec["files"][0]
                    )
                    thumb = f"{rel_dir}/{vname}/{aname}/{fname}"
                    break
                if thumb:
                    break
            pets[pet_key] = {
                "key": pet_key,
                "name": entry.get("pet_name", ""),
                "category": entry.get("category", ""),
                "subcat": entry.get("subcat", ""),
                "avatar": avatar,
                "thumb": thumb,
                "forms": [],
            }
        pets[pet_key]["forms"].append(form)

    # 形态按目录名排序，保证 形态一、形态二、形态三... 顺序一致
    for pet in pets.values():
        pet["forms"].sort(key=lambda f: f["key"])

    stats = {
        "pets": len(pets),
        "forms": form_count,
        "frame_groups": frame_groups,
        "frames": total_frames,
        "avatars": avatar_count,
    }
    return list(pets.values()), stats


def main() -> int:
    ap = argparse.ArgumentParser(description="生成召唤兽图谱索引 atlas.json")
    ap.add_argument("--root", default="xyq_pets_frames", help="帧资源根目录（默认 ./xyq_pets_frames）")
    ap.add_argument("--out", default="", help="输出文件路径（默认 <root>/atlas.json）")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    out = Path(args.out).resolve() if args.out else root / "atlas.json"
    pets, stats = scan_frames(root)
    categories = sorted({p["category"] for p in pets})
    atlas = {
        "version": 1,
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "stats": stats,
        "categories": categories,
        "actions": list(ACTIONS),
        "variants": list(VARIANTS),
        "pets": pets,
    }
    out.write_text(json.dumps(atlas, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[atlas] 已生成 {out}")
    print(f"[atlas] {stats['pets']} 只召唤兽 / {stats['forms']} 个形态 / "
          f"{stats['frame_groups']} 组动作 / {stats['frames']} 帧 / "
          f"{stats['avatars']} 个头像 / {out.stat().st_size / 1024:.1f} KB")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
