#!/usr/bin/env python3
"""从西游角色雪碧图裁帧并合成动画 WebP(替代 CSS background-position 逐帧动画)。

帧数据来自 src/renderer/bottom-scene.css 中的 keyframes(0%~91.67% 共 12 帧),
每帧 100ms、无限循环,与原 CSS 动画播放节奏一致。

sprite-source/ 中的图片为 3x 高清版(upscayl 放大),帧坐标按 1024x1024 原版
记录,脚本自动按 sheet.width / 1024 缩放坐标,输出高清 WebP,由 CSS 以逻辑尺寸
显示,兼顾清晰度与体积。

同时把 mountain.png / bottom.png 转成高清 WebP(无损观感、体积约为 PNG 的 1/10)。
用法: python3 generate_character_webp.py
"""
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent / "src/renderer/assets/anim"
SPRITE_DIR = Path(__file__).resolve().parent / "sprite-source"
BASE_SHEET_SIZE = 1024

# (雪碧图文件, 输出文件, [(x, y, w, h), ...] 播放顺序，基于 1024x1024 原版坐标)
CHARACTERS = {
    "role1": (
        "west_01.png",
        "role1.webp",
        [(246, 635, 245, 244), (492, 215, 233, 209), (241, 419, 236, 215),
         (0, 434, 238, 219), (0, 217, 245, 214), (735, 0, 246, 212),
         (246, 215, 246, 206), (734, 210, 245, 216), (493, 0, 243, 215),
         (0, 0, 246, 218), (246, 0, 246, 218), (0, 654, 245, 211)],
    ),
    "role2": (
        "west_02.png",
        "role2.webp",
        [(258, 638, 218, 208), (513, 427, 219, 208), (528, 215, 233, 212),
         (799, 0, 221, 215), (304, 0, 253, 215), (0, 203, 286, 211),
         (0, 0, 305, 203), (0, 413, 285, 210), (0, 623, 258, 215),
         (286, 213, 241, 214), (555, 0, 245, 216), (286, 427, 228, 212)],
    ),
    "role3": (
        "west_03.png",
        "role3.webp",
        [(736, 576, 242, 287), (501, 291, 249, 288), (507, 0, 247, 291),
         (0, 291, 252, 289), (252, 291, 248, 288), (248, 578, 245, 288),
         (749, 289, 242, 285), (252, 0, 254, 289), (0, 579, 248, 290),
         (0, 0, 252, 290), (753, 0, 248, 290), (492, 578, 244, 288)],
    ),
    "role4": (
        "west_04.png",
        "role4.webp",
        [(297, 409, 300, 201), (584, 609, 294, 201), (292, 609, 292, 203),
         (596, 400, 288, 210), (0, 206, 301, 208), (0, 0, 303, 204),
         (603, 0, 305, 201), (597, 200, 301, 202), (301, 205, 298, 204),
         (0, 621, 291, 211), (0, 413, 298, 209), (302, 0, 301, 206)],
    ),
}

# 背景层：高清 PNG -> WebP（质量 92，保留透明通道）
BACKGROUNDS = ("mountain", "bottom")


def convert_backgrounds() -> None:
    for name in BACKGROUNDS:
        src = SPRITE_DIR / f"{name}.png"
        if not src.is_file():
            continue
        out = ROOT / f"{name}.webp"
        with Image.open(src) as im:
            im.convert("RGBA").save(out, "WEBP", quality=92, method=6)
        print(f"{name}: {src.stat().st_size // 1024} KB PNG -> "
              f"{out.name} {out.stat().st_size // 1024} KB")


def main() -> None:
    convert_backgrounds()
    for name, (sheet_name, out_name, frames) in CHARACTERS.items():
        with Image.open(SPRITE_DIR / sheet_name) as sheet_img:
            sheet = sheet_img.convert("RGBA")
        scale = sheet.width / BASE_SHEET_SIZE
        canvas_w = round(max(f[2] for f in frames) * scale)
        canvas_h = round(max(f[3] for f in frames) * scale)
        # 各帧在 CSS 里均以 div 左上角对齐,统一贴到 (0,0) 即可还原原效果
        images = []
        for x, y, w, h in frames:
            canvas = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
            rect = (round(x * scale), round(y * scale),
                    round((x + w) * scale), round((y + h) * scale))
            canvas.paste(sheet.crop(rect), (0, 0))
            images.append(canvas)
        out = ROOT / out_name
        images[0].save(
            out,
            save_all=True,
            append_images=images[1:],
            duration=100,  # 12 帧 x 100ms = 1.2s,与原动画一致
            loop=0,
            quality=80,
            method=6,
        )
        print(f"{name}: {len(frames)} 帧 {canvas_w}x{canvas_h} (x{scale:.0f}) -> "
              f"{out.name} ({out.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
