#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
梦幻西游电脑版召唤兽动画帧爬虫（官方宠物站）。

数据来源（均为页面 https://xyq.163.com/chongwu/zhsxq.html 直接调用的公开接口 / 静态资源）：
  1. https://comp-sync.webapp.163.com/xyqpets/gsync_keys
     https://comp-sync.webapp.163.com/xyqpets/gsync_paged_list
     -> 全部召唤兽的名称、类型(iType)、携带等级、稀有标记等
  2. https://xyq.res.netease.com/zt/2020/chargif4/zhaohuanshou_ex.json
     -> 召唤兽阶段(星级)、多形态、未进阶/进阶造型 ID 映射
  3. https://xyq.res.netease.com/zt/2020/chargif4/zhaohuanshou.json
     -> 全量主表（570 条，含变异召唤兽、孩子、进阶造型的中文名；页面脚本未直接引用）
  4. https://xyq.res.netease.com/zt/2020/chargif4/frame.json
     -> 每个造型 ID 每个动作的序列帧总数

帧 URL 规则（与页面 ny_bc8b101.js 中 xlzFun 一致）：
  https://xyq.res.netease.com/zt/2020/chargif4/{model_id}/{prefix}{frame:03d}.png
  其中 action ∈ {stand, walk, magic, attack, die}，prefix 有三种形态变体：
    - normal    : "{action}0"          例 stand000.png      （普通造型 / 神兽 0~1 星）
    - bianyi00  : "bianyi_{action}_00" 例 bianyi_stand_000  （变异 / 神兽 2 星）
    - bianyi10  : "bianyi_{action}_10" 例 bianyi_stand_10009（神兽 3 星）
  少数老造型在旧路径 /pc/zt/20220415152035/data/chargif/{model_id}/ 下，脚本会自动回退。

目录结构（全中文命名，不含召唤兽/造型数字 ID）：
  <out>/
    普通召唤兽/<携带等级>级/<召唤兽名字>/[<星级_形态_未进阶|进阶>/]<变体>/<动作>/000.png ...
    稀有召唤兽/<携带等级>级/<召唤兽名字>/...
    神兽/<召唤兽名字>/<星级>_[<形态一|二|三>_]<未进阶|进阶>/<变体>/<动作>/...
    泡泡灵仙/<召唤兽名字>/...
    孩子/<孩子名字>/<形态一|二|三>/<变体>/<动作>/...
    其他召唤兽/[<携带等级>级/]<召唤兽名字>/[<形态一|二|...>/]<变体>/<动作>/...
    变体：普通 / 变异 / 三星变异
    动作：站立 / 行走 / 施法 / 攻击 / 倒地
    _meta/            # 接口数据缓存
    manifest.json     # 完整索引（含所有归属与帧 URL）
    index.csv         # 扁平索引，方便筛选
    failed.txt        # 下载失败的 URL（若有）

共享同一 (造型ID, 变体) 的多个分类目录不会重复下载：首次出现的目录保存真实文件，
其余目录自动创建相对符号链接（失败时退化为硬链接 / 复制）。

用法示例：
  python3 crawl_xyq_pet_frames.py --out ./xyq_pets_frames --workers 12
  python3 crawl_xyq_pet_frames.py --reorganize --out ./xyq_pets_frames   # 原地重命名已有目录
  python3 crawl_xyq_pet_frames.py --only 超级泡泡 --workers 8
  python3 crawl_xyq_pet_frames.py --dry-run --limit-models 3
  python3 crawl_xyq_pet_frames.py --variants page --actions stand,walk,magic,attack

免责声明：仅供个人学习研究使用，请遵守网易相关服务条款，控制并发，勿对 CDN 造成压力。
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
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, as_completed
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable

# --------------------------------------------------------------------------- #
# 常量与 URL
# --------------------------------------------------------------------------- #
SUMMARY_KEYS_URL = "https://comp-sync.webapp.163.com/xyqpets/gsync_keys?tag=xyq_summon_info&callback=cb"
SUMMARY_LIST_TPL = (
    "https://comp-sync.webapp.163.com/xyqpets/gsync_paged_list"
    "?tag=xyq_summon_info&version={version}&page=1&per_page=10&callback=cb"
)
RES_BASE = "https://xyq.res.netease.com/zt/2020/chargif4"
RES_BASE_LEGACY = "https://xyq.res.netease.com/pc/zt/20220415152035/data/chargif"
FRAME_URL = f"{RES_BASE}/frame.json"
PET_EX_URL = f"{RES_BASE}/zhaohuanshou_ex.json"
MASTER_URL = f"{RES_BASE}/zhaohuanshou.json"
JINJIE_URL = f"{RES_BASE}/jinjie.json"

DEFAULT_ACTIONS = ("stand", "walk", "magic", "attack")
ALL_ACTIONS = ("stand", "walk", "magic", "attack", "die")
VARIANTS = {
    "normal": ("普通", "{action}0"),
    "bianyi00": ("变异", "bianyi_{action}_00"),
    "bianyi10": ("三星变异", "bianyi_{action}_10"),
}
DEFAULT_VARIANTS = ("normal", "bianyi00", "bianyi10")
STAR_NAMES = ("初始", "一星", "二星", "三星")
ACTION_CN = {
    "stand": "站立",
    "walk": "行走",
    "magic": "施法",
    "attack": "攻击",
    "die": "倒地",
}
CN_DIGITS = str.maketrans("0123456789", "〇一二三四五六七八九")


