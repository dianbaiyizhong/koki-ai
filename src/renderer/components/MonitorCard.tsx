import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Play,
  Pause,
  Trash2,
  Crosshair,
  ScanSearch,
  CircleAlert,
  CircleCheck,
  Loader2,
  Bug,
  SlidersHorizontal,
  MousePointerClick,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import type {
  ActivityType,
  AnswerItem,
  CropRect,
  Monitor,
  MonitorStatus,
  Rect,
} from '../../shared/types'
import { api, isPreview } from '../api'
import { getMonitor, removeMonitor, updateConfig, updateRuntime } from '../store/monitors'
import { notify } from '../toast'

const BASE_TARGETS = [
  { name: 'large', width: 1036, height: 830 },
  { name: 'middle', width: 812, height: 662 },
  { name: 'small', width: 652, height: 542 },
]

const ZERO_CROP: CropRect = { left: 0, top: 0, right: 0, bottom: 0 }

const STATUS: Record<MonitorStatus, { label: string; cls: string; icon: typeof Play }> = {
  idle: { label: '待机', cls: 'bg-muted text-muted-foreground', icon: Loader2 },
  watching: { label: '监视中', cls: 'bg-primary/10 text-primary', icon: ScanSearch },
  question: { label: '识别到题目', cls: 'bg-amber-500/10 text-amber-400', icon: ScanSearch },
  answered: { label: '已找到答案', cls: 'bg-emerald-500/10 text-emerald-400', icon: CircleCheck },
  error: { label: '异常', cls: 'bg-destructive/10 text-destructive', icon: CircleAlert },
  paused: { label: '已暂停', cls: 'bg-muted text-muted-foreground', icon: Pause },
}

function cropCanvas(
  video: HTMLVideoElement,
  area: Rect,
  origin: { x: number; y: number },
): HTMLCanvasElement | null {
  const x = origin.x + Math.max(0, Math.round(area.left))
  const y = origin.y + Math.max(0, Math.round(area.top))
  const width = Math.min(Math.round(area.width), video.videoWidth - x)
  const height = Math.min(Math.round(area.height), video.videoHeight - y)
  if (width <= 0 || height <= 0) return null
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.drawImage(video, x, y, width, height, 0, 0, width, height)
  return canvas
}

function toBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('截图失败'))), 'image/jpeg', 0.92)
  })
}

function scaledRect(base: Rect, local: Rect, scale: number): Rect {
  return {
    left: (base.left + local.left) * scale,
    top: (base.top + local.top) * scale,
    width: local.width * scale,
    height: local.height * scale,
  }
}

function availableRect(config: ActivityType, base: { width: number; height: number }): Rect {
  return {
    left: (base.width - config.availableWidth) / 2,
    top: (base.height - 52 - config.availableHeight) / 2 + 52,
    width: config.availableWidth,
    height: config.availableHeight,
  }
}

function cropIsZero(crop: CropRect | undefined): boolean {
  return !crop || (!crop.left && !crop.top && !crop.right && !crop.bottom)
}

/** 找到答案后，题干画面变化小于该比例视为同一道题（用户未点下一题），跳过重复识别。 */
const QUESTION_SAME_THRESHOLD = 0.02

/** 两张裁剪图的差异比例（抽样比较像素，0=完全相同）。 */
function diffRatio(a: HTMLCanvasElement, b: HTMLCanvasElement): number {
  if (a.width !== b.width || a.height !== b.height) return 1
  const ca = a.getContext('2d')
  const cb = b.getContext('2d')
  if (!ca || !cb) return 1
  const da = ca.getImageData(0, 0, a.width, a.height).data
  const db = cb.getImageData(0, 0, b.width, b.height).data
  let diff = 0
  let total = 0
  for (let i = 0; i < da.length; i += 32) {
    total++
    const d =
      Math.abs(da[i] - db[i]) +
      Math.abs(da[i + 1] - db[i + 1]) +
      Math.abs(da[i + 2] - db[i + 2])
    if (d > 60) diff++
  }
  return diff / Math.max(1, total)
}

