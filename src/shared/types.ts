/** 渲染层与主进程共享的类型定义（不依赖 Electron / DOM）。 */

export interface Rect {
  left: number
  top: number
  width: number
  height: number
}

export interface ActivityType {
  id: number
  title: string
  logo: string
  availableWidth: number
  availableHeight: number
  featureAreaPos?: Rect
  questionAreaPos: Rect
  answerAreas: Rect[]
  selectAnswerWidth: number
  selectAnswerHeight: number
  anotherType?: {
    availableWidth: number
    availableHeight: number
    questionAreaPos: Rect
    answerAreas: Rect[]
    selectAnswerWidth: number
    selectAnswerHeight: number
  }
}

export interface DpiPreset {
  name: string
  width: number
  height: number
}

export interface AnswerItem {
  id: string
  question: string
  answer: string
  score: number
}

/** 捕获帧内容边距（物理像素）：macOS 抓窗口会带上阴影，需要裁掉。 */
export interface CropRect {
  left: number
  top: number
  right: number
  bottom: number
}

/** 一个监视器（对应一个游戏窗口）的持久配置。 */
export interface MonitorConfig {
  id: string
  typeId: number
  sourceId: string
  sourceName: string
  enabled: boolean
  autoClick: boolean
  /** 该窗口相对标准坐标的点击偏移（多开时每个窗口不同） */
  offsetX: number
  offsetY: number
  /** 捕获帧内容边距；全 0 时自动检测，手动设置后覆盖自动值 */
  crop: CropRect
}

export type MonitorStatus = 'idle' | 'watching' | 'question' | 'answered' | 'error' | 'paused'

/** 一个监视器的运行时状态（不持久化）。 */
export interface MonitorRuntime {
  status: MonitorStatus
  ocrText: string
  answers: AnswerItem[]
  selectedIndex: number
  lastAnswer: string
  error: string
  frames: number
  lastAt: number
  videoWidth: number
  videoHeight: number
  dpiName: string
  captureScale: number
}

export interface Monitor extends MonitorConfig {
  runtime: MonitorRuntime
}

export interface SourceInfo {
  id: string
  name: string
  thumbnail: string
  appIcon?: string
}

export type BackendState = 'starting' | 'ready' | 'error' | 'stopped'

export interface BackendStatus {
  state: BackendState
  pid?: number
  port: number
  baseUrl: string
  ocrBackend: string
  message: string
  logs: string[]
}

export interface AppSettings {
  backendPort: number
  ocrBackend: 'auto' | 'ocrmac' | 'rapidocr' | 'paddle'
  autoClick: boolean
  captureInterval: number
  minScore: number
  theme: 'dark' | 'light'
  opacity: number
  cardOpacity: number | null
  /** 召唤兽动画帧资源目录（留空则自动探测） */
  atlasDir: string
}

/** rapidocr server 版增强模型（约 204MB，不随包分发，可在设置页下载）。 */
export interface OcrModelStatus {
  dir: string
  det: boolean
  rec: boolean
  downloading: boolean
}

export interface ModelDownloadProgress {
  name: string
  received: number
  total: number
  done: boolean
  skipped?: boolean
}

// ---------------------------------------------------------------- BGM 场景音乐
/** 触发文字的匹配方式。 */
export type BgmMatchMode = 'contains' | 'exact' | 'regex'

/** 一条「识别到文字 → 播放某首音乐」的规则。 */
export interface BgmRule {
  id: string
  /** 要识别/匹配的文字（关键词、完整文字或正则表达式） */
  keyword: string
  matchMode: BgmMatchMode
  /** 绑定的音频 id（对应 BgmAudio.id），为空表示该规则暂不播放 */
  audioId: string
  /** 是否参与匹配 */
  enabled: boolean
}

/** 已导入的一段音频（文件存于 userData/bgm 目录）。 */
export interface BgmAudio {
  id: string
  /** 展示名（默认取文件名，可改） */
  name: string
  /** 实际落盘文件名 */
  fileName: string
  /** MIME 类型，用于构造 data URL */
  mimeType: string
  addedAt: number
}

/** 一个 BGM 监听器的持久配置（对应一个游戏窗口的某个区域）。 */
export interface BgmMonitorConfig {
  id: string
  sourceId: string
  sourceName: string
  enabled: boolean
  /** 监听区域：相对捕获帧的物理像素矩形 */
  area: Rect
  /** OCR 轮询间隔（毫秒） */
  interval: number
  /** 匹配规则列表 */
  rules: BgmRule[]
  /** 播放音量 0~1 */
  volume: number
  /** 同一首歌命中后不重复重头播放 */
  debounce: boolean
  /** 识别文字是否参与题干纠错清洗（一般场景关闭） */
  optimize: boolean
}

export type BgmMonitorStatus = 'idle' | 'watching' | 'matched' | 'error' | 'paused'

/** 一个 BGM 监听器的运行时状态（不持久化）。 */
export interface BgmMonitorRuntime {
  status: BgmMonitorStatus
  /** 区域最近一次 OCR 出的文字 */
  ocrText: string
  /** 当前命中的规则 id */
  matchedRuleId: string
  /** 当前正在播放的音乐名 */
  currentAudioName: string
  error: string
  lastAt: number
  videoWidth: number
  videoHeight: number
}

export interface BgmMonitor extends BgmMonitorConfig {
  runtime: BgmMonitorRuntime
}

/** BGM 菜单的「音频输出控制」配置：命中关键字时静音游戏并播放自定义音乐。 */
export interface BgmAudioOutputConfig {
  enabled: boolean
  /** 目标应用名关键词，如「梦幻西游」「my」 */
  targets: string[]
  /** 不再命中任何规则时停止自定义音乐并恢复游戏音量 */
  restoreOnMiss: boolean
}

export interface AudioControlStatus {
  platform: string
  available: boolean
  reason: string
  hint: string
  mutedApps: string[]
  lastError: string
}

export interface AudioMuteResult {
  ok: boolean
  mutedApps: string[]
  touched: string[]
  error?: string
}

// ---------------------------------------------------------------- 召唤兽图谱
/** 一个动作目录的帧命名规律；若帧号不连续则用 files 显式列出。 */
export interface AtlasFrameSpec {
  prefix?: string
  width?: number
  start?: number
  count?: number
  files?: string[]
}

/** 一个召唤兽形态（星级 / 进阶 / 造型），按变体 -> 动作组织帧序列。 */
export interface AtlasForm {
  key: string
  label: string
  variants: Record<string, Record<string, AtlasFrameSpec>>
}

/** 一只召唤兽（同名不同等级按 key 区分）。 */
export interface AtlasPet {
  key: string
  name: string
  category: string
  subcat: string
  /** 相对资源根目录的官方头像路径（45x45） */
  avatar?: string
  /** 相对资源根目录的首帧路径，用作列表缩略图 */
  thumb: string
  forms: AtlasForm[]
}

export interface AtlasData {
  version: number
  generated_at: string
  stats: { pets: number; forms: number; frame_groups: number; frames: number }
  categories: string[]
  actions: string[]
  variants: string[]
  pets: AtlasPet[]
}

export interface AtlasStatus {
  available: boolean
  root: string
  baseUrl: string
  pets: number
  forms: number
  frames: number
  generatedAt: string
}