def cn_number(num: int | str) -> str:
    """把形态序号转成中文（1->一、10->十、11->十一；超过 99 保留阿拉伯数字）。"""
    n = int(num)
    if n <= 0 or n > 99:
        return str(n)
    digits = "〇一二三四五六七八九"
    if n < 10:
        return digits[n]
    if n < 20:
        return "十" + (digits[n % 10] if n % 10 else "")
    return digits[n // 10] + "十" + (digits[n % 10] if n % 10 else "")


def cn_form_label(label: str) -> str:
    """形态1 -> 形态一，形态2 -> 形态二。"""
    return re.sub(r"(\d+)$", lambda m: cn_number(m.group(1)), label)


def make_rel_dir(category: str, subcat: str, pet_name: str, stage: str,
                 form: str, evolve: str, disambig: str = "") -> str:
    """生成纯中文、无数字 ID 的归属目录。"""
    parts = [category]
    if subcat:
        parts.append(subcat)
    parts.append(safe_name(pet_name))
    layer = []
    if disambig:
        layer.append(cn_form_label(disambig))
    if stage:
        layer.append(stage)
    if form:
        layer.append(cn_form_label(form))
    if evolve and evolve != "造型":
        layer.append(evolve)
    if layer:
        parts.append("_".join(layer))
    return "/".join(safe_name(p) for p in parts)

USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)


# --------------------------------------------------------------------------- #
# 网络与工具
# --------------------------------------------------------------------------- #
class HttpError(Exception):
    def __init__(self, url: str, code: int | None, reason: str = ""):
        super().__init__(f"HTTP {code} {reason}: {url}")
        self.url = url
        self.code = code


def http_request(url: str, timeout: float = 20.0, method: str = "GET",
                 retries: int = 3, delay: float = 0.0) -> bytes:
    """带重试的请求；404 直接抛出，不做无意义重试。"""
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        if delay > 0 and attempt > 0:
            time.sleep(delay * attempt)
        req = urllib.request.Request(url, method=method, headers={
            "User-Agent": USER_AGENT,
            "Referer": "https://xyq.163.com/chongwu/zhsxq.html",
            "Accept": "*/*",
        })
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                raise HttpError(url, 404, "Not Found") from e
            last_err = HttpError(url, e.code, str(e.reason))
        except Exception as e:  # noqa: BLE001
            last_err = e
        if attempt < retries:
            time.sleep(min(2.0 ** attempt, 4.0))
    raise last_err if last_err else RuntimeError(f"请求失败: {url}")


def parse_jsonp(text: str) -> dict:
    text = text.strip()
    match = re.match(r"^[A-Za-z_$][\w$]*\((.*)\);?\s*$", text, re.S)
    return json.loads(match.group(1) if match else text)


def safe_name(name: str) -> str:
    """清理 Windows/macOS 非法文件名字符。"""
    name = re.sub(r'[\\/:*?"<>|\r\n\t]+', "_", str(name)).strip()
    name = re.sub(r"\s+", " ", name).strip(" .")
    return name or "unnamed"


def as_model_ids(value) -> list[int]:
    """造型字段可能是 int、数字字符串或数组（双形态）。"""
    if value is None or value == "":
        return []
    if isinstance(value, (list, tuple)):
        out: list[int] = []
        for v in value:
            out.extend(as_model_ids(v))
        return out
    try:
        mid = int(value)
        return [mid] if mid > 0 else []
    except (TypeError, ValueError):
        return []


def fetch_json_cached(cache_dir: Path, name: str, url: str,
                      refresh: bool = False, timeout: float = 30.0):
    path = cache_dir / name
    if path.exists() and not refresh:
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            pass
    print(f"[meta] 下载 {name} ...", flush=True)
    raw = http_request(url, timeout=timeout)
    data = parse_jsonp(raw.decode("utf-8")) if "callback=cb" in url else json.loads(raw.decode("utf-8"))
    cache_dir.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return data


def load_metadata(cache_dir: Path, refresh: bool = False, timeout: float = 30.0):
    """拉取并缓存官方元数据（含全量召唤兽主表）。"""
    keys = fetch_json_cached(cache_dir, "gsync_keys.json", SUMMARY_KEYS_URL, refresh, timeout)
    version = keys["version"][0]
    listing = fetch_json_cached(
        cache_dir, "gsync_paged_list.json", SUMMARY_LIST_TPL.format(version=version), refresh, timeout
    )
    summon = listing["data"][0]["json_data"]["summon"]
    # 页面会过滤 guide == '0' 的隐藏项
    summon = {k: v for k, v in summon.items() if str(v.get("guide", "1")) != "0"}
    pet_ex = fetch_json_cached(cache_dir, "zhaohuanshou_ex.json", PET_EX_URL, refresh, timeout)
    frames = fetch_json_cached(cache_dir, "frame.json", FRAME_URL, refresh, timeout)
    try:
        master = fetch_json_cached(cache_dir, "zhaohuanshou.json", MASTER_URL, refresh, timeout)
    except Exception as e:  # noqa: BLE001
        print(f"[warn] 召唤兽主表 zhaohuanshou.json 获取失败: {e}", flush=True)
        master = {}
    try:
        fetch_json_cached(cache_dir, "jinjie.json", JINJIE_URL, refresh, timeout)
    except Exception as e:  # noqa: BLE001
        print(f"[warn] 进阶映射 jinjie.json 获取失败（不影响主流程）: {e}", flush=True)
    return summon, pet_ex, frames, master