function findExactTarget(w: number, h: number): { name: string; width: number; height: number; dpr: number } | null {
  // macOS 缩放显示模式下设备像素比可能是分数（如 2.25），不能只认 1/2/3 的整数倍。
  // 只要宽高各自与某个标准档位等比例（比例一致且在合理范围），就认定帧=完整窗口内容。
  // 注意：三个档位的宽高比彼此只差约 2%，全部落在容差带内，必须取「偏差最小」的
  // 档位而不是第一个命中的——否则边距差 1px 就会让命中的档位跳变，scale 整体飞走。
  let best: { name: string; width: number; height: number; dpr: number } | null = null
  let bestDev = Number.POSITIVE_INFINITY
  for (const t of BASE_TARGETS) {
    const dx = w / t.width
    const dy = h / t.height
    if (dx < 0.8 || dx > 3.5) continue
    const dev = Math.abs(dx - dy) / dx
    if (dev > 0.02) continue
    if (dev < bestDev) {
      bestDev = dev
      best = { name: t.name, width: t.width, height: t.height, dpr: dx }
    }
  }
  return best
}

/** 阴影兜底：在帧内找一个能放下的最大标准内容尺寸（面积最大者优先，宽高已乘 dpr）。 */
function findBestFit(w: number, h: number): { name: string; width: number; height: number; dpr: number } | null {
  let best: { name: string; width: number; height: number; dpr: number } | null = null
  let bestArea = 0
  for (const dpr of [1, 2, 3]) {
    for (const t of BASE_TARGETS) {
      const width = t.width * dpr
      const height = t.height * dpr
      if (width <= w && height <= h) {
        const area = width * height
        if (area > bestArea) {
          bestArea = area
          best = { name: t.name, width, height, dpr }
        }
      }
    }
  }
  return best
}

/**
 * 检测捕获帧里窗口内容的真实边界。
 * macOS 的 desktopCapturer 抓窗口会把窗口阴影一起抓进来（画面四周有透明/深色边），
 * 不裁掉的话所有 OCR 裁剪坐标都会错位。阴影是渐变的，必须只认「完全不透明」的像素，
 * 否则会把半透明阴影也算进内容导致裁剪不足。
 */
