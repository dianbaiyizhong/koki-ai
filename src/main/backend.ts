/**
 * Python 答题后端托管。
 *
 * - 开发态：直接复用工程自带的 server/，解释器优先取 KOKI_PYTHON / 常见 conda 环境。
 * - 打包态：使用 electron-builder 随包带上的 resources/backend（server + venv + 题库）。
 * - OCR 后端按平台自动选择：macOS → ocrmac，Windows → rapidocr；设置里可覆盖。
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { app } from 'electron'
import { getSetting, loadSettings } from './settings'
import type { BackendStatus } from '../shared/types'

const isDev = !app.isPackaged
const LOG_LIMIT = 200

let child: ChildProcess | null = null
let healthTimer: NodeJS.Timeout | null = null
let startPromise: Promise<void> | null = null
let stdoutBuf = ''
let stderrBuf = ''
const listeners = new Set<(status: BackendStatus) => void>()

const status: BackendStatus = {
  state: 'stopped',
  port: 8088,
  baseUrl: '',
  ocrBackend: 'rapidocr',
  message: '未启动',
  logs: [],
}

function emit(): void {
  const snapshot: BackendStatus = { ...status, logs: [...status.logs] }
  for (const listener of listeners) listener(snapshot)
}

export function onBackendStatus(listener: (s: BackendStatus) => void): () => void {
  listeners.add(listener)
  listener({ ...status, logs: [...status.logs] })
  return () => listeners.delete(listener)
}

export function backendStatus(): BackendStatus {
  return { ...status, logs: [...status.logs] }
}

export function backendBaseUrl(): string {
  return status.baseUrl || `http://127.0.0.1:${status.port}/koki`
}

function appendLog(chunk: string, stream: 'out' | 'err'): void {
  const buffer = stream === 'out' ? 'stdoutBuf' : 'stderrBuf'
  const sink = stream === 'out' ? (v: string) => (stdoutBuf = v) : (v: string) => (stderrBuf = v)
  const current = buffer === 'stdoutBuf' ? stdoutBuf : stderrBuf
  const merged = current + chunk
  sink(merged.slice(-8000))
  const lines = merged.split(/\r?\n/)
  const complete = lines.slice(0, -1)
  sink(lines[lines.length - 1] ?? '')
  for (const line of complete) {
    const text = line.trimEnd()
    if (!text) continue
    status.logs.push(`${stream === 'err' ? '!' : ' '} ${text}`)
    if (status.logs.length > LOG_LIMIT) status.logs.shift()
  }
  emit()
}

export function resolveOcrBackend(): 'ocrmac' | 'rapidocr' | 'paddle' {
  const configured = getSetting('ocrBackend', 'auto')
  if (configured === 'ocrmac' || configured === 'rapidocr' || configured === 'paddle') return configured
  return process.platform === 'darwin' ? 'ocrmac' : 'rapidocr'
}

function resolveBackendDir(): string {
  // 根目录即 Electron 工程：dev 态应用根就是工程根（server/ 就在这里）
  if (isDev) return app.getAppPath()
  return path.join(process.resourcesPath, 'backend')
}

/** 用户填的是 conda/venv 环境目录时，自动补上其中的 python 可执行文件。 */
function normalizePythonPath(pythonPath: string): string {
  try {
    if (fs.statSync(pythonPath).isDirectory()) {
      const candidates =
        process.platform === 'win32'
          ? [path.join(pythonPath, 'python.exe'), path.join(pythonPath, 'Scripts', 'python.exe')]
          : [path.join(pythonPath, 'bin', 'python3'), path.join(pythonPath, 'bin', 'python')]
      const found = candidates.find((candidate) => fs.existsSync(candidate))
      if (found) return found
    }
  } catch {
    // 路径不存在，原样返回交给后续探测/报错
  }
  return pythonPath
}

function resolvePython(): string {
  const custom = (loadSettings() as Record<string, unknown>).pythonPath
  if (typeof custom === 'string' && custom.trim()) return normalizePythonPath(custom.trim())
  if (process.env.KOKI_PYTHON) return normalizePythonPath(process.env.KOKI_PYTHON)

  const backendDir = resolveBackendDir()
  const venvPython =
    process.platform === 'win32'
      ? path.join(backendDir, 'venv', 'Scripts', 'python.exe')
      : path.join(backendDir, 'venv', 'bin', 'python')
  const portablePython =
    process.platform === 'win32'
      ? path.join(backendDir, 'python', 'python.exe')
      : path.join(backendDir, 'python', 'bin', 'python3')
  if (fs.existsSync(venvPython)) return venvPython
  if (fs.existsSync(portablePython)) return portablePython

  const home = process.env.HOME || process.env.USERPROFILE || ''
  const candidates =
    process.platform === 'darwin'
      ? [
          path.join(home, 'miniconda3/envs/rapidocr/bin/python'),
          path.join(home, 'anaconda3/envs/rapidocr/bin/python'),
          '/usr/bin/python3',
        ]
      : ['python', 'python3']
  return candidates.find((candidate) => candidate.includes('/') ? fs.existsSync(candidate) : true) ?? 'python'
}