# --------------------------------------------------------------------------- #
# 归类模型
# --------------------------------------------------------------------------- #
@dataclass
class Entry:
    """一条「召唤兽 -> 具体造型」的归属记录。"""
    category: str                 # 普通召唤兽 / 稀有召唤兽 / 神兽 / 泡泡灵仙 / 其他未命名造型
    subcat: str                   # 携带等级，如 "0级"；神兽等为空
    pet_name: str
    sum_id: str
    stage: str                    # 神兽星级：初始/一星/二星/三星；其余为空
    form: str                     # 形态1/形态2...；无多形态为空
    evolve: str                   # 未进阶 / 进阶
    model_id: int
    rel_dir: str                  # 相对输出根目录的目录（不含 variant/action）
    variants: tuple[str, ...] = field(default_factory=lambda: DEFAULT_VARIANTS)
    disambig: str = ""            # 同名召唤兽消歧：形态一/形态二...

    @property
    def label(self) -> str:
        parts = []
        if self.disambig:
            parts.append(cn_form_label(self.disambig))
        if self.stage:
            parts.append(self.stage)
        if self.form:
            parts.append(cn_form_label(self.form))
        if self.evolve and self.evolve != "造型":
            parts.append(self.evolve)
        return "_".join(parts)


def classify(summon: dict, pet_ex: dict, frames: dict,
             variant_mode: str = "all", master: dict | None = None) -> list[Entry]:
    """根据官方元数据构建全部「召唤兽 / 形态 / 造型」归属条目。"""
    ex_by_name: dict[str, dict] = {}
    for cat in ("神兽", "普通宠物"):
        for item in pet_ex.get(cat, []):
            ex_by_name[str(item.get("名字", "")).strip()] = item

    entries: list[Entry] = []

    def choose_variants(is_ss: bool, stage: str, is_pp: bool) -> tuple[str, ...]:
        if variant_mode == "all":
            return DEFAULT_VARIANTS
        # 严格按页面展示逻辑
        if is_pp:
            return ("normal",)
        if is_ss:
            if stage == "二星":
                return ("bianyi00",)
            if stage == "三星":
                return ("bianyi10",)
            return ("normal",)
        return ("normal", "bianyi00")

    def add(category: str, subcat: str, pet_name: str, sum_id: str,
            stage: str, form: str, evolve: str, model_id: int, variants):
        if f"{model_id}-stand" not in frames and not any(
            f"{model_id}-{a}" in frames for a in ALL_ACTIONS
        ):
            return  # 没有帧数定义的造型直接跳过
        entries.append(Entry(
            category=category, subcat=subcat, pet_name=pet_name, sum_id=sum_id,
            stage=stage, form=form, evolve=evolve, model_id=model_id,
            rel_dir=make_rel_dir(category, subcat, pet_name, stage, form, evolve),
            variants=variants,
        ))

    for sum_id, info in summon.items():
        name = str(info.get("name", f"宠物{sum_id}")).strip()
        itype = str(info.get("iType", ""))
        uncommon = str(info.get("uncommon", "")) == "1"
        try:
            lv = int(re.sub(r"[^0-9]", "", str(info.get("carry_lv", "0"))) or 0)
        except ValueError:
            lv = 0

        is_ss = itype == "5"
        is_pp = itype == "6"
        if is_ss:
            category, subcat = "神兽", ""
        elif is_pp:
            category, subcat = "泡泡灵仙", ""
        elif uncommon:
            category, subcat = "稀有召唤兽", f"{lv}级"
        else:
            category, subcat = "普通召唤兽", f"{lv}级"

        ex = ex_by_name.get(name, {})

        # ---------- 神兽：阶段(星级) -> 形态 -> 未进阶/进阶 ----------
        if is_ss and ex.get("阶段"):
            stage_model_ids: set[int] = set()
            for star_idx, star_name in enumerate(STAR_NAMES):
                star_obj = ex["阶段"].get(star_name)
                if not star_obj:
                    continue
                variants = choose_variants(True, star_name, False)
                forms = star_obj.get("形态")
                if isinstance(forms, list) and forms:
                    for form_idx, form_obj in enumerate(forms, 1):
                        form_label = f"形态{form_idx}"
                        for evolve, key in (("未进阶", "未进阶造型"), ("进阶", "进阶造型")):
                            for mid in as_model_ids(form_obj.get(key)):
                                add(category, subcat, name, sum_id, star_name, form_label,
                                    evolve, mid, variants)
                                stage_model_ids.add(mid)
                else:
                    for evolve, key in (("未进阶", "未进阶造型"), ("进阶", "进阶造型")):
                        mids = as_model_ids(star_obj.get(key))
                        for idx, mid in enumerate(mids, 1):
                            form_label = f"形态{idx}" if len(mids) > 1 else ""
                            add(category, subcat, name, sum_id, star_name, form_label,
                                evolve, mid, variants)
                            stage_model_ids.add(mid)
            # 补上顶层造型中尚未出现在任何阶段里的新 ID
            for evolve, key in (("未进阶", "未进阶造型"), ("进阶", "进阶造型")):
                mids = as_model_ids(ex.get(key))
                for idx, mid in enumerate(mids, 1):
                    if mid not in stage_model_ids:
                        form_label = f"形态{idx}" if len(mids) > 1 else ""
                        add(category, subcat, name, sum_id, "初始", form_label,
                            evolve, mid, choose_variants(True, "初始", False))
                        stage_model_ids.add(mid)
            continue

        # ---------- 普通宠物 / 泡泡灵仙 ----------
        variants = choose_variants(False, "", is_pp)
        base_ids = as_model_ids(ex.get("未进阶造型")) or [int(sum_id)]
        adv_ids = as_model_ids(ex.get("进阶造型"))
        # 双形态造型数组（如超级风泽）：按形态1/形态2 展开
        if len(base_ids) > 1 or len(adv_ids) > 1:
            max_forms = max(len(base_ids), len(adv_ids), 1)
            for form_idx in range(max_forms):
                form_label = f"形态{form_idx + 1}"
                if form_idx < len(base_ids):
                    add(category, subcat, name, sum_id, "", form_label, "未进阶",
                        base_ids[form_idx], variants)
                if form_idx < len(adv_ids):
                    add(category, subcat, name, sum_id, "", form_label, "进阶",
                        adv_ids[form_idx], variants)
        else:
            evolve_single = "未进阶" if adv_ids else "造型"
            for mid in base_ids:
                add(category, subcat, name, sum_id, "", "", evolve_single, mid, variants)
            for mid in adv_ids:
                add(category, subcat, name, sum_id, "", "", "进阶", mid, variants)

    # ---------- 同名召唤兽消歧（不同 sum_id 同名时加「形态一/二」层） ----------
    by_name: dict[tuple[str, str, str], dict[str, list[Entry]]] = defaultdict(
        lambda: defaultdict(list)
    )
    for e in entries:
        by_name[(e.category, e.subcat, e.pet_name)][e.sum_id].append(e)
    for _, id_map in by_name.items():
        if len(id_map) < 2:
            continue
        for idx, (_, es) in enumerate(sorted(id_map.items()), 1):
            dis = f"形态{idx}"
            for e in es:
                e.disambig = dis
                e.rel_dir = make_rel_dir(e.category, e.subcat, e.pet_name,
                                         e.stage, e.form, e.evolve, dis)

    # ---------- 补录 frame.json 中尚未被新版图鉴引用的造型 ----------
    # 官方全量主表 zhaohuanshou.json（570 条）包含孩子、变异召唤兽及进阶造型的名字；
    # 其中 JinJieShape 字段把基础造型指向其进阶造型 ID，可反查进阶造型的名字。
    master = master or {}
    master_info: dict[int, tuple[str, str, int, bool]] = {}
    for k, v in master.items():
        try:
            mid = int(k)
        except (TypeError, ValueError):
            continue
        if not isinstance(v, dict):
            continue
        nm = str(v.get("Name", "")).strip()
        ctype = str(v.get("CarryType", "")).strip()
        try:
            lv = int(v.get("CarryLv", 0) or 0)
        except (TypeError, ValueError):
            lv = 0
        master_info[mid] = (nm, ctype, lv, False)
        try:
            adv = int(v.get("JinJieShape", 0) or 0)
        except (TypeError, ValueError):
            adv = 0
        if adv and adv not in master_info:
            master_info[adv] = (nm, ctype, lv, True)

    def master_cat(ctype: str, lv: int) -> tuple[str, str]:
        if ctype == "孩子":
            return "孩子", ""
        if ctype == "泡泡灵仙":
            return "泡泡灵仙", ""
        if ctype in ("神兽", "生肖神兽"):
            return "神兽", ""
        if lv > 0:
            return "普通召唤兽", f"{lv}级"
        return "其他召唤兽", ""

    used_dirs = {e.rel_dir for e in entries}
    known_ids = {e.model_id for e in entries}
    unlisted: dict[tuple[str, str, str], list[tuple[int, str]]] = defaultdict(list)
    for key in frames:
        mid_str, _, _ = key.partition("-")
        try:
            mid = int(mid_str)
        except ValueError:
            continue
        if mid in known_ids:
            continue
        known_ids.add(mid)
        info = master_info.get(mid)
        if info and info[0]:
            nm, ctype, lv, is_adv = info
            if ctype == "泡泡灵仙":
                nm = "泡泡灵仙造型"
            cat, subcat = master_cat(ctype, lv)
            evolve = "进阶" if is_adv else ""
        else:
            cat, subcat, nm, evolve = "其他召唤兽", "", "未收录造型", ""
        unlisted[(cat, subcat, nm)].append((mid, evolve))

    for (cat, subcat, nm), items in sorted(unlisted.items()):
        seq = 0
        for mid, evolve in items:
            form = ""
            rel = make_rel_dir(cat, subcat, nm, "", "", evolve)
            if len(items) > 1 or rel in used_dirs:
                seq += 1
                while True:
                    form = f"形态{cn_number(seq)}"
                    rel = make_rel_dir(cat, subcat, nm, "", form, evolve)
                    if rel not in used_dirs:
                        break
                    seq += 1
            used_dirs.add(rel)
            entries.append(Entry(
                category=cat, subcat=subcat, pet_name=nm, sum_id="-",
                stage="", form=form, evolve=evolve, model_id=mid,
                rel_dir=rel, variants=DEFAULT_VARIANTS,
            ))

    return entries


