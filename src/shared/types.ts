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
