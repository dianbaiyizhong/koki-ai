/** 召唤兽图谱：本地静态帧资源服务 + 资源目录配置。 */
import { app, dialog, shell } from 'electron'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { getSetting, setSetting } from './settings'
import type { AtlasStatus } from '../shared/types'

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
}

let server: http.Server | null = null
let baseUrl = ''
let currentRoot = ''
let stats = { pets: 0, forms: 0, frame_groups: 0, frames: 0 }
let generatedAt = ''

function isAtlasDir(dir: string): boolean {
  return fs.existsSync(path.join(dir, 'atlas.json'))
}

/** 自动探测可用的帧资源目录。 */
export function resolveAtlasRoot(): string {
  const configured = getSetting('atlasDir', '').trim()
  if (configured && isAtlasDir(configured)) return configured

  const candidates = [
    path.join(app.getAppPath(), 'xyq_pets_frames'),
    path.join(app.getAppPath(), '..', 'xyq_pets_frames'),
    path.join(process.resourcesPath, 'backend', 'xyq_pets_frames'),
    path.join(app.getPath('userData'), 'xyq_pets_frames'),
  ]
  return candidates.find(isAtlasDir) || configured || candidates[0]
}

function loadStats(root: string): void {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(root, 'atlas.json'), 'utf-8')) as {
      stats?: typeof stats
      generated_at?: string
    }
    stats = data.stats || { pets: 0, forms: 0, frame_groups: 0, frames: 0 }
    generatedAt = data.generated_at || ''
  } catch {
    stats = { pets: 0, forms: 0, frame_groups: 0, frames: 0 }
    generatedAt = ''
  }
}

/** 启动只监听 127.0.0.1 的静态服务，供渲染进程加载序列帧与 atlas.json。 */
export async function startAtlasServer(): Promise<AtlasStatus> {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    server = null
  }
  baseUrl = ''
  currentRoot = resolveAtlasRoot()
  loadStats(currentRoot)

  if (!isAtlasDir(currentRoot)) {
    console.warn('[atlas] 未找到 atlas.json，图谱不可用，资源目录：', currentRoot)
    return getAtlasInfo()
  }

  const root = currentRoot
  const srv = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end('Method Not Allowed')
      return
    }
    let rel: string
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      rel = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    } catch {
      res.writeHead(400).end('Bad Request')
      return
    }
    if (!rel) {
      res.writeHead(404).end('Not Found')
      return
    }
    const target = path.resolve(root, rel)
    if (target !== root && !target.startsWith(root + path.sep)) {
      res.writeHead(403).end('Forbidden')
      return
    }
    fs.stat(target, (err, st) => {
      if (err || !st.isFile()) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ error: 'not_found', path: rel }))
        return
      }
      const ext = path.extname(target).toLowerCase()
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': st.size,
        'Cache-Control': ext === '.json' ? 'no-cache' : 'public, max-age=86400',
        'Access-Control-Allow-Origin': '*',
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      fs.createReadStream(target)
        .on('error', () => {
          if (!res.headersSent) res.writeHead(500)
          res.end()
        })
        .pipe(res)
    })
  })

  try {
    await new Promise<void>((resolve, reject) => {
      srv.once('error', reject)
      srv.listen(0, '127.0.0.1', () => resolve())
    })
  } catch (error) {
    console.error('[atlas] 静态服务启动失败', error)
    return getAtlasInfo()
  }
  const addr = srv.address()
  if (!addr || typeof addr === 'string') return getAtlasInfo()
  server = srv
  baseUrl = `http://127.0.0.1:${addr.port}`
  console.log(`[atlas] 帧资源服务已启动 ${baseUrl} -> ${root}`)
  return getAtlasInfo()
}

export function getAtlasInfo(): AtlasStatus {
  return {
    available: Boolean(server && isAtlasDir(currentRoot)),
    root: currentRoot,
    baseUrl,
    pets: stats.pets,
    forms: stats.forms,
    frames: stats.frames,
    generatedAt,
  }
}

/** 弹出目录选择器，切换帧资源目录并重启服务。 */
export async function pickAtlasDir(): Promise<AtlasStatus> {
  const result = await dialog.showOpenDialog({
    title: '选择召唤兽动画帧资源目录（含 atlas.json）',
    defaultPath: currentRoot || app.getPath('home'),
    properties: ['openDirectory'],
  })
  if (result.canceled || result.filePaths.length === 0) return getAtlasInfo()
  const dir = result.filePaths[0]
  if (!isAtlasDir(dir)) {
    throw new Error('该目录下没有 atlas.json，请先运行 scripts/build_pet_atlas.py 生成索引')
  }
  setSetting('atlasDir', dir)
  return startAtlasServer()
}

export async function openAtlasDir(): Promise<void> {
  const dir = currentRoot
  if (dir && fs.existsSync(dir)) await shell.openPath(dir)
}