# --------------------------------------------------------------------------- #
# 下载调度
# --------------------------------------------------------------------------- #
@dataclass
class Task:
    model_id: int
    variant: str
    variant_name: str
    prefix_tpl: str
    action: str
    frames: int
    dest_dir: Path          # 真实写入目录（canonical）
    rel_dir: str            # 归属目录（与 dest_dir 对应，或为别名）
    exists_base: str        # 用于探测的首帧 URL 所在基础地址

    @property
    def urls(self) -> list[str]:
        return [f"{self.exists_base}/{self.prefix_tpl.format(action=self.action)}{i:03d}.png"
                for i in range(self.frames)]

    @property
    def frame_dir(self) -> Path:
        """动画帧实际存放目录（中文动作名）。"""
        return self.dest_dir / ACTION_CN[self.action]


def build_tasks(entries: Iterable[Entry], frames: dict, out_dir: Path,
                actions: tuple[str, ...], variants: tuple[str, ...],
                only: list[str], limit_models: int | None) -> tuple[list[Task], list[tuple[Path, Path]]]:
    """按 (model_id, variant) 去重生成下载任务，并收集别名目录链接。"""
    selected = list(entries)
    if only:
        needles = [s.lower() for s in only]
        selected = [e for e in selected
                    if any(n in e.pet_name.lower() or n == str(e.sum_id).lower()
                           or n == str(e.model_id) for n in needles)]

    def model_num(e: Entry) -> int:
        return e.model_id

    selected.sort(key=lambda e: (e.category, e.subcat, e.pet_name, e.sum_id,
                                 e.stage, e.form, e.evolve, e.model_id))

    if limit_models is not None:
        uv: list[int] = []
        for e in selected:
            if e.model_id not in uv:
                uv.append(e.model_id)
            if len(uv) >= limit_models:
                break
        allowed = set(uv)
        selected = [e for e in selected if e.model_id in allowed]

    canonical: dict[tuple[int, str], Path] = {}
    aliases: list[tuple[Path, Path]] = []  # (canonical_variant_dir, alias_variant_dir)
    for e in selected:
        for vkey in variants:
            if vkey not in e.variants:
                continue
            vname, ptpl = VARIANTS[vkey]
            key = (e.model_id, vkey)
            variant_rel = f"{e.rel_dir}/{vname}"
            if key not in canonical:
                canonical[key] = out_dir / variant_rel
            else:
                cdir = canonical[key]
                adir = out_dir / variant_rel
                if cdir != adir:
                    aliases.append((cdir, adir))

    tasks: list[Task] = []
    for (model_id, vkey), dest_dir in canonical.items():
        vname, ptpl = VARIANTS[vkey]
        for action in actions:
            num = frames.get(f"{model_id}-{action}", 0)
            if num < 1:
                continue
            tasks.append(Task(
                model_id=model_id, variant=vkey, variant_name=vname,
                prefix_tpl=ptpl, action=action, frames=num,
                dest_dir=dest_dir,
                rel_dir=str(dest_dir.relative_to(out_dir)),
                exists_base=f"{RES_BASE}/{model_id}",
            ))
    return tasks, aliases