/** 验证解释器真的能执行（Windows 上裸 `python` 可能命中微软商店的占位 stub，退出码 9009）。 */
function canRunPython(python: string): boolean {
  const result = spawnSync(python, ['--version'], { encoding: 'utf-8', timeout: 10_000 })
  if (result.error || result.status !== 0) return false
  return /python/i.test(`${result.stdout ?? ''}${result.stderr ?? ''}`)
}

function healthCheck(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const request = http.get(
      { host: '127.0.0.1', port, path: '/koki/test', timeout: 700 },
      (response) => {
        response.resume()
        resolve(response.statusCode === 200)
      },
    )
    request.on('timeout', () => request.destroy())
    request.on('error', () => resolve(false))
  })
}

/**
 * 启动后端。若指定端口已有可用服务（例如手动跑过 start.sh），直接复用而不重复拉起。
 */
export async function startBackend(): Promise<void> {
  if (startPromise) return startPromise
  startPromise = doStart().finally(() => {
    startPromise = null
  })
  return startPromise
}

async function doStart(): Promise<void> {
  const port = getSetting('backendPort', 8088)
  status.port = port
  status.baseUrl = `http://127.0.0.1:${port}/koki`
  status.ocrBackend = resolveOcrBackend()
  status.state = 'starting'
  status.message = '正在启动答题服务…'
  emit()

  if (await healthCheck(port)) {
    status.state = 'ready'
    status.message = '复用已运行的答题服务'
    emit()
    return
  }

  const python = resolvePython()
  const backendDir = resolveBackendDir()

  if (!canRunPython(python)) {
    let hint: string
    try {
      if (fs.statSync(python).isDirectory()) {
        hint = `解释器路径（${python}）是一个目录，请指向其中的 python 可执行文件（Windows: python.exe，macOS/Linux: bin/python3），或留空自动探测。`
      } else {
        hint = `无法执行 Python 解释器（${python}）。请检查设置里的解释器路径是否正确、目标机器是否已安装 Python（建议 3.10+ 并 pip install -r requirements.txt）。`
      }
    } catch {
      hint = `找不到 Python 解释器（${python}）。请在设置里填写解释器路径（如 conda 环境目录或 python.exe），或确保 PATH 中有 python。`
    }
    status.state = 'error'
    status.message = 'Python 解释器不可用，请查看日志'
    status.logs.push(`! ${hint}`)
    emit()
    throw new Error(status.message)
  }

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KOKI_HOST: '127.0.0.1',
    KOKI_PORT: String(port),
    KOKI_OCR_BACKEND: status.ocrBackend,
    PYTHONUNBUFFERED: '1',
    // Windows 默认 GBK 控制台编码会让中文日志变乱码，强制 Python 全程 UTF-8
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONPATH: [backendDir, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter),
  }

  child = spawn(python, ['-m', 'server.app'], {
    cwd: backendDir,
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  status.pid = child.pid
  status.message = `解释器: ${python}`
  emit()

  child.stdout?.on('data', (chunk: Buffer) => appendLog(chunk.toString('utf-8'), 'out'))
  child.stderr?.on('data', (chunk: Buffer) => appendLog(chunk.toString('utf-8'), 'err'))
  child.on('error', (error) => {
    status.state = 'error'
    status.message = `启动失败: ${error.message}`
    status.logs.push(`! ${error.message}`)
    emit()
  })
  child.on('exit', (code) => {
    if (status.state !== 'error') {
      status.state = 'stopped'
      status.message = `服务已退出（code=${code ?? 'null'}）`
    }
    status.pid = undefined
    child = null
    if (healthTimer) clearInterval(healthTimer)
    healthTimer = null
    emit()
  })

  return new Promise<void>((resolve, reject) => {
    const deadline = Date.now() + 45_000
    healthTimer = setInterval(async () => {
      if (await healthCheck(port)) {
        if (healthTimer) clearInterval(healthTimer)
        healthTimer = null
        status.state = 'ready'
        status.message = `答题服务就绪 · OCR=${status.ocrBackend}`
        emit()
        resolve()
        return
      }
      if (Date.now() > deadline) {
        if (healthTimer) clearInterval(healthTimer)
        healthTimer = null
        status.state = 'error'
        status.message = '服务启动超时，请查看日志'
        emit()
        reject(new Error(status.message))
      }
    }, 500)
  })
}

export function stopBackend(): void {
  if (healthTimer) clearInterval(healthTimer)
  healthTimer = null
  if (child && !child.killed) {
    child.kill()
    status.message = '正在停止答题服务…'
    emit()
  }
}

export async function restartBackend(): Promise<void> {
  stopBackend()
  await new Promise((resolve) => setTimeout(resolve, 400))
  await startBackend()
}

app.on('before-quit', () => stopBackend())
