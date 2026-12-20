# 梦幻西游答题器 · Electron 桌面版

参考原工程 `/Documents/GitHub/koki` 重写：**Electron 桌面应用 + Python FastAPI 后端**，只保留 **房都尉 / 乡试 / 会试 / 殿试** 四种答题活动，去掉了 Java、MySQL、Lucene/ES 和外部 OCR 进程。

- **跨平台**：macOS / Windows 通用。OCR 按平台自动选择——macOS 用 `ocrmac`（Vision 框架），Windows 用 `rapidocr`，设置页可手动切换。
- **界面**：无边框深色主题，左侧菜单 房都尉/乡试/会试/殿试/设置/外观，主界面支持同时监视多个游戏窗口（自动填满式卡片排布）。
- **功能**：逐窗口捕获 → 特征判定 → 题干 OCR → 题库检索 → 选项匹配 → 红框高亮答案，可开自动点击（默认关闭，卡片头部鼠标图标开启）。

## 目录结构

```
koki-ai/                  # 根目录即 Electron 工程
├── src/main/             # 主进程：窗口、IPC、Python 后端托管
├── src/renderer/         # 渲染层：界面、监视卡片、底部动画
├── scripts/              # electron-dev / electron-builder-mirror / WebP 生成 / 题库构建
├── resources/backend/    # 打包态的便携 Python + venv（dev 态不使用）
├── server/               # Python 后端（全工程唯一一份，dev 直接复用、打包装入 app）
│   ├── app.py            # FastAPI 接口
│   ├── answer.py         # 题干识别 → 检索 → 选项匹配 → 自动点击
│   ├── ocr.py            # ocrmac/rapidocr 双后端、缓存、文本纠错
│   ├── search.py         # FTS5 + bigram 检索
│   ├── mouse.py          # pyautogui 自动化（点击坐标表 + 5 秒同题防抖）
│   ├── config.py         # 全部配置项（KOKI_* 环境变量）
│   └── data/             # 题库 bank.sqlite（4502 道）等
└── DEVELOPMENT.md        # 工程结构与打包细节
```

## 快速开始

```bash
npm install        # 首次
npm run dev        # 开发运行（自动拉起 Python 后端，端口 8088）
npm run dist:mac   # macOS 安装包（dmg/zip）
npm run dist:win   # Windows 安装包（nsis，建议在 Windows 上打包）
```

首次使用：
- **屏幕录制权限**（macOS：系统设置 → 隐私与安全性 → 屏幕录制），窗口捕获需要；
- **辅助功能权限**（自动点击需要，macOS）；
- 游戏窗口请使用标准档位尺寸（1036×830 / 812×662 / 652×542），应用会自动识别缩放比例（含 macOS 缩放显示模式的非整数倍）。

## 单独运行后端（可选）

```bash
chmod +x start.sh && ./start.sh          # 默认监听 0.0.0.0:8088
KOKI_HOST=127.0.0.1 ./start.sh           # 仅本机
KOKI_OCR_BACKEND=rapidocr ./start.sh     # 切 OCR 后端
```

### 常用环境变量

| 变量 | 说明 | 默认值 |
| --- | --- | --- |
| `KOKI_HOST` | 监听地址，`0.0.0.0` 为局域网可访问 | `0.0.0.0` |
| `KOKI_PORT` | 后端端口 | `8088` |
| `KOKI_AUTO_CLICK` | 是否启用自动点击 | `1` |
| `KOKI_AUTO_CLICK_TYPES` | 允许自动点击的活动 id | `15,16,17,25` |
| `KOKI_OCR_BACKEND` | OCR 后端：`ocrmac` / `rapidocr` | `ocrmac` |
| `KOKI_OCR_LANGS` | ocrmac 识别语言（逗号分隔） | `zh-Hans,en-US` |
| `KOKI_OCR_CACHE_TTL` | OCR 结果缓存秒数 | `3600` |
| `KOKI_ACCESS_LOG` | 打开 uvicorn 访问日志（排查用） | `0` |

> ocrmac 固定用 `accurate` 级别（`fast` 不支持中文）。macOS 首次运行会花十几秒加载 Vision 中文模型。

## 接口

与原工程保持兼容：

- `POST /koki/answer/find` — 上传题干截图，`{total, result:[{id,question,answer,score}], data:{text}}`
- `POST /koki/answer/parse` — 上传 4 个选项截图 + 答案文本 + `offsetX/offsetY/autoClick`，返回正确选项下标
- `POST /koki/feature` — 判断当前是否为答题界面
- `GET /koki/test` — 健康检查

## 检索说明

题库从 `server/data/all_questions.json` 加载（4502 道），启动时写入 SQLite FTS5 虚表用 BM25 召回；字符 bigram 倒排索引对抗 OCR 错别字；`SequenceMatcher` 精排归一化到 0~10 分（前端 `>=5` 视为可信）。

- 修改题库后重建索引：`python scripts/build_bank.py`
- 重新汇总题库：`python scripts/merge_bank.py && python scripts/build_bank.py`
- 答案候选映射（题库答案≠游戏选项时）：`python scripts/fill_answers.py --workers 5`，生成 `server/data/answer_aliases.json` 后热重载生效。