def probe_url(url: str, timeout: float) -> bool:
    """探测单个首帧 URL 是否存在。"""
    try:
        http_request(url, timeout=timeout, method="HEAD", retries=1)
        return True
    except HttpError as e:
        if e.code == 404:
            return False
        try:
            http_request(url, timeout=timeout, method="GET", retries=2)
            return True
        except Exception:  # noqa: BLE001
            return False
    except Exception:  # noqa: BLE001
        return False


def probe_group(model_id: int, variant: str, actions: tuple[str, ...],
                timeout: float) -> dict[str, str]:
    """逐动作探测 (造型, 变体) 的可用首帧，返回 {action: base_url}。

    不同变体的动作集合可能不同（例如 12034 的 stand 有三种变体，
    但 walk/magic/attack 只有普通变体），必须逐动作确认，避免无效 404。
    """
    _, ptpl = VARIANTS[variant]
    found: dict[str, str] = {}
    for action in actions:
        filename = ptpl.format(action=action) + "000.png"
        for base in (f"{RES_BASE}/{model_id}", f"{RES_BASE_LEGACY}/{model_id}"):
            if probe_url(f"{base}/{filename}", timeout):
                found[action] = base
                break
    return found


def download_frame(url: str, dest: Path, timeout: float, retries: int,
                   force: bool, delay: float) -> str:
    """下载单帧，返回 'ok' | 'skip' | 'notfound' | 'fails:<reason>'。"""
    if dest.exists() and dest.stat().st_size > 0 and not force:
        return "skip"
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_suffix(dest.suffix + ".part")
    try:
        data = http_request(url, timeout=timeout, retries=retries, delay=delay)
        if not data.startswith(b"\x89PNG"):
            return "fails:非PNG内容"
        part.write_bytes(data)
        os.replace(part, dest)
        return "ok"
    except HttpError as e:
        if e.code == 404:
            return "notfound"
        return f"fails:{e}"
    except Exception as e:  # noqa: BLE001
        return f"fails:{e}"
    finally:
        if part.exists():
            try:
                part.unlink()
            except OSError:
                pass


def link_aliases(aliases: list[tuple[Path, Path]]) -> tuple[int, int]:
    """为共享造型创建别名目录链接，避免重复下载。返回 (成功数, 失败数)。"""
    ok = fail = 0
    for src, dst in aliases:
        if dst.exists() or dst.is_symlink():
            ok += 1
            continue
        dst.parent.mkdir(parents=True, exist_ok=True)
        rel = os.path.relpath(src, dst.parent)
        try:
            os.symlink(rel, dst, target_is_directory=True)
            ok += 1
        except (OSError, NotImplementedError):
            # 无 symlink 权限时尝试硬链接文件
            try:
                dst.mkdir(parents=True, exist_ok=True)
                for f in src.iterdir():
                    if f.is_file():
                        os.link(f, dst / f.name)
                ok += 1
            except OSError:
                try:
                    shutil.copytree(src, dst, dirs_exist_ok=True)
                    ok += 1
                except OSError:
                    fail += 1
    return ok, fail


