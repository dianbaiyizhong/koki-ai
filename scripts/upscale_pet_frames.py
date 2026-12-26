#!/usr/bin/env python3
"""调用本机 Upscayl 的 ncnn/Vulkan 模型批量放大召唤兽动画帧。

原理：直接调用 Upscayl.app 内置的 upscayl-bin（与 GUI 使用完全相同的模型），
先按动作帧序列计算统一的 content 正方形裁剪框（帧间对齐、不抖动、不裁掉内容），
再逐帧 4x 超分，输出严格正方形，保留透明通道与中文目录层级。

用法示例：
  # 先试一只召唤兽（默认 digital-art-4x，4 倍）
  python3 scripts/upscale_pet_frames.py --only 兔子怪

  # 指定多只 / 换模型 / 2 倍
  python3 scripts/upscale_pet_frames.py --only 超级大熊猫 超级泡泡 --model ultrasharp-4x --scale 2

  # 全量放大（约 6.7 万帧，输出可能 6~8GB，请留足磁盘空间）
  python3 scripts/upscale_pet_frames.py --all --workers 4

  # 放大后生成图谱索引，供应用「切换资源」直接播放高清动画
  python3 scripts/upscale_pet_frames.py --only 兔子怪 --build-atlas
"""

from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
import time
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from PIL import Image

DEFAULT_APP = Path("/Applications/Upscayl.app/Contents/Resources")
DEFAULT_BIN = DEFAULT_APP / "bin" / "upscayl-bin"
DEFAULT_MODELS = DEFAULT_APP / "models"
DEFAULT_MODEL = "digital-art-4x"
DEFAULT_ROOT = Path(__file__).resolve().parent.parent / "xyq_pets_frames"
DEFAULT_OUT = Path(__file__).resolve().parent.parent / "xyq_pets_frames_upscaled"

# 这些目录属于元数据/索引，不是帧资源
SKIP_TOP = {"_meta", "_legacy_empty", "atlas.json", "manifest.json", "index.csv", "failed.txt"}


def locate_upscayl(bin_path: Path | None, models_path: Path | None):
    bin_path = bin_path or DEFAULT_BIN
    models_path = models_path or DEFAULT_MODELS
    if not bin_path.is_file():
        sys.exit(f"[error] 找不到 upscayl-bin: {bin_path}\n请通过 --bin 指定路径")
    if not models_path.is_dir():
        sys.exit(f"[error] 找不到模型目录: {models_path}\n请通过 --models 指定路径")
    return bin_path, models_path


def list_models(models_dir: Path) -> list[str]:
    return sorted({p.name.rsplit(".", 1)[0] for p in models_dir.glob("*.param")})


def collect_frames(root: Path, out_root: Path, only: list[str]) -> tuple[list[tuple[Path, Path]], list[tuple[Path, Path]]]:
    """扫描待放大的帧，以及需要重建的相对符号链接。返回 (帧任务, 链接任务)。"""
    frames: list[tuple[Path, Path]] = []
    links: list[tuple[Path, Path]] = []
    terms = [s.strip() for s in only if s.strip()]

    def matched(rel: str) -> bool:
        if not terms:
            return True
        return any(t in rel for t in terms)

    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dp = Path(dirpath)
        rel_dir = dp.relative_to(root)
        if rel_dir.parts and rel_dir.parts[0] in SKIP_TOP:
            dirnames[:] = []
            continue

        # 符号链接目录：记录并在输出中重建别名，避免重复放大
        keep_dirs = []
        for name in dirnames:
            p = dp / name
            if p.is_symlink():
                target_rel = os.path.relpath(os.path.realpath(p), root)
                dst_link = out_root / rel_dir / name
                if matched(str(rel_dir / name)):
                    links.append((dst_link, target_rel))
            else:
                keep_dirs.append(name)
        dirnames[:] = keep_dirs

        for name in filenames:
            if not name.lower().endswith(".png"):
                continue
            if not matched(str(rel_dir / name)):
                continue
            src = dp / name
            dst = out_root / rel_dir / name
            frames.append((src, dst))

    return frames, links