function detectContentBounds(video: HTMLVideoElement): CropRect | null {
  const w = video.videoWidth
  const h = video.videoHeight
  if (!w || !h) return null
  const canvas = document.createElement('canvas')
  canvas.width = w
  canvas.height = h
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return null
  ctx.drawImage(video, 0, 0)
  let data: Uint8ClampedArray
  try {
    data = ctx.getImageData(0, 0, w, h).data
  } catch {
    return null
  }

  let minX = w
  let minY = h
  let maxX = -1
  let maxY = -1
  for (let y = 0; y < h; y += 2) {
    for (let x = 0; x < w; x += 2) {
      if (data[(y * w + x) * 4 + 3] > 200) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX >= 0) {
    const bounds: CropRect = {
      left: minX,
      top: minY,
      right: w - 1 - maxX,
      bottom: h - 1 - maxY,
    }
    const area = (maxX - minX + 1) * (maxY - minY + 1)
    if (area < 0.95 * w * h && (bounds.left || bounds.top || bounds.right || bounds.bottom)) {
      return bounds
    }
    return null
  }

  // 兜底：阴影若是纯色边（不透明），按边缘行/列的像素方差裁
  const uniform = (side: 'top' | 'bottom' | 'left' | 'right', limit: number): number => {
    let count = 0
    const sampleRow = (y: number): boolean => {
      let min = [255, 255, 255]
      let max = [0, 0, 0]
      for (let x = 0; x < w; x += 4) {
        for (let c = 0; c < 3; c++) {
          const v = data[(y * w + x) * 4 + c]
          if (v < min[c]) min[c] = v
          if (v > max[c]) max[c] = v
        }
      }
      return max.every((v, c) => v - min[c] <= 10)
    }
    const sampleCol = (x: number): boolean => {
      let min = [255, 255, 255]
      let max = [0, 0, 0]
      for (let y = 0; y < h; y += 4) {
        for (let c = 0; c < 3; c++) {
          const v = data[(y * w + x) * 4 + c]
          if (v < min[c]) min[c] = v
          if (v > max[c]) max[c] = v
        }
      }
      return max.every((v, c) => v - min[c] <= 10)
    }
    if (side === 'top') {
      while (count < limit && sampleRow(count)) count++
    } else if (side === 'bottom') {
      while (count < limit && sampleRow(h - 1 - count)) count++
    } else if (side === 'left') {
      while (count < limit && sampleCol(count)) count++
    } else {
      while (count < limit && sampleCol(w - 1 - count)) count++
    }
    return count
  }
  const left = uniform('left', Math.floor(w * 0.25))
  const right = uniform('right', Math.floor(w * 0.25))
  const top = uniform('top', Math.floor(h * 0.25))
  const bottom = uniform('bottom', Math.floor(h * 0.25))
  if (left + right + top + bottom < Math.min(w, h) * 0.02) return null
  return { left, top, right, bottom }
}

export default function MonitorCard({ monitor, typeInfo }: { monitor: Monitor; typeInfo?: ActivityType }) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const busyRef = useRef(false)
  const baseRef = useRef({ width: 1036, height: 830 })
  const scaleRef = useRef(1)
  const originRef = useRef({ x: 0, y: 0 })
  const minScoreRef = useRef(5)
  const autoClickRef = useRef(true)
  const intervalRef = useRef(300)
  const debugRef = useRef(false)
  const answeredRef = useRef<HTMLCanvasElement | null>(null)
  const previewRef = useRef<HTMLCanvasElement>(null)
  const featurePreviewRef = useRef<HTMLCanvasElement>(null)
  const feature2PreviewRef = useRef<HTMLCanvasElement>(null)

  /** 调试模式下把裁剪图按真实像素画到预览 canvas 上，并记录实际尺寸。 */
  const drawDebug = useCallback(
    (
      canvasRef: React.RefObject<HTMLCanvasElement | null>,
      crop: HTMLCanvasElement | null,
      key: 'feature' | 'feature2' | 'question',
    ) => {
      if (!debugRef.current || !canvasRef.current || !crop) return
      const pv = canvasRef.current
      pv.width = crop.width
      pv.height = crop.height
      pv.getContext('2d')?.drawImage(crop, 0, 0)
      const label = `${crop.width}×${crop.height}`
      setDebugSizes((prev) => (prev[key] === label ? prev : { ...prev, [key]: label }))
    },
    [],
  )
  const [highlight, setHighlight] = useState<Rect | null>(null)
  const [debug, setDebug] = useState(false)
  const [debugSizes, setDebugSizes] = useState<{ feature: string; feature2: string; question: string }>({
    feature: '',
    feature2: '',
    question: '',
  })
  const [showCalibration, setShowCalibration] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const [dragMode, setDragMode] = useState(false)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null)
  const [dragRect, setDragRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)

  /** 视频显示区与物理像素帧的换算（objectFit: contain 有留白时需补偿）。 */
  function videoBox() {
    const video = videoRef.current
    const el = containerRef.current
    if (!video || !el || !video.videoWidth) return null
    const box = el.getBoundingClientRect()
    const scale = Math.min(box.width / video.videoWidth, box.height / video.videoHeight)
    const offX = (box.width - video.videoWidth * scale) / 2
    const offY = (box.height - video.videoHeight * scale) / 2
    return { box, scale, offX, offY, vw: video.videoWidth, vh: video.videoHeight }
  }

  const onDragDown = (e: React.MouseEvent) => {
    const m = videoBox()
    if (!m) return
    const x = e.clientX - m.box.left
    const y = e.clientY - m.box.top
    dragStartRef.current = { x, y }
    setDragRect({ x0: x, y0: y, x1: x, y1: y })
  }

  const onDragMove = (e: React.MouseEvent) => {
    if (!dragStartRef.current) return
    const m = videoBox()
    if (!m) return
    const x = e.clientX - m.box.left
    const y = e.clientY - m.box.top
    setDragRect((r) => (r ? { ...r, x1: x, y1: y } : r))
  }

  const onDragUp = () => {
    const start = dragStartRef.current
    dragStartRef.current = null
    const rect = dragRect
    setDragRect(null)
    const m = videoBox()
    if (!start || !rect || !m) return
    const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))
    const px0 = clamp((Math.min(rect.x0, rect.x1) - m.offX) / m.scale, 0, m.vw)
    const py0 = clamp((Math.min(rect.y0, rect.y1) - m.offY) / m.scale, 0, m.vh)
    const px1 = clamp((Math.max(rect.x0, rect.x1) - m.offX) / m.scale, 0, m.vw)
    const py1 = clamp((Math.max(rect.y0, rect.y1) - m.offY) / m.scale, 0, m.vh)
    if (px1 - px0 < 40 || py1 - py0 < 40) {
      notify('选区太小，请框住整个游戏窗口内容', 'err')
      return
    }
    const left = Math.round(px0)
    const top = Math.round(py0)
    const crop: CropRect = {
      left,
      top,
      right: Math.round(m.vw - px1),
      bottom: Math.round(m.vh - py1),
    }
    updateConfig(monitor.id, { crop })
    notify(`已应用边距 L${crop.left}/T${crop.top}/R${crop.right}/B${crop.bottom}`)
  }

  /** 已应用边距在画面上的显示框（虚线预览）。 */
  const appliedBounds = (() => {
    const m = videoBox()
    if (!m || cropIsZero(monitor.crop) || !monitor.runtime.videoWidth) return null
    const c = monitor.crop as CropRect
    return {
      left: m.offX + c.left * m.scale,
      top: m.offY + c.top * m.scale,
      width: Math.max(0, (m.vw - c.left - c.right) * m.scale),
      height: Math.max(0, (m.vh - c.top - c.bottom) * m.scale),
    }
  })()

  const status = STATUS[monitor.runtime.status] ?? STATUS.idle
  const StatusIcon = status.icon

  useEffect(() => {
    void api.settings.getAll().then((settings) => {
      minScoreRef.current = settings.minScore
      intervalRef.current = settings.captureInterval
      autoClickRef.current = settings.autoClick
    })
  }, [])

  useEffect(() => {
    debugRef.current = debug
    if (!debug) previewRef.current?.getContext('2d')?.clearRect(0, 0, 9999, 9999)
  }, [debug])

  const tick = useCallback(async () => {
    if (busyRef.current || !typeInfo) return
    const current = getMonitor(monitor.id)
    if (!current || !current.enabled) return
    const video = videoRef.current
    if (!video || video.readyState < 2 || video.videoWidth === 0) return
    busyRef.current = true
    try {
      const scale = scaleRef.current
      const base = baseRef.current
      const origin = originRef.current
      let config = typeInfo
      let questionType = '0'
      console.info(`[koki] tick ${current.sourceName} scale=${scale.toFixed(2)} origin=${origin.x},${origin.y}`)

      // 第一步：界面特征判定，决定当前是不是答题界面 / 是哪一套版式
      if (config.featureAreaPos) {
        const feature = cropCanvas(video, scaledRect(availableRect(config, base), config.featureAreaPos, scale), origin)
        if (!feature) return
        drawDebug(featurePreviewRef, feature, 'feature')
        const form = new FormData()
        form.append('file', await toBlob(feature))
        form.append('type', String(typeInfo.id))
        const baseUrl = await api.backend.baseUrl()
        const first = await fetch(`${baseUrl}/feature`, { method: 'POST', body: form }).then((r) => r.json())
        let matched = Boolean(first.data)
        console.info(`[koki] 特征判定 #1 matched=${matched}`)

        if (!matched && config.anotherType) {
          const other = config.anotherType as ActivityType
          const feature2 = cropCanvas(
            video,
            scaledRect(availableRect(other, base), config.featureAreaPos, scale),
            origin,
          )
          if (feature2) {
            drawDebug(feature2PreviewRef, feature2, 'feature2')
            const form2 = new FormData()
            form2.append('file', await toBlob(feature2))
            form2.append('type', String(typeInfo.id))
            form2.append('questionType', '1')
            const second = await fetch(`${baseUrl}/feature`, { method: 'POST', body: form2 }).then((r) => r.json())
            matched = Boolean(second.data)
            console.info(`[koki] 特征判定 #2 matched=${matched}`)
            if (matched) questionType = '1'
          }
        }
        if (!matched) {
          updateRuntime(monitor.id, { status: 'watching', error: '' })
          return
        }
        if (questionType === '1' && config.anotherType) config = config.anotherType as ActivityType
      }

      // 第二步：题干 OCR + 题库检索
      const available = availableRect(config, base)
      const question = cropCanvas(video, scaledRect(available, config.questionAreaPos, scale), origin)
      if (!question) return
      drawDebug(previewRef, question, 'question')

      // 同题去抖：已找到答案且题干画面没变 → 用户还没点下一题，跳过整条识别/点击流程
      if (answeredRef.current) {
        const changed = diffRatio(answeredRef.current, question) > QUESTION_SAME_THRESHOLD
        if (!changed) {
          updateRuntime(monitor.id, { status: 'answered', error: '' })
          return
        }
        answeredRef.current = null
      }

      const questionForm = new FormData()
      questionForm.append('file', await toBlob(question))
      questionForm.append('type', String(typeInfo.id))
      const baseUrl = await api.backend.baseUrl()
      const found = await fetch(`${baseUrl}/answer/find`, { method: 'POST', body: questionForm }).then((r) => r.json())
      const answers = (found.result ?? []) as AnswerItem[]
      const text = found.data?.text ?? ''
      console.info(`[koki] 题干 OCR="${text}" 命中=${answers.length}`)
      updateRuntime(monitor.id, { answers, ocrText: text, status: 'question', error: '' })

      const top = answers[0]
      if (!top || top.score < minScoreRef.current) {
        updateRuntime(monitor.id, { status: 'watching' })
        setHighlight(null)
        return
      }

      // 第三步：选项 OCR → 匹配正确答案 → 高亮 / 自动点击
      const answerForm = new FormData()
      for (const area of config.answerAreas) {
        const cropped = cropCanvas(video, scaledRect(available, area, scale), origin)
        if (cropped) answerForm.append('file', await toBlob(cropped))
      }
      answerForm.append('answer', top.answer)
      answerForm.append('question', top.question)
      answerForm.append('typeId', String(typeInfo.id))
      answerForm.append('offsetX', String(current.offsetX))
      answerForm.append('offsetY', String(current.offsetY))
      answerForm.append('autoClick', String(current.autoClick && autoClickRef.current))
      const parsed = await fetch(`${baseUrl}/answer/parse`, { method: 'POST', body: answerForm }).then((r) => r.json())
      const index = parsed.data

      if (typeof index === 'number' && index >= 0) {
        const area = config.answerAreas[index]
        // 高亮框换算：逻辑坐标 →(×内容缩放)→ 物理帧坐标(含裁剪边距 origin)
        // →(×显示缩放+留白偏移)→ 页面像素。objectFit: contain 有留白时不能直接用元素宽度。
        const m = videoBox()
        if (m) {
          const phys = scaledRect(available, area, scale)
          setHighlight({
            left: m.offX + (origin.x + phys.left) * m.scale,
            top: m.offY + (origin.y + phys.top) * m.scale,
            width: phys.width * m.scale,
            height: phys.height * m.scale,
          })
        }
        updateRuntime(monitor.id, {
          status: 'answered',
          selectedIndex: index,
          lastAnswer: top.answer,
          frames: current.runtime.frames + 1,
          lastAt: Date.now(),
        })
        // 记住本题的题干画面：题目不变就不再重复识别与点击
        answeredRef.current = question
      } else {
        setHighlight(null)
        updateRuntime(monitor.id, { status: 'watching' })
      }
    } catch (error) {
      console.error('[koki] tick 失败', error)
      updateRuntime(monitor.id, {
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      busyRef.current = false
    }
  }, [monitor.id, typeInfo])

  useEffect(() => {
    let cancelled = false
    async function setup() {
      if (isPreview) {
        updateRuntime(monitor.id, {
          status: 'watching',
          videoWidth: 1036,
          videoHeight: 830,
          dpiName: 'large',
          captureScale: 1,
          error: '预览模式：不会真正捕获窗口',
        })
        return
      }
      try {
        const constraints = {
          audio: false,
          video: {
            mandatory: {
              chromeMediaSource: 'desktop',
              chromeMediaSourceId: monitor.sourceId,
              maxWidth: 4096,
              maxHeight: 2160,
            },
          },
        }
        const stream = await navigator.mediaDevices.getUserMedia(constraints as unknown as MediaStreamConstraints)
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop())
          return
        }
        streamRef.current = stream
        const video = videoRef.current
        if (!video) return
        video.srcObject = stream
        video.muted = true
        await video.play()
        if (video.videoWidth === 0) {
          await new Promise<void>((resolve) => {
            video.onloadedmetadata = () => resolve()
          })
        }
        if (cancelled) return

        const vw = video.videoWidth
        const vh = video.videoHeight
        // 内容边距：手动校准优先 → alpha 自动检测 → 帧尺寸精确匹配档位 → 按档位居中裁剪兜底
        const live = getMonitor(monitor.id)
        const manual = live?.crop
        let bounds: CropRect
        let boundsNote = ''
        if (!cropIsZero(manual)) {
          bounds = manual as CropRect
          boundsNote = '手动校准'
        } else {
          const detected = detectContentBounds(video)
          if (detected) {
            bounds = detected
            boundsNote = '自动检测'
          } else {
            const exact = findExactTarget(vw, vh)
            if (exact) {
              bounds = ZERO_CROP
              boundsNote = '无边距'
            } else {
              const fitted = findBestFit(vw, vh)
              if (fitted) {
                const left = Math.max(0, Math.round((vw - fitted.width) / 2))
                const top = Math.max(0, Math.round((vh - fitted.height) / 2))
                bounds = {
                  left,
                  top,
                  right: Math.max(0, vw - fitted.width - left),
                  bottom: Math.max(0, vh - fitted.height - top),
                }
                boundsNote = `按档位 ${fitted.name}×${fitted.dpr} 居中裁剪（阴影兜底）`
              } else {
                bounds = ZERO_CROP
                boundsNote = '无边距'
              }
            }
          }
        }
        const effW = Math.max(1, vw - bounds.left - bounds.right)
        const effH = Math.max(1, vh - bounds.top - bounds.bottom)
        originRef.current = { x: bounds.left, y: bounds.top }

        let best = BASE_TARGETS[0]
        let bestDistance = Number.POSITIVE_INFINITY
        const exact = findExactTarget(effW, effH)
        if (exact) {
          best = { name: exact.name, width: exact.width, height: exact.height }
          bestDistance = 0
        } else {
          for (const dpr of [1, 2, 3]) {
            for (const target of BASE_TARGETS) {
              const distance = Math.abs(effW - target.width * dpr) + Math.abs(effH - target.height * dpr)
              if (distance < bestDistance) {
                bestDistance = distance
                best = target
              }
            }
          }
        }
        baseRef.current = { width: best.width, height: best.height }
        scaleRef.current = effW / best.width
        const ratioDev = Math.abs(effW / best.width - effH / best.height) / (effW / best.width)
        const warn =
          bestDistance > 16
            ? `窗口内容 ${effW}×${effH} 与标准档位不符，按 ${best.name} 近似识别`
            : ''
        const note = boundsNote === '无边距' ? '' : `已裁剪边距 L${bounds.left}/T${bounds.top}/R${bounds.right}/B${bounds.bottom}（${boundsNote}）`
        console.info(`[koki] 捕获 ${vw}×${vh}，内容 ${effW}×${effH}，档位 ${best.name} ×${scaleRef.current.toFixed(2)}（宽高比偏差 ${(ratioDev * 100).toFixed(2)}%）${note}`)
        updateRuntime(monitor.id, {
          status: 'watching',
          videoWidth: vw,
          videoHeight: vh,
          dpiName: best.name,
          captureScale: scaleRef.current,
          error: warn || note,
        })
        if (timerRef.current === null) {
          timerRef.current = window.setInterval(() => void tick(), intervalRef.current)
        }
      } catch (error) {
        updateRuntime(monitor.id, {
          status: 'error',
          error: `无法捕获窗口：${error instanceof Error ? error.message : String(error)}`,
        })
      }
    }
    void setup()
    return () => {
      cancelled = true
      if (timerRef.current !== null) {
        window.clearInterval(timerRef.current)
        timerRef.current = null
      }
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
    }
  }, [monitor.id, monitor.sourceId, monitor.crop, tick])

  useEffect(() => {
    if (!monitor.enabled && monitor.runtime.status !== 'paused') {
      answeredRef.current = null
      updateRuntime(monitor.id, { status: 'paused' })
    }
    if (monitor.enabled && monitor.runtime.status === 'paused') updateRuntime(monitor.id, { status: 'watching' })
  }, [monitor.enabled, monitor.runtime.status, monitor.id])

  const cropFields: { key: keyof CropRect; label: string }[] = [
    { key: 'left', label: '左' },
    { key: 'top', label: '上' },
    { key: 'right', label: '右' },
    { key: 'bottom', label: '下' },
  ]

  return (
    <div className="surface w-full overflow-hidden rounded-xl border border-border/70">
      <div className="flex items-center justify-between gap-2 border-b border-border/40 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <ScanSearch className="size-3.5" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-medium" title={monitor.sourceName}>
              {monitor.sourceName}
            </p>
            <p className="text-[10px] text-muted-foreground">
              {typeInfo?.title} · {monitor.runtime.dpiName || '检测中'}
              {monitor.runtime.captureScale > 1 ? ` ×${monitor.runtime.captureScale.toFixed(1)}` : ''}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span
            className={cn(
              'flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium',
              status.cls,
            )}
          >
            <StatusIcon className={cn('size-3', status.icon === Loader2 && monitor.runtime.status === 'idle' && 'animate-spin')} />
            {status.label}
          </span>
          <button
            className={cn(
              'rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
              debug && 'bg-accent text-foreground',
            )}
            title="调试：显示题干裁剪预览与识别日志"
            onClick={() => setDebug((v) => !v)}
          >
            <Bug className="size-3.5" />
          </button>
          <button
            className={cn(
              'rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
              showCalibration && 'bg-accent text-foreground',
            )}
            title="校准捕获区域边距（画面带黑边/阴影时使用）"
            onClick={() => setShowCalibration((v) => !v)}
          >
            <SlidersHorizontal className="size-3.5" />
          </button>
          <button
            className={cn(
              'rounded-md p-1.5 transition-colors',
              monitor.autoClick
                ? 'bg-primary/15 text-primary hover:bg-primary/25'
                : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
            title={monitor.autoClick ? '自动点击：开（点击关闭）' : '自动点击：关'}
            onClick={() => updateConfig(monitor.id, { autoClick: !monitor.autoClick })}
          >
            <MousePointerClick className="size-3.5" />
          </button>
          <button
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title={monitor.enabled ? '暂停监视' : '继续监视'}
            onClick={() => updateConfig(monitor.id, { enabled: !monitor.enabled })}
          >
            {monitor.enabled ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </button>
          <button
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title="激活该游戏窗口"
            onClick={() => {
              void api.window.focus(monitor.sourceName).then((ok) =>
                notify(ok ? '已尝试激活窗口' : '当前系统不支持自动激活', ok ? 'ok' : 'err'),
              )
            }}
          >
            <Crosshair className="size-3.5" />
          </button>
          <button
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
            title="移除监视器"
            onClick={() => {
              removeMonitor(monitor.id)
              notify('已移除监视器')
            }}
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
      </div>

      <div className="p-3">
        <div ref={containerRef} className="relative overflow-hidden rounded-lg bg-black/50">
          <video
            ref={videoRef}
            muted
            playsInline
            className="block max-h-[190px] w-full bg-black"
            style={{ objectFit: 'contain' }}
          />
          {appliedBounds && showCalibration && (
            <div
              className="pointer-events-none absolute border-2 border-dashed border-sky-400/80"
              style={appliedBounds}
            />
          )}
          {dragMode && (
            <div
              className="absolute inset-0 z-10 cursor-crosshair"
              onMouseDown={onDragDown}
              onMouseMove={onDragMove}
              onMouseUp={onDragUp}
              onMouseLeave={onDragUp}
              title="按住拖拽，框住游戏窗口内容"
            >
              {dragRect && (
                <div
                  className="pointer-events-none absolute border-2 border-emerald-400 bg-emerald-400/10"
                  style={{
                    left: Math.min(dragRect.x0, dragRect.x1),
                    top: Math.min(dragRect.y0, dragRect.y1),
                    width: Math.abs(dragRect.x1 - dragRect.x0),
                    height: Math.abs(dragRect.y1 - dragRect.y0),
                  }}
                />
              )}
            </div>
          )}
          {highlight && (
            <div
              className="pointer-events-none absolute border-[3px] border-red-500 shadow-[0_0_12px] shadow-red-500/70"
              style={{
                left: highlight.left,
                top: highlight.top,
                width: highlight.width,
                height: highlight.height,
              }}
            />
          )}
          {monitor.runtime.error && (
            <div className="absolute bottom-1.5 left-1.5 right-1.5 truncate rounded bg-black/70 px-2 py-1 text-[10px] text-amber-300">
              {monitor.runtime.error}
            </div>
          )}
        </div>

        {showCalibration && (
          <div className="mt-2 space-y-1.5 rounded-lg border border-border/50 bg-background/30 p-2">
            <p className="text-[10px] leading-tight text-muted-foreground">
              捕获画面 {monitor.runtime.videoWidth}×{monitor.runtime.videoHeight}
              。macOS 抓窗口会把阴影一起抓进来，若识别偏移：点「框选内容区域」在画面上拖拽框住游戏窗口（最精确），
              或直接填边距（物理像素）；全 0 时自动检测。
            </p>
            <div className="flex items-center justify-between gap-2">
              <button
                className={cn(
                  'rounded-md border border-border/60 px-2 py-1 text-[10px] transition-colors',
                  dragMode ? 'bg-emerald-500/15 text-emerald-300' : 'text-muted-foreground hover:bg-accent',
                )}
                onClick={() => {
                  setDragMode((v) => !v)
                  setDragRect(null)
                }}
              >
                {dragMode ? '取消框选' : '框选内容区域'}
              </button>
              <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
                {cropFields.map(({ key, label }) => (
                  <label key={key} className="flex items-center gap-1">
                    {label}
                    <input
                      type="number"
                      value={monitor.crop?.[key] ?? 0}
                      onChange={(event) =>
                        updateConfig(monitor.id, {
                          crop: { ...ZERO_CROP, ...monitor.crop, [key]: Number(event.target.value) || 0 },
                        })
                      }
                      className="h-6 w-14 rounded border border-border/60 bg-background/50 px-1 text-center text-[10px] tabular-nums"
                    />
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}

        {debug && (
          <div className="mt-2 space-y-2 rounded-lg border border-border/50 bg-background/30 p-2">
            <div>
              <p className="text-[10px] text-muted-foreground">
                特征区域裁剪（发给 /feature 的图，真实尺寸 {debugSizes.feature || '…'}）
              </p>
              <div className="mt-1 max-h-40 overflow-auto rounded bg-black/60">
                <canvas ref={featurePreviewRef} className="block" />
              </div>
            </div>
            <div>
              <p className="text-[10px] text-muted-foreground">
                特征区域 #2（第二版式，实际尺寸 {debugSizes.feature2 || '—'}）
              </p>
              <div className="mt-1 max-h-40 overflow-auto rounded bg-black/60">
                <canvas ref={feature2PreviewRef} className="block" />
              </div>
            </div>
            <div>
              <p className="text-[10px] text-muted-foreground">
                题干区域裁剪（发给 /answer/find 的图，真实尺寸 {debugSizes.question || '…'}）
              </p>
              <div className="mt-1 max-h-40 overflow-auto rounded bg-black/60">
                <canvas ref={previewRef} className="block" />
              </div>
            </div>
            <p className="text-[10px] leading-tight text-muted-foreground">
              每次识别过程会在开发者工具控制台输出 [koki] 日志（Cmd+Option+I 查看）。
            </p>
          </div>
        )}

        <div className="mt-2.5 flex items-center gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="shrink-0 text-[10px] text-muted-foreground">题干</span>
            <span className="truncate text-[11px] text-foreground" title={monitor.runtime.ocrText}>
              {monitor.runtime.ocrText || '—'}
            </span>
          </div>
          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
            命中 {monitor.runtime.frames} 次
          </span>
        </div>

        <div className="mt-2 min-h-[52px] space-y-1 rounded-lg border border-border/50 bg-background/30 p-2">
          {monitor.runtime.answers.length === 0 ? (
            <p className="py-2 text-center text-[10px] text-muted-foreground">等待识别题目…</p>
          ) : (
            monitor.runtime.answers.slice(0, 3).map((answer, index) => (
              <div
                key={`${answer.id}-${index}`}
                className={cn(
                  'flex items-center gap-2 rounded px-1.5 py-1 text-[10px]',
                  monitor.runtime.selectedIndex === index ? 'bg-emerald-500/12 text-emerald-300' : 'text-muted-foreground',
                )}
              >
                <span className="w-8 shrink-0 tabular-nums text-muted-foreground">{answer.score.toFixed(1)}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-foreground" title={answer.answer}>
                    {answer.answer}
                  </span>
                  <span className="block truncate text-[9px] text-muted-foreground" title={answer.question}>
                    {answer.question}
                  </span>
                </span>
              </div>
            ))
          )}
        </div>

        {monitor.autoClick && (
          <div className="mt-2.5 flex items-center justify-end gap-2">
            <span className="text-[10px] text-emerald-300/90">自动点击已开启</span>
            <div className="flex items-center gap-1.5 text-[10px] text-muted-foreground">
              <span>点击偏移</span>
              <input
                type="number"
                value={monitor.offsetX}
                onChange={(event) => updateConfig(monitor.id, { offsetX: Number(event.target.value) })}
                className="h-6 w-12 rounded border border-border/60 bg-background/50 px-1 text-center text-[10px] tabular-nums"
                title="X 偏移（像素）"
              />
              <input
                type="number"
                value={monitor.offsetY}
                onChange={(event) => updateConfig(monitor.id, { offsetY: Number(event.target.value) })}
                className="h-6 w-12 rounded border border-border/60 bg-background/50 px-1 text-center text-[10px] tabular-nums"
                title="Y 偏移（像素）"
              />
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