def write_index(out_dir: Path, tasks: list[Task], entries: list[Entry],
                base_map: dict[tuple[int, str], str], missing: list[str],
                failed: list[str], aliases_ok: int, aliases_fail: int):
    manifest = {
        "source_page": "https://xyq.163.com/chongwu/zhsxq.html",
        "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "summary": {
            "pet_entries": len(entries),
            "unique_models": len({e.model_id for e in entries}),
            "download_groups": len(base_map),
            "frame_tasks": len(tasks),
            "expected_frames": sum(t.frames for t in tasks),
            "missing_404": len(missing),
            "failed": len(failed),
            "linked_aliases": aliases_ok,
            "alias_failures": aliases_fail,
        },
        "entries": [
            {
                "category": e.category, "subcat": e.subcat,
                "pet_name": e.pet_name, "sum_id": e.sum_id,
                "stage": e.stage, "form": e.form, "evolve": e.evolve,
                "model_id": e.model_id, "rel_dir": e.rel_dir,
                "variants": list(e.variants),
            }
            for e in entries
        ],
        "groups": [
            {
                "model_id": mid, "variant": vkey, "variant_name": VARIANTS[vkey][0],
                "base_url": base, "rel_dir": next(
                    (t.rel_dir for t in tasks if t.model_id == mid and t.variant == vkey), ""
                ),
            }
            for (mid, vkey), base in sorted(base_map.items())
        ],
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    model_to_pet = {e.model_id: (e.pet_name, e.sum_id, e.stage, e.form, e.evolve)
                    for e in entries}
    with (out_dir / "index.csv").open("w", encoding="utf-8-sig", newline="") as fp:
        writer = csv.writer(fp)
        writer.writerow(["大类", "子类", "召唤兽", "sum_id", "星级", "形态", "进阶",
                         "造型ID", "变体", "动作", "帧数", "目录"])
        for t in tasks:
            parts = Path(t.rel_dir).parts
            pet_name, sum_id, stage, form, evolve = model_to_pet.get(
                t.model_id, (f"造型_{t.model_id}", "-", "", "", "")
            )
            writer.writerow([
                parts[0] if len(parts) > 0 else "",
                parts[1] if len(parts) > 2 else "",
                pet_name, sum_id, stage, form, evolve,
                t.model_id, t.variant_name, t.action, t.frames,
                f"{t.rel_dir}/{ACTION_CN[t.action]}",
            ])
    if failed or missing:
        (out_dir / "failed.txt").write_text(
            "\n".join([f"FAILED\t{u}" for u in failed] + [f"404\t{u}" for u in missing]),
            encoding="utf-8",
        )


# --------------------------------------------------------------------------- #
# 原地重排（不重新下载）
# --------------------------------------------------------------------------- #
def _count_pngs(out_dir: Path, roots: Iterable[str]) -> int:
    total = 0
    for rel in roots:
        root = out_dir / rel
        if not root.exists() or root.is_symlink():
            continue
        for dp, dn, fn in os.walk(root, followlinks=False):
            dn[:] = [d for d in dn if not os.path.islink(os.path.join(dp, d))]
            total += sum(1 for f in fn if f.endswith(".png"))
    return total


