"""鼠标自动化：跨平台（macOS / Windows / Linux）替代原 java.awt.Robot。

保留原工程的坐标映射和 5 秒同题防抖；可用 KOKI_AUTO_CLICK=0 关闭。
"""
from __future__ import annotations

import logging
import threading
import time

from . import config

log = logging.getLogger("koki.mouse")


class MouseController:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._last_click: dict[str, float] = {}

    @staticmethod
    def _pyautogui():
        try:
            import pyautogui
        except ImportError:
            log.warning("未安装 pyautogui，鼠标自动化已禁用（pip install pyautogui）")
            return None
        pyautogui.FAILSAFE = False
        return pyautogui

    def move(self, x: int, y: int) -> None:
        gui = self._pyautogui()
        if gui:
            gui.moveTo(x + config.WINDOW_OFFSET_X, y + config.WINDOW_OFFSET_Y, duration=0.05)

    def click(self, x: int | None = None, y: int | None = None, button: str = "left") -> None:
        gui = self._pyautogui()
        if not gui:
            return
        if x is not None and y is not None:
            gui.moveTo(x + config.WINDOW_OFFSET_X, y + config.WINDOW_OFFSET_Y, duration=0.05)
        gui.click(button=button)

    def click_answer(
        self,
        index: int,
        type_id: int,
        question: str = "",
        offset: tuple[int, int] | None = None,
    ) -> bool:
        """点击第 index 个选项（0~3）。offset 为该窗口相对标准坐标的额外偏移；返回是否真的点击。"""
        if not config.AUTO_CLICK_ENABLED:
            log.warning("自动点击未执行：全局开关关闭（KOKI_AUTO_CLICK=0）")
            return False
        if type_id not in config.AUTO_CLICK_TYPES:
            log.warning("自动点击未执行：类型 %s 不在白名单 %s", type_id, sorted(config.AUTO_CLICK_TYPES))
            return False

        coords = config.CLICK_COORDS.get(type_id, config.DEFAULT_CLICK_COORDS)
        if index < 0 or index >= len(coords):
            log.warning("自动点击未执行：选项下标 %s 超出坐标表范围（%s 个）", index, len(coords))
            return False

        # 同题 5 秒内不重复点击（对应原 RealTimeAnswer 的 cacheMap 逻辑）
        key = f"{type_id}:{question}"
        now = time.time()
        with self._lock:
            last = self._last_click.get(key)
            if last is not None and now - last < 5.0:
                log.info("自动点击未执行：同题 5 秒内已点过，防抖跳过")
                return False
            self._last_click[key] = now
            if len(self._last_click) > 256:
                self._last_click.clear()

        x, y = coords[index]
        if offset:
            x += offset[0]
            y += offset[1]
        threading.Thread(
            target=self._async_click, args=(x, y), daemon=True
        ).start()
        log.info("自动点击选项 %s @ (%s, %s)", index, x, y)
        return True

    def _async_click(self, x: int, y: int) -> None:
        try:
            time.sleep(config.CLICK_DELAY)
            self.click(x, y)
        except Exception as exc:  # pragma: no cover
            log.warning("鼠标点击失败: %s", exc)


controller = MouseController()
