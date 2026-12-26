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
  SlidersHorizontal,
  Music2,
  Plus,
  Square,
  Volume2,
  RotateCcw,
  Upload,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import type {
  BgmAudio,
  BgmAudioOutputConfig,
  BgmMatchMode,
  BgmMonitor,
  BgmMonitorStatus,
  Rect,
} from '../../shared/types'
import { api, isPreview } from '../api'
import { syncAudioMute } from '../lib/audio-output'
import {
  addBgmRule,
  addBgmAudios,
  getBgmMonitor,
  removeBgmMonitor,
  removeBgmRule,
  updateBgmConfig,
  updateBgmRuntime,
  updateBgmRule,
} from '../store/bgm'
import { notify } from '../toast'

const STATUS: Record<BgmMonitorStatus, { label: string; cls: string; icon: typeof Play }> = {
  idle: { label: '待机', cls: 'bg-muted text-muted-foreground', icon: Loader2 },
  watching: { label: '监视中', cls: 'bg-primary/10 text-primary', icon: ScanSearch },
  matched: { label: '已命中', cls: 'bg-emerald-500/10 text-emerald-400', icon: CircleCheck },
  error: { label: '异常', cls: 'bg-destructive/10 text-destructive', icon: CircleAlert },
  paused: { label: '已暂停', cls: 'bg-muted text-muted-foreground', icon: Pause },
}

const MATCH_MODES: { value: BgmMatchMode; label: string }[] = [
  { value: 'contains', label: '包含' },
  { value: 'exact', label: '完全相同' },
  { value: 'regex', label: '正则' },
]

const AREA_FIELDS: { key: keyof Rect; label: string }[] = [
  { key: 'left', label: 'X' },
  { key: 'top', label: 'Y' },
  { key: 'width', label: '宽' },
  { key: 'height', label: '高' },
]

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

function matchText(text: string, keyword: string, mode: BgmMatchMode): boolean {
  if (!keyword) return false
  if (mode === 'exact') return text.trim() === keyword.trim()
  if (mode === 'regex') {
    try {
      return new RegExp(keyword).test(text)
    } catch {
      return false
    }
  }
  return text.includes(keyword)
}

