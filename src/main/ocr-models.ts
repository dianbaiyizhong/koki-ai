/**
 * PP-OCRv4 server 版模型管理：状态检测 + 主进程直连下载（带 SHA256 校验与进度推送）。
 *
 * 模型不随安装包分发（体积约 204MB），由客户端在设置页引导下载到：
 * - dev：    <工程根>/server/models/
 * - 打包版：<安装目录>/resources/backend/server/models/
 * 后端 config.py 会自动检测该目录并加载（对应日志 det=server, rec=server）。
 */
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import type { OcrModelStatus, ModelDownloadProgress } from '../shared/types'

const MODELS = [
  {
    name: 'ch_PP-OCRv4_det_server.onnx',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.1/onnx/PP-OCRv4/det/ch_PP-OCRv4_det_server.onnx',
    sha256: 'cfa39a3f298f6d3fc71789834d15da36d11a6c59b489fc16ea4733728012f786',
  },
  {
    name: 'ch_PP-OCRv4_rec_server.onnx',
    url: 'https://www.modelscope.cn/models/RapidAI/RapidOCR/resolve/v3.9.1/onnx/PP-OCRv4/rec/ch_PP-OCRv4_rec_server.onnx',
    sha256: '6a2676219be9907c7fc9cf61ebaa843bf2898777def567925b78886fcd90c07a',
  },
]

let downloading = false

export function modelsDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'backend', 'server', 'models')
    : path.join(app.getAppPath(), 'server', 'models')
}

function fileSha256(file: string): string {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(file))
  return hash.digest('hex')
}

function fileOk(name: string): boolean {
  const target = path.join(modelsDir(), name)
  try {
    return fs.statSync(target).isFile() && fileSha256(target) === MODELS.find((m) => m.name === name)!.sha256
  } catch {
    return false
  }
}

export function modelStatus(): OcrModelStatus {
  return {
    dir: modelsDir(),
    det: fileOk('ch_PP-OCRv4_det_server.onnx'),
    rec: fileOk('ch_PP-OCRv4_rec_server.onnx'),
    downloading,
  }
}

function sendProgress(sender: Electron.WebContents, progress: ModelDownloadProgress): void {
  if (!sender.isDestroyed()) sender.send('ocr:model-progress', progress)
}

async function fetchOne(model: (typeof MODELS)[number], sender: Electron.WebContents): Promise<void> {
  const target = path.join(modelsDir(), model.name)
  if (fileOk(model.name)) {
    sendProgress(sender, { name: model.name, received: 1, total: 1, done: true, skipped: true })
    return
  }

  const response = await fetch(model.url)
  if (!response.ok || !response.body) {
    throw new Error(`下载 ${model.name} 失败：HTTP ${response.status}`)
  }
  const total = Number(response.headers.get('content-length') || 0)
  const tmp = `${target}.part`
  const hash = crypto.createHash('sha256')
  let received = 0
  let lastPush = 0
  const chunks: Buffer[] = []
  for await (const chunk of response.body) {
    const buf = chunk as Buffer
    chunks.push(buf)
    hash.update(buf)
    received += buf.length
    const now = Date.now()
    if (now - lastPush > 400) {
      lastPush = now
      sendProgress(sender, { name: model.name, received, total, done: false })
    }
  }
  fs.writeFileSync(tmp, Buffer.concat(chunks))
  const actual = hash.digest('hex')
  if (actual !== model.sha256) {
    fs.rmSync(tmp, { force: true })
    throw new Error(`${model.name} 校验失败（SHA256 不符），请重试`)
  }
  fs.renameSync(tmp, target)
  sendProgress(sender, { name: model.name, received, total: received, done: true })
}

export async function downloadModels(sender: Electron.WebContents): Promise<OcrModelStatus> {
  if (downloading) throw new Error('模型正在下载中，请稍候')
  downloading = true
  try {
    fs.mkdirSync(modelsDir(), { recursive: true })
    for (const model of MODELS) {
      await fetchOne(model, sender)
    }
    return modelStatus()
  } finally {
    downloading = false
  }
}
