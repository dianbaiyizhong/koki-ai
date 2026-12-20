import { useEffect, useState } from 'react'
import { Minus, Square, X, Loader2, CircleCheck, CircleAlert } from 'lucide-react'
import appIcon from '../assets/app-icon.png'
import type { BackendStatus } from '../../shared/types'
import { api } from '../api'

export default function TitleBar() {
  const [backend, setBackend] = useState<BackendStatus | null>(null)
  const winBtn =
    'flex h-8 w-11 items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'

  useEffect(() => api.backend.onStatus(setBackend), [])

  const state = backend?.state ?? 'starting'
  const StateIcon = state === 'ready' ? CircleCheck : state === 'error' ? CircleAlert : Loader2
  const stateClass =
    state === 'ready'
      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-400'
      : state === 'error'
        ? 'border-destructive/40 bg-destructive/10 text-destructive'
        : 'border-primary/30 bg-primary/10 text-primary'

  return (
    <div className="titlebar-drag chrome-panel relative z-30 flex h-11 shrink-0 select-none items-center justify-between border-b border-border/40 px-3">
      <div className="flex items-center gap-2.5">
        <img src={appIcon} alt="Koki" className="size-6 rounded-[7px] object-cover" draggable={false} />
        <span className="text-[13px] font-semibold tracking-tight">梦幻西游答题器</span>
        <span className="rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground">
          多窗口监视
        </span>
        <span
          className={`titlebar-no-drag flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${stateClass}`}
          title={backend?.message ?? '正在连接答题服务'}
        >
          <StateIcon className={`size-3 ${state === 'starting' ? 'animate-spin' : ''}`} />
          {state === 'ready' ? `就绪 · OCR ${backend?.ocrBackend}` : state === 'error' ? '服务异常' : '服务启动中'}
        </span>
      </div>
      <div className="titlebar-no-drag flex items-center gap-0.5">
        <button aria-label="最小化" className={winBtn} onClick={() => void api.window.minimize()}>
          <Minus className="size-3.5" />
        </button>
        <button aria-label="最大化" className={winBtn} onClick={() => void api.window.maximize()}>
          <Square className="size-3" />
        </button>
        <button
          aria-label="关闭"
          className={`${winBtn} hover:!bg-destructive hover:!text-white`}
          onClick={() => void api.window.close()}
        >
          <X className="size-3.5" />
        </button>
      </div>
    </div>
  )
}
