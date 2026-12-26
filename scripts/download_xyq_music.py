#!/usr/bin/env python3
"""下载《梦幻西游》电脑版游戏原声音乐站（https://xyq.163.com/gamemusic/）的全部场景音乐。

自动从页面提取分类名、打包 JS 与 APlayer 播放列表，按「分类/曲名.mp3」归类保存，
并附带官方 BOSS 配音打包 zip 与 manifest.json / index.csv 清单。

用法：
  python3 scripts/download_xyq_music.py
  python3 scripts/download_xyq_music.py --workers 6 --overwrite
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

PAGE = "https://xyq.163.com/gamemusic/"
DEFAULT_OUT = Path(__file__).resolve().parent.parent / "xyq_gamemusic"
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
ILLEGAL = re.compile(r'[\\/:*?"<>|\r\n\t]')


def fetch(url: str, timeout: int = 40) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": PAGE})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def unescape_js_str(raw: str) -> str:
    return json.loads('"' + raw + '"')


def safe_name(name: str) -> str:
    return ILLEGAL.sub("_", name).strip() or "未命名"


def parse_site() -> tuple[list[dict], list[str]]:
    html = fetch(PAGE).decode("utf-8", errors="replace")
    cats = re.findall(r'<div class="tab_item[^"]*">.*?<p>(.*?)</p>', html, re.S)
    cats = [re.sub(r"^梦幻西游\s*", "", c).strip() for c in cats]
    js_urls = re.findall(r'<script[^>]+src="([^"]*pkg/index_[^"]*\.js)"', html)
    if not cats or not js_urls:
        raise RuntimeError("页面结构变化：未找到分类或打包 JS")
    js_url = urllib.parse.urljoin(PAGE, js_urls[-1])
    js = fetch(js_url).decode("utf-8", errors="replace")

    items: list[dict] = []
    for idx, cat in enumerate(cats, 1):
        m = re.search(r'container:document\.getElementById\("aplayer%d"\).*?audio:\[(.*?)\]' % idx, js, re.S)
        if not m:
            print(f"[warn] 分类 {cat} 未找到播放列表", flush=True)
            continue
        block = m.group(1)
        found = re.findall(
            r'\{name:"((?:\\.|[^"\\])*)".*?url:"((?:\\.|[^"\\])*)"', block, re.S)
        for order, (raw_name, url) in enumerate(found, 1):
            items.append({
                "category": cat,
                "order": order,
                "name": unescape_js_str(raw_name),
                "url": url,
                "file": f"{cat}/{safe_name(unescape_js_str(raw_name))}.mp3",
            })
    zip_urls = re.findall(r'https?://[^\s"\'<>]+download\.zip', js)
    return items, list(dict.fromkeys(zip_urls))


def is_mp3(data_head: bytes) -> bool:
    return data_head.startswith(b"ID3") or (len(data_head) >= 2 and data_head[0] == 0xFF
                                            and (data_head[1] & 0xE0) == 0xE0)


def download_file(url: str, dst: Path, overwrite: bool = False, retries: int = 3) -> tuple[bool, str]:
    if dst.is_file() and dst.stat().st_size > 1024 and not overwrite:
        return True, "skip"
    dst.parent.mkdir(parents=True, exist_ok=True)
    tmp = dst.with_name(dst.name + ".part")
    last = "unknown"
    for attempt in range(1, retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": PAGE})
            with urllib.request.urlopen(req, timeout=90) as r, open(tmp, "wb") as f:
                shutil.copyfileobj(r, f, 1024 * 256)
                expected = r.headers.get("Content-Length")
            size = tmp.stat().st_size
            if size < 1024:
                raise IOError(f"文件过小 {size}B")
            if expected and size != int(expected):
                raise IOError(f"长度不符 {size} != {expected}")
            if dst.name.lower().endswith(".mp3"):
                with open(tmp, "rb") as f:
                    if not is_mp3(f.read(16)):
                        raise IOError("非 MP3 内容")
            os.replace(tmp, dst)
            return True, f"ok ({size // 1024}KB)"
        except (urllib.error.URLError, OSError, IOError) as e:
            last = f"{type(e).__name__}: {str(e)[:100]}"
            if tmp.exists():
                tmp.unlink()
            if attempt < retries:
                time.sleep(0.8 * attempt)
    return False, last


def zip_entries(path: Path) -> list[str]:
    """官方 zip 内文件名是 GBK 编码，正确解码列出。"""
    names = []
    with zipfile.ZipFile(path) as z:
        for info in z.infolist():
            if info.is_dir():
                continue
            raw = info.filename
            try:
                if not (info.flag_bits & 0x800):
                    raw = raw.encode("cp437").decode("gbk")
            except (UnicodeEncodeError, UnicodeDecodeError):
                pass
            names.append(Path(raw).name)
    return names


def main() -> int:
    ap = argparse.ArgumentParser(description="下载梦幻西游游戏原声音乐站全部场景音乐")
    ap.add_argument("--out", type=Path, default=DEFAULT_OUT, help="输出目录（默认 ./xyq_gamemusic）")
    ap.add_argument("--workers", type=int, default=6, help="并发下载数")
    ap.add_argument("--overwrite", action="store_true", help="覆盖已存在的文件")
    args = ap.parse_args()

    items, zip_urls = parse_site()
    print(f"[music] 解析到 {len(items)} 首音乐，{len(zip_urls)} 个官方打包", flush=True)
    if not items:
        sys.exit("[error] 未解析到任何音频")

    args.out.mkdir(parents=True, exist_ok=True)
    tasks = [(it["url"], args.out / it["file"]) for it in items]
    for zurl in zip_urls:
        tasks.append((zurl, args.out / "官方打包" / Path(urllib.parse.urlparse(zurl).path).name))

    t0 = time.time()
    status: dict[Path, tuple[bool, str]] = {}
    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = {pool.submit(download_file, url, dst, args.overwrite): dst for url, dst in tasks}
        for i, fut in enumerate(as_completed(futs), 1):
            dst = futs[fut]
            status[dst] = fut.result()
            if i % 20 == 0 or i == len(tasks):
                ok = sum(1 for s in status.values() if s[0])
                print(f"[music] {i}/{len(tasks)} 成功 {ok} 失败 {i - ok} 用时 {time.time() - t0:.1f}s", flush=True)

    fails = [(str(dst.relative_to(args.out)), msg) for dst, (ok, msg) in status.items() if not ok]
    for it in items:
        dst = args.out / it["file"]
        it["size"] = dst.stat().st_size if dst.is_file() else 0

    zip_info = []
    for zurl in zip_urls:
        zp = args.out / "官方打包" / Path(urllib.parse.urlparse(zurl).path).name
        zip_info.append({"url": zurl, "file": str(zp.relative_to(args.out)),
                         "size": zp.stat().st_size if zp.is_file() else 0,
                         "entries": zip_entries(zp) if zp.is_file() else []})

    manifest = {
        "source": PAGE,
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "stats": {
            "categories": len({it["category"] for it in items}),
            "tracks": len(items),
            "downloaded": sum(1 for it in items if it["size"] > 0),
            "failed": len([f for f in fails if not f[0].startswith("官方打包/")]),
            "bytes": sum(it["size"] for it in items),
        },
        "official_zips": zip_info,
        "items": items,
    }
    (args.out / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    with open(args.out / "index.csv", "w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["category", "order", "name", "file", "size", "url"])
        w.writeheader()
        w.writerows(items)

    cats: dict[str, int] = {}
    for it in items:
        cats[it["category"]] = cats.get(it["category"], 0) + 1
    print("[music] 分类：" + "，".join(f"{k} {v} 首" for k, v in cats.items()), flush=True)
    print(f"[music] 总计 {manifest['stats']['downloaded']}/{len(items)} 首，"
          f"{manifest['stats']['bytes'] / 1024 / 1024:.1f} MB，用时 {time.time() - t0:.1f}s", flush=True)
    if fails:
        print(f"[warn] {len(fails)} 项失败：", flush=True)
        for path, msg in fails:
            print(f"  {path}: {msg}", flush=True)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
