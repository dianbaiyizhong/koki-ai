/** 渲染层 IPC 封装。浏览器预览（无 Electron 注入）时自动降级为 Mock，便于看版式。 */
import type {
  AppSettings,
  AtlasStatus,
  AudioControlStatus,
  AudioMuteResult,
  BackendStatus,
  BgmAudio,
  ModelDownloadProgress,
  OcrModelStatus,
  SourceInfo,
} from '../shared/types'

export interface Api {
  window: {
    minimize: () => Promise<void>
    maximize: () => Promise<void>
    close: () => Promise<void>
    focus: (name: string) => Promise<boolean>
  }
  appearance: {
    getTheme: () => Promise<'dark' | 'light'>
    setTheme: (theme: 'dark' | 'light') => Promise<'dark' | 'light'>
    getOpacity: () => Promise<number>
    setOpacity: (value: number) => Promise<number>
    getCardOpacity: () => Promise<number | null>
    setCardOpacity: (value: number | null) => Promise<number | null>
  }
  settings: {
    getAll: () => Promise<AppSettings>
    get: (key: string) => Promise<unknown>
    set: (key: string, value: unknown) => Promise<unknown>
  }
  backend: {
    status: () => Promise<BackendStatus>
    start: () => Promise<BackendStatus>
    restart: () => Promise<BackendStatus>
    baseUrl: () => Promise<string>
    onStatus: (callback: (status: BackendStatus) => void) => () => void
  }
  sources: {
    list: (force?: boolean, withThumbs?: boolean) => Promise<SourceInfo[]>
  }
  ocr: {
    modelStatus: () => Promise<OcrModelStatus>
    downloadModels: () => Promise<OcrModelStatus>
    onProgress: (callback: (progress: ModelDownloadProgress) => void) => () => void
  }
  app: {
    dataPath: () => Promise<string>
    openDataDir: () => Promise<void>
  }
  bgm: {
    pickAudio: () => Promise<BgmAudio[]>
    readAudio: (audio: BgmAudio) => Promise<string>
    deleteAudio: (audios: BgmAudio[]) => Promise<void>
  }
  audioControl: {
    status: () => Promise<AudioControlStatus>
    setMute: (targets: string[], mute: boolean) => Promise<AudioMuteResult>
    startHelper: () => Promise<{ ok: boolean; error?: string }>
    openHelperPage: () => Promise<void>
  }
  atlas: {
    status: () => Promise<AtlasStatus>
    pickDir: () => Promise<AtlasStatus>
    openDir: () => Promise<void>
  }
}

declare global {
  interface Window {
    koki?: Api
  }
}

export const isPreview = typeof window !== 'undefined' && !window.koki

function mockApi(): Api {
  const settings: AppSettings = {
    backendPort: 8088,
    ocrBackend: 'auto',
    autoClick: true,
    captureInterval: 300,
    minScore: 5,
      theme: 'dark',
      opacity: 0.82,
      cardOpacity: null,
      atlasDir: '',
    }
  const backend: BackendStatus = {
    state: 'ready',
    port: 8088,
    baseUrl: 'http://127.0.0.1:8088/koki',
    ocrBackend: /Mac/i.test(navigator.platform) ? 'ocrmac' : 'rapidocr',
    message: '预览模式 · 答题服务已就绪',
    logs: ['[preview] 界面预览模式，后端调用不会真正发出。'],
  }
  const thumb = (label: string, color: string) =>
    `data:image/svg+xml;utf8,${encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#17171c"/><rect x="18" y="18" width="284" height="164" rx="10" fill="${color}" opacity="0.25"/><text x="160" y="108" fill="#e4e4e7" font-size="20" text-anchor="middle" font-family="sans-serif">${label}</text></svg>`,
    )}`
  const sources: SourceInfo[] = [
    { id: 'preview:1', name: '梦幻西游 - 房都尉', thumbnail: thumb('房都尉', '#8b5cf6') },
    { id: 'preview:2', name: '梦幻西游 - 乡试', thumbnail: thumb('乡试', '#3b82f6') },
    { id: 'preview:3', name: '梦幻西游 - 会试', thumbnail: thumb('会试', '#10b981') },
  ]
  return {
    window: {
      minimize: async () => {},
      maximize: async () => {},
      close: async () => {},
      focus: async () => true,
    },
    appearance: {
      getTheme: async () => settings.theme,
      setTheme: async (theme) => (settings.theme = theme),
      getOpacity: async () => settings.opacity,
      setOpacity: async (value) => (settings.opacity = value),
      getCardOpacity: async () => null,
      setCardOpacity: async (value) => value,
    },
    settings: {
      getAll: async () => settings,
      get: async (key) => (settings as unknown as Record<string, unknown>)[key],
      set: async (key, value) => {
        ;(settings as unknown as Record<string, unknown>)[key] = value
        return value
      },
    },
    backend: {
      status: async () => backend,
      start: async () => backend,
      restart: async () => backend,
      baseUrl: async () => backend.baseUrl,
      onStatus: (callback) => {
        const timer = window.setTimeout(() => callback(backend), 0)
        return () => window.clearTimeout(timer)
      },
    },
    sources: { list: async (_force?: boolean, _withThumbs?: boolean) => sources },
    ocr: {
      modelStatus: async () => ({ dir: '(预览模式)', det: false, rec: false, downloading: false }),
      downloadModels: async () => {
        throw new Error('预览模式下不会真正下载模型')
      },
      onProgress: () => () => {},
    },
    app: { dataPath: async () => '~/Library/Application Support/KokiDesktop', openDataDir: async () => {} },
    bgm: {
      pickAudio: async () => [],
      readAudio: async () => '',
      deleteAudio: async () => {},
    },
    audioControl: {
      status: async () => ({
        platform: navigator.platform,
        available: false,
        reason: '预览模式',
        hint: '预览模式下不会真正控制系统音量',
        mutedApps: [],
        lastError: '',
      }),
      setMute: async (_targets, _mute) => ({ ok: true, mutedApps: [], touched: [] }),
      startHelper: async () => ({ ok: false, error: '预览模式' }),
      openHelperPage: async () => {},
    },
    atlas: {
      status: async () => ({
        available: true,
        root: '(工程目录 xyq_pets_frames)',
        baseUrl: '',
        pets: 0,
        forms: 0,
        frames: 0,
        generatedAt: '',
      }),
      pickDir: async () => ({
        available: true,
        root: '(工程目录 xyq_pets_frames)',
        baseUrl: '',
        pets: 0,
        forms: 0,
        frames: 0,
        generatedAt: '',
      }),
      openDir: async () => {},
    },
  }
}

export const api: Api = window.koki ?? mockApi()
