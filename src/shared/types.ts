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