export default function BgmMonitorCard({
  monitor,
  audios,
  audioOutput,
  audioMuted,
}: {
  monitor: BgmMonitor
  audios: BgmAudio[]
  audioOutput: BgmAudioOutputConfig
  audioMuted: boolean
}) {
  const audioOutputRef = useRef(audioOutput)
  audioOutputRef.current = audioOutput
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const timerRef = useRef<number | null>(null)
  const busyRef = useRef(false)
  const audioRef = useRef<HTMLAudioElement>(null)
  const audioCacheRef = useRef<Map<string, string>>(new Map())
  const containerRef = useRef<HTMLDivElement>(null)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null)
  const [dragRect, setDragRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [dragMode, setDragMode] = useState(false)
  const [showAreaEditor, setShowAreaEditor] = useState(false)
  const [showRules, setShowRules] = useState(true)
  const tickRef = useRef<() => Promise<void>>(async () => {})

  const status = STATUS[monitor.runtime.status] ?? STATUS.idle
  const StatusIcon = status.icon
  const audioById = new Map(audios.map((audio) => [audio.id, audio]))

  /** 视频显示区与物理像素帧的换算（objectFit: contain 有留白时补偿）。 */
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
    dragStartRef.current = { x: e.clientX - m.box.left, y: e.clientY - m.box.top }
    setDragRect({ x0: e.clientX - m.box.left, y0: e.clientY - m.box.top, x1: e.clientX - m.box.left, y1: e.clientY - m.box.top })
  }
  const onDragMove = (e: React.MouseEvent) => {
    if (!dragStartRef.current) return
    const m = videoBox()
    if (!m) return
    setDragRect((r) => (r ? { ...r, x1: e.clientX - m.box.left, y1: e.clientY - m.box.top } : r))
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
    if (px1 - px0 < 8 || py1 - py0 < 8) {
      notify('选区太小，请框住要监听的文字区域', 'err')
      return
    }
    const area: Rect = {
      left: Math.round(px0),
      top: Math.round(py0),
      width: Math.round(px1 - px0),
      height: Math.round(py1 - py0),
    }
    updateBgmConfig(monitor.id, { area })
    setDragMode(false)
    notify(`监听区域已设为 ${area.width}×${area.height}`)
  }

  /** 已应用区域在画面上的显示框。 */
  const appliedBounds = (() => {
    const m = videoBox()
    if (!m || monitor.area.width <= 0 || monitor.area.height <= 0) return null
    const a = monitor.area
    return {
      left: m.offX + a.left * m.scale,
      top: m.offY + a.top * m.scale,
      width: a.width * m.scale,
      height: a.height * m.scale,
    }
  })()

  /** 命中时先静音目标游戏音频，再播放自定义音乐；音频 data URL 按需加载并缓存。 */
  const playAudio = useCallback(
    async (ruleId: string, audioId: string, volume: number) => {
      const audio = audioById.get(audioId)
      const el = audioRef.current
      if (!audio || !el) return
      const muteResult = await syncAudioMute(monitor.id, true, audioOutput)
      const muteError = muteResult && !muteResult.ok ? muteResult.error : ''
      try {
        let dataUrl = audioCacheRef.current.get(audioId)
        if (!dataUrl) {
          dataUrl = await api.bgm.readAudio(audio)
          audioCacheRef.current.set(audioId, dataUrl)
        }
        el.src = dataUrl
        el.volume = volume
        el.loop = true
        await el.play()
        updateBgmRuntime(monitor.id, {
          status: 'matched',
          matchedRuleId: ruleId,
          currentAudioName: audio.name,
          lastAt: Date.now(),
          error: muteError ? `静音游戏音频失败：${muteError}` : '',
        })
      } catch (error) {
        void syncAudioMute(monitor.id, false, audioOutput)
        const msg = error instanceof Error ? error.message : String(error)
        updateBgmRuntime(monitor.id, { status: 'error', error: `播放失败：${msg}` })
      }
    },
    // audioById 每次渲染重建，这里依赖 audios 即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [monitor.id, audios, audioOutput],
  )

  const stopAudio = useCallback(() => {
    const el = audioRef.current
    if (el) {
      el.pause()
      el.currentTime = 0
    }
    void syncAudioMute(monitor.id, false, audioOutput)
    updateBgmRuntime(monitor.id, { currentAudioName: '', matchedRuleId: '' })
  }, [monitor.id, audioOutput])

  const [importing, setImporting] = useState(false)
  async function importAudio() {
    if (isPreview) {
      notify('预览模式下不会真正导入音频', 'err')
      return
    }
    setImporting(true)
    try {
      const imported = await api.bgm.pickAudio()
      if (imported.length > 0) {
        addBgmAudios(imported)
        notify(`已导入 ${imported.length} 首音乐`)
      }
    } catch (error) {
      notify(String(error), 'err')
    } finally {
      setImporting(false)
    }
  }

  const tick = useCallback(async () => {
    if (busyRef.current) return
    const current = getBgmMonitor(monitor.id)
    if (!current || !current.enabled) return
    const video = videoRef.current
    if (!video || video.readyState < 2 || video.videoWidth === 0) return
    busyRef.current = true
    try {
      const area =
        current.area.width > 0 && current.area.height > 0
          ? current.area
          : { left: 0, top: 0, width: video.videoWidth, height: video.videoHeight }
      const crop = cropCanvas(video, area, { x: 0, y: 0 })
      if (!crop) return

      const form = new FormData()
      form.append('file', await toBlob(crop))
      form.append('optimize', String(current.optimize))
      const baseUrl = await api.backend.baseUrl()
      const res = await fetch(`${baseUrl}/ocr/recognize`, { method: 'POST', body: form }).then((r) => r.json())
      if (res.code !== 0) throw new Error(res.message || 'OCR 失败')
      const text = String(res.data?.text ?? '')
      updateBgmRuntime(monitor.id, {
        ocrText: text,
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight,
        error: '',
        lastAt: Date.now(),
      })

      const handleMiss = () => {
        if (audioOutput.enabled && audioOutput.restoreOnMiss) {
          if (current.runtime.currentAudioName || current.runtime.matchedRuleId) stopAudio()
          else void syncAudioMute(monitor.id, false, audioOutput)
        }
        updateBgmRuntime(monitor.id, { status: 'watching' })
      }

      if (!text) {
        handleMiss()
        return
      }

      const hit = current.rules.find(
        (rule) => rule.enabled && rule.audioId && matchText(text, rule.keyword, rule.matchMode),
      )
      if (!hit) {
        handleMiss()
        return
      }

      // 去重：同一规则持续命中时不重复从头播放
      if (current.debounce && current.runtime.matchedRuleId === hit.id) {
        updateBgmRuntime(monitor.id, { status: 'matched' })
        return
      }
      await playAudio(hit.id, hit.audioId, current.volume)
    } catch (error) {
      console.error('[bgm] tick 失败', error)
      updateBgmRuntime(monitor.id, {
        status: 'error',
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      busyRef.current = false
    }
  }, [monitor.id, playAudio, audioOutput, stopAudio])

  // 用 ref 持有最新 tick：轮询定时器只依赖 sourceId/interval，不因音频库变化重复捕获窗口
  tickRef.current = tick

  useEffect(() => {
    const el = audioRef.current
    if (el) el.volume = monitor.volume
  }, [monitor.volume])

  useEffect(() => {
    let cancelled = false
    async function setup() {
      if (isPreview) {
        updateBgmRuntime(monitor.id, {
          status: 'watching',
          videoWidth: 1036,
          videoHeight: 830,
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
        updateBgmRuntime(monitor.id, {
          status: 'watching',
          videoWidth: video.videoWidth,
          videoHeight: video.videoHeight,
          error: '',
        })
        if (timerRef.current === null) {
          timerRef.current = window.setInterval(() => void tickRef.current(), getBgmMonitor(monitor.id)?.interval ?? 600)
        }
      } catch (error) {
        updateBgmRuntime(monitor.id, {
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
      audioRef.current?.pause()
      void syncAudioMute(monitor.id, false, audioOutputRef.current)
    }
  }, [monitor.id, monitor.sourceId, monitor.interval])

  useEffect(() => {
    if (!monitor.enabled && monitor.runtime.status !== 'paused') {
      audioRef.current?.pause()
      void syncAudioMute(monitor.id, false, audioOutputRef.current)
      updateBgmRuntime(monitor.id, { status: 'paused', currentAudioName: '', matchedRuleId: '' })
    }
    if (monitor.enabled && monitor.runtime.status === 'paused') {
      updateBgmRuntime(monitor.id, { status: 'watching' })
    }
  }, [monitor.enabled, monitor.runtime.status, monitor.id])

  return (
    <div className="surface w-full overflow-hidden rounded-xl border border-border/70">
      <audio ref={audioRef} />
      {/* 头部 */}
      <div className="flex items-center justify-between gap-2 border-b border-border/40 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Music2 className="size-3.5" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-xs font-medium" title={monitor.sourceName}>
              {monitor.sourceName}
            </p>
            <p className="text-[10px] text-muted-foreground">
              {monitor.area.width > 0 ? `监听区 ${monitor.area.width}×${monitor.area.height}` : '点击「调整区域」框选'}
              {' · '}{monitor.interval}ms
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <span className={cn('flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium', status.cls)}>
            <StatusIcon className={cn('size-3', status.icon === Loader2 && monitor.runtime.status === 'idle' && 'animate-spin')} />
            {status.label}
          </span>
          <button
            className={cn(
              'rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
              showAreaEditor && 'bg-accent text-foreground',
            )}
            title="调整监听区域"
            onClick={() => setShowAreaEditor((v) => !v)}
          >
            <SlidersHorizontal className="size-3.5" />
          </button>
          <button
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
            title="移除此监听器"
            onClick={() => {
              stopAudio()
              removeBgmMonitor(monitor.id)
              notify('已移除监听器')
            }}
          >
            <Trash2 className="size-3.5" />
          </button>
          <button
            className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title={monitor.enabled ? '暂停监听' : '继续监听'}
            onClick={() => updateBgmConfig(monitor.id, { enabled: !monitor.enabled })}
          >
            {monitor.enabled ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
          </button>
        </div>
      </div>

      <div className="p-3">
        {/* 画面预览 */}
        <div ref={containerRef} className="relative overflow-hidden rounded-lg bg-black/50">
          <video
            ref={videoRef}
            muted
            playsInline
            className="block max-h-[170px] w-full bg-black"
            style={{ objectFit: 'contain' }}
          />
          {isPreview && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[11px] text-muted-foreground">
              预览模式
            </div>
          )}
          {appliedBounds && showAreaEditor && (
            <div
              className="pointer-events-none absolute border-2 border-dashed border-emerald-400/90 bg-emerald-400/5"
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
              title="按住拖拽，框住要监听的文字区域"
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
          {monitor.runtime.error && (
            <div className="absolute bottom-1.5 left-1.5 right-1.5 truncate rounded bg-black/70 px-2 py-1 text-[10px] text-amber-300">
              {monitor.runtime.error}
            </div>
          )}
        </div>

        {/* 区域调整面板 */}
        {showAreaEditor && (
          <div className="mt-2 space-y-1.5 rounded-lg border border-border/50 bg-background/30 p-2">
            <p className="text-[10px] leading-tight text-muted-foreground">
              在画面上拖拽框住要监听的文字区域，或直接填物理像素坐标。留空/全 0 时识别整个窗口。
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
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
                {dragMode ? '取消框选' : '框选区域'}
              </button>
              <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                {AREA_FIELDS.map(({ key, label }) => (
                  <label key={key} className="flex items-center gap-1">
                    {label}
                    <input
                      type="number"
                      value={monitor.area[key] ?? 0}
                      onChange={(event) =>
                        updateBgmConfig(monitor.id, {
                          area: { ...monitor.area, [key]: Number(event.target.value) || 0 },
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

        {/* 识别结果 + 当前播放 */}
        <div className="mt-2.5 flex items-center gap-3">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <span className="shrink-0 text-[10px] text-muted-foreground">识别</span>
            <span className="truncate text-[11px] text-foreground" title={monitor.runtime.ocrText}>
              {monitor.runtime.ocrText || '—'}
            </span>
          </div>
        </div>
        <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-border/50 bg-background/30 px-2 py-1.5">
          <Volume2 className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate text-[11px] text-foreground">
            {monitor.runtime.currentAudioName ? `正在播放：${monitor.runtime.currentAudioName}` : '未播放'}
          </span>
          {audioMuted && (
            <span className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[9px] font-medium text-primary">
              游戏静音
            </span>
          )}
          {monitor.runtime.currentAudioName && (
            <button
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              title="停止播放"
              onClick={stopAudio}
            >
              <Square className="size-3" />
            </button>
          )}
        </div>

        {/* 规则列表 */}
        <div className="mt-2.5">
          <div className="mb-1.5 flex items-center justify-between">
            <button
              className="flex items-center gap-1 text-[11px] font-medium text-muted-foreground transition-colors hover:text-foreground"
              onClick={() => setShowRules((v) => !v)}
            >
              <Crosshair className="size-3.5" />
              识别规则（{monitor.rules.length}）
              <span className="text-[10px]">{showRules ? '收起' : '展开'}</span>
            </button>
            <button
              className="flex items-center gap-1 rounded-md border border-border/60 px-2 py-1 text-[10px] text-muted-foreground transition-colors hover:border-primary/60 hover:text-primary"
              onClick={() => {
                addBgmRule(monitor.id, {
                  id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                  keyword: '',
                  matchMode: 'contains',
                  audioId: audios[0]?.id ?? '',
                  enabled: true,
                })
                setShowRules(true)
              }}
            >
              <Plus className="size-3" />
              添加规则
            </button>
          </div>

          {showRules && (
            <div className="space-y-1.5">
              {audios.length === 0 && (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/8 px-2 py-1.5">
                  <span className="text-[10px] text-amber-300/90">还没有音乐，规则可先建，之后导入再绑定</span>
                  <button
                    className="flex shrink-0 items-center gap-1 rounded-md border border-amber-500/40 px-1.5 py-0.5 text-[10px] text-amber-300 transition-colors hover:bg-amber-500/15"
                    onClick={() => void importAudio()}
                    disabled={importing}
                  >
                    <Upload className={importing ? 'size-3 animate-pulse' : 'size-3'} />
                    {importing ? '导入中…' : '导入音乐'}
                  </button>
                </div>
              )}
              {monitor.rules.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border/60 px-2 py-3 text-center text-[10px] text-muted-foreground">
                  还没有规则。添加规则后，识别到指定文字即播放对应音乐。
                </p>
              ) : (
                monitor.rules.map((rule, index) => (
                  <div
                    key={rule.id}
                    className={cn(
                      'rounded-lg border p-2 transition-colors',
                      monitor.runtime.matchedRuleId === rule.id
                        ? 'border-emerald-500/40 bg-emerald-500/5'
                        : 'border-border/50 bg-background/30',
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <span className="w-4 shrink-0 text-center text-[10px] tabular-nums text-muted-foreground">
                        {index + 1}
                      </span>
                      <input
                        value={rule.keyword}
                        onChange={(event) => updateBgmRule(monitor.id, rule.id, { keyword: event.target.value })}
                        placeholder="要识别的文字 / 关键词 / 正则"
                        className="h-7 min-w-0 flex-1 rounded border border-border/60 bg-background/50 px-1.5 text-[11px] outline-none placeholder:text-muted-foreground/70 focus:border-primary/60"
                      />
                      <select
                        value={rule.matchMode}
                        onChange={(event) =>
                          updateBgmRule(monitor.id, rule.id, { matchMode: event.target.value as BgmMatchMode })
                        }
                        title="匹配方式"
                        className="h-7 rounded border border-border/60 bg-background/50 px-1 text-[10px] text-muted-foreground outline-none"
                      >
                        {MATCH_MODES.map((mode) => (
                          <option key={mode.value} value={mode.value}>{mode.label}</option>
                        ))}
                      </select>
                      <button
                        className={cn(
                          'rounded-md p-1 transition-colors',
                          rule.enabled ? 'text-emerald-400 hover:bg-emerald-500/15' : 'text-muted-foreground hover:bg-accent',
                        )}
                        title={rule.enabled ? '规则已启用（点击停用）' : '规则已停用（点击启用）'}
                        onClick={() => updateBgmRule(monitor.id, rule.id, { enabled: !rule.enabled })}
                      >
                        <CircleCheck className="size-3.5" />
                      </button>
                      <button
                        className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
                        title="删除规则"
                        onClick={() => removeBgmRule(monitor.id, rule.id)}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    </div>
                    <div className="mt-1.5 flex items-center gap-1.5 pl-5">
                      <Music2 className="size-3 shrink-0 text-muted-foreground" />
                      <select
                        value={rule.audioId}
                        onChange={(event) => updateBgmRule(monitor.id, rule.id, { audioId: event.target.value })}
                        className="h-6 min-w-0 flex-1 rounded border border-border/60 bg-background/50 px-1 text-[10px] text-muted-foreground outline-none"
                      >
                        <option value="">— 未选择音乐 —</option>
                        {audios.map((audio) => (
                          <option key={audio.id} value={audio.id}>{audio.name}</option>
                        ))}
                      </select>
                      {rule.audioId && audioById.get(rule.audioId) && (
                        <button
                          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                          title="试听"
                          onClick={() => void playAudio(rule.id, rule.audioId, monitor.volume)}
                        >
                          <Play className="size-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>
          )}
        </div>

        {/* 底部控制 */}
        <div className="mt-2.5 flex flex-wrap items-center gap-3 border-t border-border/40 pt-2">
          <label className="flex min-w-[120px] flex-1 items-center gap-1.5 text-[10px] text-muted-foreground">
            音量
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(monitor.volume * 100)}
              onChange={(event) => updateBgmConfig(monitor.id, { volume: Number(event.target.value) / 100 })}
              className="opacity-range flex-1 cursor-pointer"
            />
            <span className="w-7 text-right tabular-nums">{Math.round(monitor.volume * 100)}%</span>
          </label>
          <label className="flex items-center gap-1 text-[10px] text-muted-foreground" title="同一规则持续命中时不重复从头播放">
            <input
              type="checkbox"
              checked={monitor.debounce}
              onChange={(event) => updateBgmConfig(monitor.id, { debounce: event.target.checked })}
              className="size-3 accent-[var(--primary)]"
            />
            命中去重
          </label>
          <button
            className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title="重新识别当前区域"
            onClick={() => void tickRef.current()}
          >
            <RotateCcw className="size-3" />
            立即识别
          </button>
        </div>
      </div>
    </div>
  )
}
