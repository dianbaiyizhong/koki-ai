/** Electron 主进程入口：无边框透明窗口 + 本地 Python 答题服务。 */
import { BrowserWindow, app, shell } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { startBackend } from './backend'
import { registerIpc } from './ipc'
import { startAtlasServer } from './pet-atlas'
import { getSetting } from './settings'
import { restoreOnLaunch, restoreOnQuit } from './audio-control'

const isDev = !app.isPackaged
let mainWindow: BrowserWindow | null = null
let quitRestored = false

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
    }
  })

  function resolveAppIcon(): string | undefined {
    const candidates = isDev
      ? [path.join(app.getAppPath(), 'build/icon.png')]
      : [path.join(process.resourcesPath, 'icon.png'), path.join(app.getAppPath(), 'build/icon.png')]
    return candidates.find((candidate) => fs.existsSync(candidate))
  }

  function resolveDockIcon(): string | undefined {
    if (!isDev) return undefined
    const candidates = [path.join(app.getAppPath(), 'build/icon.png')]
    return candidates.find((candidate) => fs.existsSync(candidate))
  }

  function createWindow(): void {
    const isMac = process.platform === 'darwin'
    const isWin = process.platform === 'win32'
    const useTransparent = isMac || isWin

    mainWindow = new BrowserWindow({
      width: 1480,
      height: 920,
      minWidth: 1040,
      minHeight: 680,
      frame: false,
      show: false,
      title: '梦幻西游答题器',
      transparent: useTransparent,
      backgroundColor: useTransparent ? '#00000000' : getSetting('theme', 'dark') === 'light' ? '#ffffff' : '#18181b',
      ...(isWin ? { opacity: 0.9999999, hasShadow: false } : {}),
      icon: resolveAppIcon(),
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    })

    if (isDev) {
      void mainWindow.loadURL('http://127.0.0.1:5178')
    } else {
      void mainWindow.loadFile(path.join(__dirname, '../../dist/index.html'))
    }

    mainWindow.once('ready-to-show', () => mainWindow?.show())
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
      void shell.openExternal(url)
      return { action: 'deny' }
    })
    mainWindow.on('closed', () => {
      mainWindow = null
    })
  }

  app.whenReady().then(async () => {
    if (process.platform === 'darwin') {
      const dockIcon = resolveDockIcon()
      if (dockIcon && app.dock) app.dock.setIcon(dockIcon)
    }
    registerIpc()
    // 恢复上次异常退出时残留的游戏静音状态
    await restoreOnLaunch().catch((error) => console.error('[audio-control]', error))
    // 图谱仅在本地端口 listen，毫秒级完成；先就绪可避免首屏打开图谱时取不到 baseUrl
    await startAtlasServer().catch((error) => console.error('[atlas]', error))
    createWindow()
    // 后端启动不阻塞首屏；状态会通过 IPC 推送给界面
    void startBackend().catch((error) => console.error('[backend]', error))

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit()
  })

  // 退出前务必恢复被静音的游戏音频，避免留下哑巴游戏
  app.on('before-quit', (event) => {
    if (quitRestored) return
    event.preventDefault()
    quitRestored = true
    void restoreOnQuit()
      .catch((error) => console.error('[audio-control]', error))
      .finally(() => app.quit())
  })
}