def _square_from_bbox(bb: tuple[int, int, int, int], size: tuple[int, int],
                      pad: int, min_side: int) -> tuple[int, int, int]:
    """由内容框算出统一的正方形画布边长和原图偏移 (side, offset_x, offset_y)。

    offset 是原图左上角在正方形画布中的坐标（可为负），保证内容完整不被裁掉。
    """
    w, h = size
    x0, y0, x1, y1 = bb
    side = max(x1 - x0, y1 - y0) + 2 * pad
    side = max(side, min_side)
    side = ((side + 3) // 4) * 4  # 对齐 4 的倍数，便于 4x 超分
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    ox = int(round(side / 2 - cx))
    oy = int(round(side / 2 - cy))
    return side, ox, oy


def plan_square_crops(frames: list[tuple[Path, Path]], root: Path, pad: int,
                      min_side: int, workers: int) -> dict[str, list[int]]:
    """按动作帧序列统一计算正方形裁剪方案，避免相邻帧抖动。

    返回 {相对路径: [side, offset_x, offset_y]}。
    """
    groups: dict[Path, list[Path]] = defaultdict(list)
    for src, _ in frames:
        groups[src.parent].append(src)

    def probe(src: Path):
        with Image.open(src) as im0:
            im = im0.convert("RGBA")
            # 全透明帧无 bbox，用整图作为内容，保证使用同组统一框
            bb = im.getbbox() or (0, 0, im.width, im.height)
            return im.size, bb

    plan: dict[str, list[int]] = {}
    for folder, paths in groups.items():
        with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
            infos = list(pool.map(probe, paths))
        sizes = {sz for sz, _ in infos}
        if len(sizes) == 1:
            sz = sizes.pop()
            x0 = min(bb[0] for _, bb in infos)
            y0 = min(bb[1] for _, bb in infos)
            x1 = max(bb[2] for _, bb in infos)
            y1 = max(bb[3] for _, bb in infos)
            spec = _square_from_bbox((x0, y0, x1, y1), sz, pad, min_side)
            for src in paths:
                plan[str(src.relative_to(root))] = list(spec)
        else:
            # 同目录帧尺寸不一致时逐帧计算，仍保证每帧为正方形
            for src, (sz, bb) in zip(paths, infos):
                plan[str(src.relative_to(root))] = list(_square_from_bbox(bb, sz, pad, min_side))
    return plan


def load_or_plan_crops(frames: list[tuple[Path, Path]], root: Path, out_root: Path,
                       pad: int, min_side: int, workers: int, replan: bool) -> dict[str, list[int]]:
    cache = out_root / "_meta" / "square_crops.json"
    boxes: dict[str, list[int]] = {}
    if not replan and cache.is_file():
        try:
            data = json.loads(cache.read_text(encoding="utf-8"))
            if data.get("pad") == pad and data.get("min_side") == min_side and isinstance(data.get("boxes"), dict):
                boxes = data["boxes"]
        except (OSError, ValueError):
            pass

    # 只补算缺失分组；按整组重算，保证同一动作帧序列共用同一个框
    missing_folders = {src.parent for src, _ in frames if str(src.relative_to(root)) not in boxes}
    todo = [(src, dst) for src, dst in frames if src.parent in missing_folders]
    if todo:
        t0 = time.time()
        boxes.update(plan_square_crops(todo, root, pad, min_side, workers))
        cache.parent.mkdir(parents=True, exist_ok=True)
        cache.write_text(json.dumps({"pad": pad, "min_side": min_side, "boxes": boxes},
                                    ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(f"[crop] 已按动作序列规划 {len(missing_folders)} 组正方形裁剪框"
              f"（累计 {len(boxes)} 帧），用时 {time.time() - t0:.1f}s，缓存 {cache}", flush=True)
    return boxes


def groups_of(frames: list[tuple[Path, Path]]) -> set[Path]:
    return {src.parent for src, _ in frames}


def run_one(task: tuple[Path, Path], bin_path: Path, models_dir: Path,
            model: str, scale: int, overwrite: bool,
            crop_spec: list[int] | None = None) -> tuple[Path, bool, str]:
    src, dst = task
    if dst.is_file() and dst.stat().st_size > 0 and not overwrite:
        return src, True, "skip"
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.stem + ".upscayl_tmp.png")

    try:
        with tempfile.TemporaryDirectory(prefix="upscayl_") as td:
            td_path = Path(td)
            if crop_spec is not None:
                side, ox, oy = crop_spec
                with Image.open(src) as im0:
                    im = im0.convert("RGBA")
                square = Image.new("RGBA", (side, side), (0, 0, 0, 0))
                square.paste(im, (ox, oy))
                inp = td_path / "square.png"
                square.save(inp, compress_level=3)
                out_file = td_path / "up.png"
            else:
                inp = src
                out_file = tmp

            cmd = [
                str(bin_path),
                "-i", str(inp),
                "-o", str(out_file),
                "-m", str(models_dir),
                "-n", model,
                "-s", str(scale),
                "-f", "png",
            ]
            try:
                r = subprocess.run(cmd, capture_output=True, text=True, timeout=180)
            except subprocess.TimeoutExpired:
                return src, False, "timeout"
            if r.returncode != 0 or not out_file.is_file() or out_file.stat().st_size == 0:
                msg = (r.stderr or r.stdout or "").strip().splitlines()[-1:] or ["unknown error"]
                return src, False, msg[0][:160]

            if crop_spec is not None:
                side, _, _ = crop_spec
                expected = (side * scale, side * scale)
                with Image.open(out_file) as up_im:
                    up = up_im.convert("RGBA")
                    if up.size != expected:
                        canvas = Image.new("RGBA", expected, (0, 0, 0, 0))
                        canvas.paste(up, (0, 0))
                        canvas.save(tmp, compress_level=6)
                    else:
                        up.save(tmp, compress_level=6)
    except Exception as e:  # noqa: BLE001
        if tmp.exists():
            tmp.unlink()
        return src, False, f"{type(e).__name__}: {str(e)[:120]}"

    os.replace(tmp, dst)
    return src, True, "ok"


def main() -> int:
    ap = argparse.ArgumentParser(description="调用本机 Upscayl 模型批量放大召唤兽动画帧")
    ap.add_argument("--root", type=Path, default=DEFAULT_ROOT, help="原始帧根目录")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT, help="放大结果输出根目录")
    ap.add_argument("--only", nargs="+", default=[], help="仅处理相对路径包含这些关键字的召唤兽/目录")
    ap.add_argument("--all", action="store_true", help="显式确认处理全部召唤兽")
    ap.add_argument("--bin", type=Path, default=None, help="upscayl-bin 路径")
    ap.add_argument("--models", type=Path, default=None, help="模型目录路径")
    ap.add_argument("--model", default=DEFAULT_MODEL, help="模型名（不含扩展名）")
    ap.add_argument("--scale", type=int, default=4, choices=[2, 3, 4], help="放大倍数")
    ap.add_argument("--workers", type=int, default=4, help="并发进程数（GPU 共享，建议 2~6）")
    ap.add_argument("--no-crop", action="store_true", help="关闭正方形预裁剪（整张原图直接超分）")
    ap.add_argument("--crop-pad", type=int, default=12, help="正方形裁剪留白像素（按原图尺寸计，默认 12）")
    ap.add_argument("--min-side", type=int, default=64, help="正方形裁剪最小边长（按原图尺寸计，默认 64）")
    ap.add_argument("--replan", action="store_true", help="重新计算正方形裁剪方案缓存")
    ap.add_argument("--overwrite", action="store_true", help="覆盖已存在的输出文件")
    ap.add_argument("--build-atlas", action="store_true", help="完成后生成 atlas.json，供应用图谱页加载")
    ap.add_argument("--list-models", action="store_true", help="列出可用模型后退出")
    args = ap.parse_args()

    bin_path, models_dir = locate_upscayl(args.bin, args.models)
    available = list_models(models_dir)
    if args.list_models:
        print("可用模型：")
        for m in available:
            print("  " + m)
        return 0
    if args.model not in available:
        sys.exit(f"[error] 模型 {args.model} 不存在，可用：{', '.join(available)}")
    if not args.root.is_dir():
        sys.exit(f"[error] 找不到帧根目录：{args.root}")
    if not args.only and not args.all:
        sys.exit("[error] 请指定 --only 召唤兽名，或加 --all 确认全量放大")

    frames, links = collect_frames(args.root, args.out, args.only)
    if not frames:
        sys.exit(f"[error] 没有匹配到任何 PNG 帧（root={args.root}, only={args.only}）")

    todo = [t for t in frames if args.overwrite or not (t[1].is_file() and t[1].stat().st_size > 0)]
    crop_boxes = {} if args.no_crop else load_or_plan_crops(
        frames, args.root, args.out, args.crop_pad, args.min_side, args.workers, args.replan)
    print(f"[upscale] 模型 {args.model} ×{args.scale} | 预裁剪 {'正方形' if not args.no_crop else '关闭'} | "
          f"匹配 {len(frames)} 帧 | 待处理 {len(todo)} 帧 | "
          f"别名链接 {len(links)} | 并发 {args.workers}", flush=True)
    ok = fail = 0
    if not todo:
        print("[upscale] 全部已存在，无需处理。", flush=True)
    else:
        t0 = time.time()
        failures: list[str] = []
        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
            futs = [pool.submit(run_one, t, bin_path, models_dir, args.model, args.scale,
                                args.overwrite, crop_boxes.get(str(t[0].relative_to(args.root))))
                    for t in todo]
            for i, fut in enumerate(as_completed(futs), 1):
                src, success, status = fut.result()
                if success:
                    ok += 1
                else:
                    fail += 1
                    failures.append(f"{status}\t{src}")
                if i % 50 == 0 or i == len(todo):
                    print(f"[upscale] {i}/{len(todo)}  成功 {ok} 失败 {fail}  "
                          f"用时 {time.time() - t0:.1f}s", flush=True)
        if failures:
            log = args.out / "upscale_failed.txt"
            log.parent.mkdir(parents=True, exist_ok=True)
            log.write_text("\n".join(failures) + "\n", encoding="utf-8")
            print(f"[warn] {fail} 帧失败，详情见 {log}", flush=True)

    # 重建共享造型的符号链接别名（指向输出目录中的目标）
    made_links = 0
    for dst_link, rel_target in links:
        if dst_link.is_symlink() or dst_link.exists():
            continue
        abs_target = args.out / rel_target
        if not abs_target.is_dir():
            continue
        dst_link.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.symlink(os.path.relpath(abs_target, dst_link.parent), dst_link,
                       target_is_directory=True)
            made_links += 1
        except OSError:
            pass
    if made_links:
        print(f"[upscale] 重建别名链接 {made_links} 个", flush=True)

    if args.build_atlas:
        import shutil
        src_manifest = args.root / "manifest.json"
        dst_manifest = args.out / "manifest.json"
        if src_manifest.is_file() and not dst_manifest.exists():
            shutil.copy2(src_manifest, dst_manifest)
        script = Path(__file__).resolve().parent / "build_pet_atlas.py"
        subprocess.run([sys.executable, str(script), "--root", str(args.out)], check=True)

    print(f"[upscale] 完成：{args.out}", flush=True)
    return 0 if fail == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