def reorganize_existing(out_dir: Path, frames: dict, entries: list[Entry],
                        actions: tuple[str, ...], variants: tuple[str, ...],
                        only: list[str], limit_models: int | None) -> int:
    """把旧的「带数字 ID / 英文动作」目录原地迁移为中文命名，不重新下载。"""
    old_path = out_dir / "manifest.json"
    backup_path = out_dir / "_meta" / "manifest_previous.json"
    if not old_path.exists() and not backup_path.exists():
        raise FileNotFoundError(f"找不到旧索引 {old_path}，无法执行 --reorganize")
    if backup_path.exists():
        old = json.loads(backup_path.read_text(encoding="utf-8"))
    else:
        old = json.loads(old_path.read_text(encoding="utf-8"))
        (out_dir / "_meta").mkdir(parents=True, exist_ok=True)
        backup_path.write_text(json.dumps(old, ensure_ascii=False, indent=2), encoding="utf-8")

    new_tasks, new_aliases = build_tasks(entries, frames, out_dir, actions,
                                         variants, only, limit_models)
    canonical_new = {(t.model_id, t.variant): t.dest_dir for t in new_tasks}
    old_roots = sorted(
        {g["rel_dir"].split("/")[0] for g in old["groups"]}
        | {e["rel_dir"].split("/")[0] for e in old["entries"]}
        | {e.rel_dir.split("/")[0] for e in entries}
    )
    t_start = time.time()
    before = _count_pngs(out_dir, old_roots)
    print(f"[reorganize] 旧目录树 {before} 帧，开始迁移 ... "
          f"(统计耗时 {time.time() - t_start:.1f}s)", flush=True)

    # 旧版把 PNG 直接平铺在变体目录里（靠文件名前缀区分动作），按前缀拆分到中文动作目录
    moves: list[tuple[Path, Path, int, str, str]] = []
    available: set[tuple[int, str, str]] = set()
    for gi, g in enumerate(old["groups"], 1):
        mid, vkey = int(g["model_id"]), g["variant"]
        old_vdir = out_dir / g["rel_dir"]
        if old_vdir.is_symlink() or not old_vdir.is_dir():
            continue
        new_vdir = canonical_new.get((mid, vkey))
        if new_vdir is None:
            continue
        prefixes = [(VARIANTS[vkey][1].format(action=a), a) for a in ALL_ACTIONS]
        for f in old_vdir.iterdir():
            if not f.is_file() or f.suffix != ".png":
                continue
            for prefix, action in prefixes:
                if f.name.startswith(prefix):
                    moves.append((f, new_vdir / ACTION_CN[action] / f.name,
                                  mid, vkey, action))
                    break
        if gi % 200 == 0:
            print(f"[reorganize] 扫描 {gi}/{len(old['groups'])} 组，待迁移 {len(moves)} 帧，"
                  f"耗时 {time.time() - t_start:.1f}s", flush=True)
    print(f"[reorganize] 扫描完成，待迁移 {len(moves)} 帧，耗时 {time.time() - t_start:.1f}s",
          flush=True)

    # 预先创建目标动作目录（并发 rename 前完成，避免 mkdir 竞争）
    parents = sorted({dst.parent for _, dst, _, _, _ in moves})
    for pi, parent in enumerate(parents, 1):
        parent.mkdir(parents=True, exist_ok=True)
        if pi % 2000 == 0:
            print(f"[reorganize] 创建目标目录 {pi}/{len(parents)}，"
                  f"耗时 {time.time() - t_start:.1f}s", flush=True)
    print(f"[reorganize] 目标目录就绪 {len(parents)} 个，开始并发移动 {len(moves)} 帧",
          flush=True)

    def _move_one(item: tuple[Path, Path, int, str, str]):
        src, dst, mid, vkey, action = item
        if src == dst:
            return mid, vkey, action
        try:
            os.replace(src, dst)
        except OSError:
            shutil.move(str(src), str(dst))
        return mid, vkey, action

    with ThreadPoolExecutor(max_workers=12) as pool:
        for mi, (mid, vkey, action) in enumerate(
            pool.map(_move_one, moves), 1
        ):
            available.add((mid, vkey, action))
            if mi % 5000 == 0:
                print(f"[reorganize] 已移动 {mi}/{len(moves)} 帧，"
                      f"耗时 {time.time() - t_start:.1f}s", flush=True)
    print(f"[reorganize] 已迁移 {len(moves)} 帧到中文动作目录，耗时 {time.time() - t_start:.1f}s",
          flush=True)

    after = _count_pngs(out_dir, old_roots)
    if after != before:
        raise RuntimeError(f"帧数校验失败：迁移前 {before}，迁移后 {after}，已保留现场，请检查")
    print(f"[reorganize] 帧数校验通过：{after} 帧", flush=True)

    # 清理旧目录树中的符号链接与空目录（不删任何 PNG）
    removed_links = removed_dirs = kept_dirs = 0
    for rel in old_roots:
        root = out_dir / rel
        if not root.exists() or root.is_symlink():
            continue
        for dp, dn, fn in os.walk(root, followlinks=False, topdown=False):
            for name in dn:
                p = Path(dp) / name
                if p.is_symlink():
                    p.unlink()
                    removed_links += 1
            # 只删空目录；若仍有文件则保留（并计数，避免刷屏）
            for name in list(dn):
                p = Path(dp) / name
                if p.is_symlink():
                    continue
                try:
                    p.rmdir()
                    removed_dirs += 1
                except OSError:
                    kept_dirs += 1
        try:
            root.rmdir()
            removed_dirs += 1
        except OSError:
            pass
    print(f"[reorganize] 清理旧链接 {removed_links} 个 / 旧空目录 {removed_dirs} 个 / "
          f"保留非空目录 {kept_dirs} 个", flush=True)

    aliases_ok, aliases_fail = link_aliases(new_aliases)
    base_map = {(int(g["model_id"]), g["variant"]): g["base_url"] for g in old["groups"]}
    final_tasks = [t for t in new_tasks if (t.model_id, t.variant, t.action) in available]
    missing, failed = [], []
    fail_log = out_dir / "failed.txt"
    if fail_log.exists():
        for line in fail_log.read_text(encoding="utf-8").splitlines():
            if line.startswith("404\t"):
                missing.append(line.split("\t", 1)[1])
            elif line.startswith("FAILED\t"):
                failed.append(line)
    write_index(out_dir, final_tasks, entries, base_map, missing, failed,
                aliases_ok, aliases_fail)
    print(f"[reorganize] 完成：{len(final_tasks)} 个动作目录 / {sum(t.frames for t in final_tasks)} 帧 / "
          f"别名 {aliases_ok}(失败 {aliases_fail})", flush=True)
    return 0


