/** 序列帧动画播放器：Canvas 预解码逐帧绘制，支持播放/暂停/逐帧/倍速/循环/缩放。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Pause,
  Play,
  Repeat,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import type { AtlasForm } from '../../shared/types'
import {
  availableActions,
  availableVariants,
  frameCount,
  frameUrl,
  pickAction,
  pickVariant,
} from '../lib/atlas'
import { cn } from '@/lib/utils'
import { Button } from './ui/button'

export interface AtlasPlayerProps {
  baseUrl: string
  form: AtlasForm
  /** 紧凑模式：用于四动作同屏对比 */
  compact?: boolean
  /** 外部锁定动作（紧凑模式） */
  lockedAction?: string
  /** 外部同步变体 */
  variant?: string
  onVariantChange?: (variant: string) => void
  /** 外部同步动作（主播放器） */
  action?: string
  onActionChange?: (action: string) => void
  preferredFps?: number
  className?: string
}

const SPEEDS = [0.25, 0.5, 1, 1.5, 2]
const ZOOMS = [1, 2, 3, 4]

export default function AtlasPlayer({
  baseUrl,
  form,
  compact = false,
  lockedAction,
  variant: variantProp,
  onVariantChange,
  action: actionProp,
  onActionChange,
  preferredFps = 10,
  className,
}: AtlasPlayerProps) {
  const variants = useMemo(() => availableVariants(form), [form])
  const [variantState, setVariantState] = useState(() => pickVariant(form, variantProp))
  const variant = variantProp ?? (variants.includes(variantState) ? variantState : pickVariant(form))

  const actions = useMemo(() => availableActions(form, variant), [form, variant])
  const [actionState, setActionState] = useState(() => pickAction(form, variant, actionProp))
  const action = lockedAction ?? actionProp ?? (actions.includes(actionState) ? actionState : pickAction(form, variant))

  const spec = form.variants[variant]?.[action]
  const total = frameCount(spec)

  const [images, setImages] = useState<HTMLImageElement[]>([])
  const [loading, setLoading] = useState(false)
  const [loadedCount, setLoadedCount] = useState(0)
  const [frame, setFrame] = useState(0)
  const [playing, setPlaying] = useState(true)
  const [loop, setLoop] = useState(true)
  const [speed, setSpeed] = useState(1)
  const [zoom, setZoom] = useState(1)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rafRef = useRef<number>(0)
  const lastRef = useRef<number>(0)
  const accRef = useRef<number>(0)

  const setVariant = useCallback((next: string) => {
    setVariantState(next)
    onVariantChange?.(next)
  }, [onVariantChange])

  const setAction = useCallback((next: string) => {
    setActionState(next)
    onActionChange?.(next)
  }, [onActionChange])

  // 切换形态时把外部受控值复位
  useEffect(() => {
    if (!variantProp && !variants.includes(variantState)) {
      setVariantState(pickVariant(form))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form, variants])

  // 预加载当前动作的全部帧
  useEffect(() => {
    if (!baseUrl || !spec || total === 0) {
      setImages([])
      setLoadedCount(0)
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setLoadedCount(0)
    setFrame(0)

    const list: HTMLImageElement[] = new Array(total)
    let done = 0
    for (let i = 0; i < total; i += 1) {
      const url = frameUrl(baseUrl, form, variant, action, i)
      const img = new Image()
      img.decoding = 'async'
      img.onload = img.onerror = () => {
        if (cancelled) return
        list[i] = img
        done += 1
        setLoadedCount(done)
        if (done === total) {
          setImages(list)
          setLoading(false)
        }
      }
      if (url) img.src = url
      else {
        done += 1
        setLoadedCount(done)
      }
    }
    return () => {
      cancelled = true
    }
  }, [baseUrl, form, variant, action, spec, total])

  // 播放推进
  useEffect(() => {
    if (!playing || images.length === 0 || loading) return
    const interval = 1000 / (preferredFps * speed)
    lastRef.current = performance.now()
    accRef.current = 0

    const tick = (now: number) => {
      accRef.current += now - lastRef.current
      lastRef.current = now
      if (accRef.current >= interval) {
        const steps = Math.floor(accRef.current / interval)
        accRef.current -= steps * interval
        setFrame((prev) => {
          const next = prev + steps
          if (next < images.length) return next
          if (loop) return next % images.length
          setPlaying(false)
          return images.length - 1
        })
      }
      rafRef.current = requestAnimationFrame(tick)
    }
    rafRef.current = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafRef.current)
  }, [playing, loading, images.length, preferredFps, speed, loop])

  // 绘制当前帧
  useEffect(() => {
    const canvas = canvasRef.current
    const img = images[frame]
    if (!canvas || !img || !img.complete || !img.naturalWidth) return
    const width = img.naturalWidth * zoom
    const height = img.naturalHeight * zoom
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.imageSmoothingEnabled = true
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  }, [images, frame, zoom])

  const step = useCallback((delta: number) => {
    setPlaying(false)
    if (images.length === 0) return
    setFrame((prev) => (prev + delta + images.length) % images.length)
  }, [images.length])

  const replay = useCallback(() => {
    setFrame(0)
    setPlaying(true)
  }, [])

  // 主播放器响应图谱页面的全局快捷键（空格 / 方向键 / 1~4）
  useEffect(() => {
    if (compact) return
    const onKey = (event: Event) => {
      const key = (event as CustomEvent<string>).detail
      if (key === ' ') setPlaying((v) => !v)
      else if (key === 'ArrowLeft') step(-1)
      else if (key === 'ArrowRight') step(1)
      else if (/^[1-4]$/.test(key)) {
        const target = actions[Number(key) - 1]
        if (target) setAction(target)
      }
    }
    window.addEventListener('atlas:key', onKey)
    return () => window.removeEventListener('atlas:key', onKey)
  }, [compact, actions, step, setAction])

  const current = images[frame]
  const imageSize = current?.naturalWidth
    ? `${current.naturalWidth} × ${current.naturalHeight}`
    : ''

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      {/* 舞台 */}
      <div
        className={cn(
          'relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border border-border/60',
          'atlas-stage-bg',
          compact ? 'p-2' : 'p-4',
        )}
      >
        {loading ? (
          <div className="flex flex-col items-center gap-2 text-[11px] text-muted-foreground">
            <div className="size-5 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
            <span>载入帧 {loadedCount}/{total}</span>
          </div>
        ) : images.length === 0 ? (
          <div className="text-center text-[11px] text-muted-foreground">
            <p>{!baseUrl ? '未找到帧资源目录' : '该形态暂无动画帧'}</p>
          </div>
        ) : (
          <canvas
            ref={canvasRef}
            className="max-h-full max-w-full object-contain drop-shadow-[0_6px_18px_rgba(0,0,0,0.45)]"
            style={{ imageRendering: zoom > 1 ? 'pixelated' : 'auto' }}
          />
        )}

        {!compact && images.length > 0 && (
          <div className="pointer-events-none absolute left-3 top-2.5 flex items-center gap-1.5 rounded-md bg-background/70 px-2 py-1 text-[10px] text-muted-foreground backdrop-blur-sm">
            <span>{action}</span>
            <span className="opacity-40">·</span>
            <span>{variant}</span>
            {imageSize && (
              <>
                <span className="opacity-40">·</span>
                <span>{imageSize}</span>
              </>
            )}
          </div>
        )}
        {compact && (
          <div className="pointer-events-none absolute left-2 top-1.5 rounded bg-background/70 px-1.5 py-0.5 text-[10px] font-medium text-foreground/90 backdrop-blur-sm">
            {lockedAction ?? action}
          </div>
        )}
      </div>

      {/* 控制条 */}
      {compact ? (
        <div className="mt-1.5 flex items-center gap-1">
          <button
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => setPlaying((v) => !v)}
            title={playing ? '暂停' : '播放'}
          >
            {playing ? <Pause className="size-3" /> : <Play className="size-3" />}
          </button>
          <button
            className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={replay}
            title="重播"
          >
            <RotateCcw className="size-3" />
          </button>
          <input
            type="range"
            min={0}
            max={Math.max(0, total - 1)}
            value={Math.min(frame, Math.max(0, total - 1))}
            onChange={(event) => {
              setPlaying(false)
              setFrame(Number(event.target.value))
            }}
            className="h-1 min-w-0 flex-1 accent-[var(--primary)]"
          />
          <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
            {frame + 1}/{total}
          </span>
        </div>
      ) : (
        <div className="mt-2.5 space-y-2">
          {/* 变体 & 动作切换 */}
          <div className="flex flex-wrap items-center gap-1.5">
            {!lockedAction && variants.length > 1 && (
              <div className="flex items-center gap-0.5 rounded-lg border border-border/50 bg-background/40 p-0.5">
                {variants.map((v) => (
                  <button
                    key={v}
                    onClick={() => setVariant(v)}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                      v === variant
                        ? 'bg-primary/20 text-primary'
                        : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground',
                    )}
                  >
                    {v}
                  </button>
                ))}
              </div>
            )}
            {!lockedAction && actions.length > 0 && (
              <div className="flex items-center gap-0.5 rounded-lg border border-border/50 bg-background/40 p-0.5">
                {actions.map((a) => (
                  <button
                    key={a}
                    onClick={() => setAction(a)}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
                      a === action
                        ? 'bg-primary/20 text-primary'
                        : 'text-muted-foreground hover:bg-accent/70 hover:text-foreground',
                    )}
                  >
                    {a}
                  </button>
                ))}
              </div>
            )}
            <div className="ml-auto flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                title="缩小"
                disabled={zoom <= ZOOMS[0]}
                onClick={() => setZoom((z) => ZOOMS[Math.max(0, ZOOMS.indexOf(z) - 1)])}
              >
                <ZoomOut className="size-3.5" />
              </Button>
              <span className="w-8 text-center text-[10px] tabular-nums text-muted-foreground">{zoom}x</span>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                title="放大"
                disabled={zoom >= ZOOMS[ZOOMS.length - 1]}
                onClick={() => setZoom((z) => ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(z) + 1)])}
              >
                <ZoomIn className="size-3.5" />
              </Button>
            </div>
          </div>

          {/* 播放进度与选项 */}
          <div className="flex items-center gap-2 rounded-lg border border-border/50 bg-background/40 px-2 py-1.5">
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0"
              title="上一帧 (←)"
              onClick={() => step(-1)}
            >
              <ChevronLeft className="size-4" />
            </Button>
            <Button
              size="icon"
              className="size-7 shrink-0"
              title={playing ? '暂停 (空格)' : '播放 (空格)'}
              onClick={() => setPlaying((v) => !v)}
            >
              {playing ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0"
              title="下一帧 (→)"
              onClick={() => step(1)}
            >
              <ChevronRight className="size-4" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 shrink-0"
              title="重播"
              onClick={replay}
            >
              <RotateCcw className="size-3.5" />
            </Button>

            <input
              type="range"
              min={0}
              max={Math.max(0, total - 1)}
              value={Math.min(frame, Math.max(0, total - 1))}
              onChange={(event) => {
                setPlaying(false)
                setFrame(Number(event.target.value))
              }}
              className="h-1 min-w-0 flex-1 accent-[var(--primary)]"
            />
            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
              {total ? frame + 1 : 0} / {total}
            </span>

            <button
              onClick={() => setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length])}
              title="播放速度"
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {speed}x
            </button>
            <button
              onClick={() => setLoop((v) => !v)}
              title={loop ? '循环播放：开' : '循环播放：关'}
              className={cn(
                'shrink-0 rounded p-1 transition-colors',
                loop ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
              )}
            >
              <Repeat className="size-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
