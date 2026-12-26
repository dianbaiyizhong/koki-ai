/** 主进程 IPC：只暴露渲染层需要的最小能力集合。 */
import { app, BrowserWindow, desktopCapturer, ipcMain, shell } from 'electron'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  backendBaseUrl,
  backendStatus,
  onBackendStatus,
  restartBackend,
  startBackend,
} from './backend'
import { getAllSettings, getSetting, setSetting } from './settings'
import { downloadModels, modelStatus } from './ocr-models'
import { deleteAudioFiles, pickAudioFiles, readAudioDataUrl } from './bgm-audio'
import {
  getAudioControlStatus,
  openAudioHelperPage,
  setAppsMuted,
  startAudioHelper,
} from './audio-control'
import { getAtlasInfo, openAtlasDir, pickAtlasDir } from './pet-atlas'
import type { AppSettings, BgmAudio, SourceInfo } from '../shared/types'

const execFileAsync = promisify(execFile)

function currentWindow(event: Electron.IpcMainInvokeEvent): BrowserWindow | null {
  return BrowserWindow.fromWebContents(event.sender)
}

function escapeAppleScript(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function escapePowerShell(value: string): string {
  return value.replace(/'/g, "''")
}

/** 尽力把外部游戏窗口切到前台（多开自动点击前可用）。失败不影响其它功能。 */
async function focusExternalWindow(name: string): Promise<boolean> {
  try {
    if (process.platform === 'darwin') {
      const proc = name.split(' - ').pop() || name
      const script = `tell application "System Events" to tell process "${escapeAppleScript(proc)}" to set frontmost to true`
      await execFileAsync('osascript', ['-e', script])
    } else if (process.platform === 'win32') {
      const script = `$w = New-Object -ComObject WScript.Shell; $null = $w.AppActivate('${escapePowerShell(name)}')`
      await execFileAsync('powershell', ['-NoProfile', '-Command', script])
    } else {
      return false
    }
    return true
  } catch (error) {
    console.warn('[focus] 激活窗口失败', error)
    return false
  }
}

export function registerIpc(): void {
  // ---------------------------------------------------------------- 窗口
  ipcMain.handle('window:minimize', (event) => currentWindow(event)?.minimize())
  ipcMain.handle('window:maximize', (event) => {
    const win = currentWindow(event)
    if (!win) return
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.handle('window:close', (event) => currentWindow(event)?.close())
  ipcMain.handle('window:focus', async (_event, name: string) => focusExternalWindow(name))

  // ---------------------------------------------------------------- 外观
  ipcMain.handle('appearance:theme:get', () => getSetting('theme', 'dark'))
  ipcMain.handle('appearance:theme:set', (_event, theme: 'dark' | 'light') => {
    setSetting('theme', theme)
    return theme
  })
  ipcMain.handle('window:opacity:get', () => getSetting('opacity', 0.82))
  ipcMain.handle('window:opacity:set', (_event, value: number) => {
    const clamped = Math.min(1, Math.max(0.06, value))
    setSetting('opacity', clamped)
    return clamped
  })
  ipcMain.handle('window:cardOpacity:get', () => getSetting('cardOpacity', null))
  ipcMain.handle('window:cardOpacity:set', (_event, value: number | null) => {
    setSetting('cardOpacity', value)
    return value
  })

  // ---------------------------------------------------------------- 设置
  ipcMain.handle('settings:getAll', () => getAllSettings())
  ipcMain.handle('settings:get', (event, key: keyof AppSettings) => {
    void event
    return getSetting(key, getAllSettings()[key])
  })
  ipcMain.handle('settings:set', <K extends keyof AppSettings>(
    _event: Electron.IpcMainInvokeEvent,
    key: K,
    value: AppSettings[K],
  ) => {
    setSetting(key, value)
    return value
  })
  ipcMain.handle('app:dataPath', () => app.getPath('userData'))
  ipcMain.handle('app:openDataDir', async () => {
    await shell.openPath(app.getPath('userData'))
  })

  // ---------------------------------------------------------------- 后端
  ipcMain.handle('backend:status', () => backendStatus())
  ipcMain.handle('backend:start', async () => {
    await startBackend()
    return backendStatus()
  })
  ipcMain.handle('backend:restart', async () => {
    await restartBackend()
    return backendStatus()
  })
  ipcMain.handle('backend:baseUrl', () => backendBaseUrl())
  ipcMain.handle('backend:onStatus', (event) => {
    const win = currentWindow(event)
    if (!win) return
    const off = onBackendStatus((status) => {
      if (!win.webContents.isDestroyed()) win.webContents.send('backend:status', status)
    })
    event.sender.once('destroyed', off)
  })

  // ---------------------------------------------------------------- OCR 模型
  ipcMain.handle('ocr:modelStatus', () => modelStatus())
  ipcMain.handle('ocr:downloadModels', async (event) => {
    try {
      return await downloadModels(event.sender)
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error))
    }
  })

  // ---------------------------------------------------------------- 桌面窗口
  // macOS 15+ 每次窗口枚举/截图都可能触发「绕过系统选择器」警告弹窗，
  // 因此：枚举结果缓存 5 分钟（force 才真正重新枚举）；缩略图只在打开选择器时抓取。
  let sourceCache: { at: number; sources: SourceInfo[] } | null = null
  const SOURCE_CACHE_TTL = 5 * 60 * 1000

  ipcMain.handle(
    'sources:list',
    async (_event, force?: boolean, withThumbs?: boolean): Promise<SourceInfo[]> => {
      const fresh = sourceCache && Date.now() - sourceCache.at < SOURCE_CACHE_TTL
      if (!force && fresh) return sourceCache!.sources

      const sources = await desktopCapturer.getSources({
        types: ['window'],
        ...(withThumbs ? { thumbnailSize: { width: 320, height: 200 } } : {}),
        fetchWindowIcons: false,
      })
      const list: SourceInfo[] = sources
        .filter((source) => source.name.trim() && !/koki|electron/i.test(source.name))
        .map((source) => ({
          id: source.id,
          name: source.name,
          thumbnail: withThumbs ? source.thumbnail.toDataURL() : '',
          appIcon: undefined,
        }))
      sourceCache = { at: Date.now(), sources: list }
      return list
    },
  )

  // ---------------------------------------------------------------- BGM 音频
  ipcMain.handle('bgm:pickAudio', async () => pickAudioFiles())
  ipcMain.handle('bgm:readAudio', (_event, audio: BgmAudio) => readAudioDataUrl(audio))
  ipcMain.handle('bgm:deleteAudio', (_event, audios: BgmAudio[]) => {
    deleteAudioFiles(audios)
  })

  // ---------------------------------------------------------------- 按应用静音
  ipcMain.handle('audioControl:status', () => getAudioControlStatus())
  ipcMain.handle('audioControl:setMute', (_event, targets: string[], mute: boolean) =>
    setAppsMuted(Array.isArray(targets) ? targets : [], Boolean(mute)))
  ipcMain.handle('audioControl:startHelper', () => startAudioHelper())
  ipcMain.handle('audioControl:openHelperPage', () => openAudioHelperPage())

  // ---------------------------------------------------------------- 召唤兽图谱
  ipcMain.handle('atlas:status', () => getAtlasInfo())
  ipcMain.handle('atlas:pickDir', async () => {
    try {
      return await pickAtlasDir()
    } catch (error) {
      throw new Error(error instanceof Error ? error.message : String(error))
    }
  })
  ipcMain.handle('atlas:openDir', () => openAtlasDir())
}