# --------------------------------------------------------------------------- #
# 主流程
# --------------------------------------------------------------------------- #
def main() -> int:
    ap = argparse.ArgumentParser(
        description="抓取梦幻西游官方宠物站全部召唤兽动画帧并按种类/形态归类",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    ap.add_argument("--out", default="./xyq_pets_frames", help="输出目录")
    ap.add_argument("--cache-dir", default=None, help="元数据缓存目录，默认为 <out>/_meta")
    ap.add_argument("--workers", type=int, default=8, help="并发下载线程数（请节制）")
    ap.add_argument("--timeout", type=float, default=20.0, help="单次请求超时(秒)")
    ap.add_argument("--retries", type=int, default=3, help="失败重试次数")
    ap.add_argument("--delay", type=float, default=0.0, help="重试基础退避(秒)")
    ap.add_argument("--actions", default=",".join(DEFAULT_ACTIONS),
                    help="动作列表，可选: " + ",".join(ALL_ACTIONS))
    ap.add_argument("--variants", default="all",
                    help="变体模式: all(抓全部三种前缀) 或 page(仅页面实际展示的变体)；"
                         "也可逗号分隔指定 normal,bianyi00,bianyi10")
    ap.add_argument("--only", nargs="*", default=[],
                    help="只抓指定召唤兽名/ID/造型ID（可多个，子串匹配）")
    ap.add_argument("--limit-models", type=int, default=None, help="限制造型数量（调试用）")
    ap.add_argument("--dry-run", action="store_true", help="只输出统计与计划，不下载图片")
    ap.add_argument("--force", action="store_true", help="覆盖已下载的文件")
    ap.add_argument("--no-aliases", action="store_true", help="不创建共享造型的别名链接")
    ap.add_argument("--refresh-meta", action="store_true", help="强制刷新元数据缓存")
    ap.add_argument("--reorganize", action="store_true",
                    help="不重新下载，把已有目录原地重排为纯中文命名")
    args = ap.parse_args()

    actions = tuple(a.strip() for a in args.actions.split(",") if a.strip())
    bad_actions = [a for a in actions if a not in ALL_ACTIONS]
    if bad_actions:
        ap.error(f"未知动作: {bad_actions}，可选 {ALL_ACTIONS}")
    if args.variants == "all":
        variants = DEFAULT_VARIANTS
        variant_mode = "all"
    elif args.variants == "page":
        variants = DEFAULT_VARIANTS
        variant_mode = "page"
    else:
        variants = tuple(v.strip() for v in args.variants.split(",") if v.strip())
        bad_v = [v for v in variants if v not in VARIANTS]
        if bad_v:
            ap.error(f"未知变体: {bad_v}，可选 {tuple(VARIANTS)}")
        variant_mode = "custom"

    out_dir = Path(args.out).expanduser().resolve()
    cache_dir = Path(args.cache_dir).expanduser().resolve() if args.cache_dir else out_dir / "_meta"
    out_dir.mkdir(parents=True, exist_ok=True)

    summon, pet_ex, frames, master = load_metadata(cache_dir, args.refresh_meta, args.timeout)
    entries = classify(summon, pet_ex, frames, variant_mode, master)
    if args.reorganize:
        return reorganize_existing(out_dir, frames, entries, actions, variants,
                                   args.only, args.limit_models)
    tasks, aliases = build_tasks(entries, frames, out_dir, actions, variants,
                                 args.only, args.limit_models)

    groups = sorted({(t.model_id, t.variant) for t in tasks})
    total_frames = sum(t.frames for t in tasks)
    print(f"[plan] 召唤兽 {len(summon)} 只 | 归属记录 {len(entries)} 条 | "
          f"唯一造型 {len({e.model_id for e in entries})} 个", flush=True)
    print(f"[plan] 下载组 {len(groups)} 个 | 动作 {actions} | 变体 {variants} | "
          f"预计帧数 {total_frames} | 共享别名目录 {len(aliases)} 个", flush=True)
    if args.dry_run:
        for e in entries[:12]:
            print(f"  {e.rel_dir}  variants={e.variants}")
        if len(entries) > 12:
            print(f"  ... 共 {len(entries)} 条")
        return 0

    # 1) 逐动作探测每个 (造型, 变体, 动作) 的实际地址（含旧路径回退）
    print(f"[probe] 逐动作探测 {len(groups) * len(actions)} 组动画前缀 ...", flush=True)
    action_bases: dict[tuple[int, str, str], str] = {}
    base_map: dict[tuple[int, str], str] = {}
    with ThreadPoolExecutor(max_workers=max(2, args.workers)) as pool:
        futs = {pool.submit(probe_group, mid, vkey, actions, args.timeout): (mid, vkey)
                for mid, vkey in groups}
        done = 0
        for fut in as_completed(futs):
            mid, vkey = futs[fut]
            found = fut.result()
            for action, base in found.items():
                action_bases[(mid, vkey, action)] = base
                base_map.setdefault((mid, vkey), base)
            done += 1
            if done % 200 == 0 or done == len(groups):
                print(f"[probe] {done}/{len(groups)}  可用动作组 {len(action_bases)}", flush=True)

    if not action_bases:
        print("[error] 未探测到任何可用帧资源，请检查网络或 CDN 地址。", file=sys.stderr)
        return 1

    # 仅保留真实存在的 (造型, 变体, 动作)
    tasks = [t for t in tasks if (t.model_id, t.variant, t.action) in action_bases]
    for t in tasks:
        t.exists_base = action_bases[(t.model_id, t.variant, t.action)]
    total_frames = sum(t.frames for t in tasks)

    # 2) 下载所有帧
    flat: list[tuple[str, Path]] = []
    for t in tasks:
        for url in t.urls:
            flat.append((url, t.frame_dir / Path(urllib.parse.urlparse(url).path).name))
    print(f"[download] 开始下载 {len(flat)} 帧，并发 {args.workers} ...", flush=True)

    t0 = time.time()
    ok = skip = notfound = 0
    failed: list[str] = []
    missing: list[str] = []
    lock = __import__("threading").Lock()

    def work(item: tuple[str, Path]) -> tuple[str, str]:
        url, dest = item
        return url, download_frame(url, dest, args.timeout, args.retries, args.force, args.delay)

    with ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = [pool.submit(work, item) for item in flat]
        done = 0
        for fut in as_completed(futs):
            url, status = fut.result()
            with lock:
                done += 1
                if status == "ok":
                    ok += 1
                elif status == "skip":
                    skip += 1
                elif status == "notfound":
                    notfound += 1
                    missing.append(url)
                else:
                    failed.append(f"{status}\t{url}")
                if done % 500 == 0 or done == len(flat):
                    elapsed = max(time.time() - t0, 0.01)
                    print(f"[download] {done}/{len(flat)} | 新下 {ok} 跳过 {skip} "
                          f"404 {notfound} 失败 {len(failed)} | "
                          f"{done / elapsed:.1f} 帧/秒", flush=True)

    # 3) 共享造型别名链接
    aliases_ok = aliases_fail = 0
    if not args.no_aliases and aliases:
        print(f"[link] 建立 {len(aliases)} 个共享造型别名目录 ...", flush=True)
        aliases_ok, aliases_fail = link_aliases(aliases)

    write_index(out_dir, tasks, entries, base_map, missing, failed, aliases_ok, aliases_fail)
    print(f"[done] 输出目录: {out_dir}", flush=True)
    print(f"[done] 新增 {ok} / 跳过 {skip} / 404 {notfound} / 失败 {len(failed)} / "
          f"别名链接 {aliases_ok}(失败 {aliases_fail}) / 耗时 {time.time() - t0:.1f}s", flush=True)
    return 0 if not failed else 2


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        print("\n[interrupted] 已中断，可直接重跑（已下载文件会自动跳过）", file=sys.stderr)
        sys.exit(130)
