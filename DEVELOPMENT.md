# 梦幻西游答题器 · Electron 桌面版

把 `koki-ai` 的 Python 答题服务 + Vue 前端改造成 Electron 桌面应用，界面风格照抄 `indekkusu`（深色科技风、无边框窗口、74px 左侧菜单）。支持 macOS / Windows，主界面可同时监视多个游戏窗口。

## 架构

```
（工程根目录）
├── src/main/          Electron 主进程：窗口、IPC、Python 后端托管、桌面窗口枚举
├── src/preload.ts     contextBridge 白名单（编译到 dist-electron/main/preload.js）
├── src/renderer/      React + Tailwind v4 界面（主题变量直接沿用 indekkusu）
├── server/            Python 后端（全工程唯一一份，打包时由 electron-builder 装入）
└── requirements.txt   目标机器自行安装的 Python 依赖清单
```

- 主进程启动 `python -m server.app`（FastAPI，默认 `127.0.0.1:8088`），渲染层通过 `fetch` 调 `/koki/*`，接口与原来的 Vue 版本完全一致。
- OCR 后端按平台自动选择：**macOS → `ocrmac`**（Vision 框架），**Windows → `rapidocr`**（ONNX Runtime）；「设置」页可手动覆盖。
- 每个监视器用 Electron `desktopCapturer` 枚举到的 `sourceId` 通过 `getUserMedia` 拿到视频流，独立做「特征判定 → 题干 OCR → 题库检索 → 选项匹配 → 红框高亮 / 自动点击」。

## 开发运行

```bash
npm install
npm run dev
```

`predev` 会先编译主进程。`dev` 同时启动 Vite(5178) 和 Electron；主进程直接使用工程根目录的 `server/`，解释器按以下顺序探测：

1. 设置页里的 Python 路径
2. 环境变量 `KOKI_PYTHON`
3. macOS：`~/miniconda3/envs/rapidocr/bin/python`、`~/anaconda3/envs/rapidocr/bin/python`
4. Windows：`python` / `python3`

> 若 8088 端口已有服务（比如手动跑过 `start.sh`），Electron 会直接复用，不会重复拉起。

## 使用

1. 左侧菜单选择活动：**房都尉 / 乡试 / 会试 / 殿试**。
2. 点「添加窗口」，在弹窗里选择游戏窗口；可逐个添加多个，每个窗口一张卡片并行监视。
3. 卡片上可暂停、激活窗口、移除；底部开关控制该窗口是否自动点击，并可填 X/Y 偏移。
4. 「设置」页可切 OCR 引擎、端口、抓帧间隔、最低可信分，并重启服务/查看日志。
5. 「外观」页沿用 indekkusu 的主题/窗口透明度/卡片透明度设置。

### 多开与点击偏移

后端 `CLICK_COORDS` 是标准窗口位置下的**屏幕绝对坐标**。多开时不同窗口位置不同，请在对应卡片上填 `X/Y 偏移`（可为负数），例如窗口比标准位置右移 100px、下移 50px，就填 `100` / `50`。点击前可点卡片上的准星按钮尝试把该窗口切到前台。

### macOS 权限

- 首次枚举窗口会要求**屏幕录制**权限：系统设置 → 隐私与安全性 → 屏幕录制，勾选应用后重启。
- 自动点击需要**辅助功能**权限：系统设置 → 隐私与安全性 → 辅助功能，勾选应用。

## 打包

应用**不随包携带 Python 环境**：安装包里只含 Electron 前端和 `server/` 后端代码。目标机器需要自行准备 Python（建议 3.10+）：

```bash
# 在目标机器上安装依赖（macOS 全装；Windows 会跳过 ocrmac，报错的话手动去掉该行）
pip install -r requirements.txt

# PaddleOCR 后端（可选，体积大）
pip install -r requirements-paddle.txt

# rapidocr 精度增强（可选）：下载 PP-OCRv4 server 版模型（约 204MB，不随包分发）
# dev 模式：python scripts/download_rapid_models.py 放到 server/models/
# 打包版：把两个 onnx 放到 <安装目录>/resources/backend/server/models/
# 后端启动时自动检测加载（日志会显示 det=server, rec=server）
python scripts/download_rapid_models.py
```

然后在应用「设置」页把「Python 解释器路径」指向该环境的 python（留空则按 PATH / 常见 conda 路径自动探测）。

```bash
# macOS（dmg + zip，universal）
npm run dist:mac

# Windows x64（nsis 安装包）
npm run dist:win

# 同时产出两种
npm run dist:all
```

`dist:*` 会依次执行：编译主进程 → 构建渲染层 → `electron-builder`（经 `scripts/electron-builder-mirror.mjs` 包装，Electron 与构建工具下载自动走国内镜像）。产物在 `release/`。

## 已知限制

- 游戏窗口需保持原工程的三种标准尺寸（1036×830 / 812×662 / 652×542，含 Retina 2x/3x）。尺寸不符时会按最接近档位近似识别并给出提示。
- 自动点击依赖屏幕绝对坐标 + 每窗口偏移；窗口被缩放或遮挡时可能点偏。
- 所有监视器共用一个 Python 后端，OCR 是串行的；窗口开得太多时识别会有排队延迟，可调大抓帧间隔。
- 切换左侧菜单时，当前活动页之外的监视器会暂停抓帧（窗口卡片保持在 DOM 中但被隐藏）。需要多路同时监视时请在同一活动页内添加多个窗口。

## 与 `server/` 后端的关系

开发模式（`npm run dev`）下 Electron 主进程直接以工程根目录的 `server/` 拉起 Python 后端，改后端代码后重启应用即可生效（无热加载）。打包模式下使用安装包内的 `server/` 副本，Python 解释器由目标机器自行提供（设置页指定或自动探测）。
