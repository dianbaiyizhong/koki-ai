import { useEffect, useMemo, useState } from 'react'
import { Plus, RefreshCw, MonitorPlay, Trash2, Search, X } from 'lucide-react'
import type { ActivityType, SourceInfo } from '../../../shared/types'
import kokiTypeList from '../../config/kokiTypeList.json'
import { api } from '../../api'
import {
  addMonitor,
  clearMonitorsByType,
  updateConfig,
  updateRuntime,
  useMonitors,
} from '../../store/monitors'
import { notify } from '../../toast'
import { Button } from '../ui/button'
import MonitorCard from '../MonitorCard'

const TYPES = kokiTypeList as unknown as ActivityType[]

export default function MonitorPage({ typeId, active }: { typeId: number; active: boolean }) {
  const typeInfo = useMemo(() => TYPES.find((item) => item.id === typeId), [typeId])
  const monitors = useMonitors()
  const [sources, setSources] = useState<SourceInfo[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)

  const mine = useMemo(() => monitors.filter((monitor) => monitor.typeId === typeId), [monitors, typeId])
  const filteredSources = useMemo(
    () => sources.filter((source) => source.name.toLowerCase().includes(search.trim().toLowerCase())),
    [sources, search],
  )

  async function refreshSources(force = false, withThumbs = false): Promise<SourceInfo[]> {
    setLoading(true)
    try {
      const list = await api.sources.list(force, withThumbs)
      setSources(list)
      return list
    } catch (error) {
      notify(String(error), 'err')
      return []
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (!active) return
    // 页面激活只做窗口 id 重映射：走主进程 5 分钟缓存，不重新枚举（避免 macOS 绕过选择器弹窗刷屏）
    void refreshSources(false).then((list) => {
      // 重启后桌面窗口 id 可能变化，按窗口名重新匹配已保存的监视器
      for (const monitor of mine) {
        if (list.some((source) => source.id === monitor.sourceId)) continue
        const matched = list.find((source) => source.name === monitor.sourceName)
        if (matched) updateConfig(monitor.id, { sourceId: matched.id })
        else updateRuntime(monitor.id, { status: 'error', error: '窗口未找到，请重新添加' })
      }
    })
    // mine 只用于本次匹配，不参与依赖，避免保存配置后重复刷新
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active])

  function add(source: SourceInfo) {
    if (mine.some((monitor) => monitor.sourceId === source.id)) {
      notify('该窗口已在此活动中监视', 'err')
      return
    }
    addMonitor({ typeId, sourceId: source.id, sourceName: source.name })
    setPickerOpen(false)
    setSearch('')
    notify(`已添加监视：${source.name}`)
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-3 flex shrink-0 items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <MonitorPlay className="size-[18px] text-primary" />
          <div>
            <h2 className="text-base font-semibold leading-tight">{typeInfo?.title ?? '答题'} · 窗口监视</h2>
            <p className="text-[11px] text-muted-foreground">
              同时监视多个游戏窗口 · 共 {mine.length} 个监视器
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => void refreshSources(true, true)} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />
            刷新窗口
          </Button>
          {mine.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                clearMonitorsByType(typeId)
                notify(`已清空${typeInfo?.title ?? '当前活动'}的监视器`)
              }}
            >
              <Trash2 />
              清空
            </Button>
          )}
          <Button
            size="sm"
            onClick={() => {
              setPickerOpen(true)
              void refreshSources(true, true)
            }}
          >
            <Plus />
            添加窗口
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {mine.length === 0 ? (
          <div className="flex h-full min-h-[320px] items-center justify-center">
            <div className="surface flex w-full max-w-md flex-col items-center gap-3 rounded-xl border border-dashed border-border/70 px-6 py-10 text-center">
              <div className="flex size-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <MonitorPlay className="size-6" />
              </div>
              <p className="text-sm font-medium">还没有监视窗口</p>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                点击「添加窗口」选择游戏窗口。可同时添加多个窗口，每个窗口独立识别题目、显示答案。
              </p>
              <Button size="sm" onClick={() => { setPickerOpen(true); void refreshSources(true, true) }}>
                <Plus />
                添加第一个窗口
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(340px,1fr))] gap-3">
            {mine.map((monitor) => (
              <MonitorCard key={monitor.id} monitor={monitor} typeInfo={typeInfo} />
            ))}
          </div>
        )}
      </div>

      {pickerOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-6">
          <div className="surface flex max-h-[80vh] w-full max-w-[760px] flex-col rounded-xl border border-border shadow-2xl">
            <div className="flex items-center justify-between border-b border-border/50 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-semibold">选择要监视的窗口</h3>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  活动：{typeInfo?.title} · 可多选，逐个添加
                </p>
              </div>
              <button
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                onClick={() => setPickerOpen(false)}
                aria-label="关闭"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="px-5 py-3">
              <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-background/40 px-3">
                <Search className="size-3.5 text-muted-foreground" />
                <input
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="搜索窗口标题"
                  className="h-9 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                />
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5">
              {filteredSources.length === 0 ? (
                <p className="py-10 text-center text-xs text-muted-foreground">
                  {loading ? '正在枚举桌面窗口…' : '没有找到可选窗口'}
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {filteredSources.map((source) => {
                    const added = mine.some((monitor) => monitor.sourceId === source.id)
                    return (
                      <button
                        key={source.id}
                        disabled={added}
                        onClick={() => add(source)}
                        className={`group overflow-hidden rounded-lg border text-left transition-all ${
                          added
                            ? 'cursor-not-allowed border-border/40 opacity-50'
                            : 'border-border/60 bg-background/40 hover:border-primary/60 hover:bg-primary/8'
                        }`}
                      >
                        <img src={source.thumbnail} alt="" className="h-24 w-full object-cover object-top" />
                        <div className="flex items-center gap-1.5 px-2.5 py-2">
                          {source.appIcon && <img src={source.appIcon} alt="" className="size-3.5 rounded-sm" />}
                          <span className="truncate text-[11px] text-foreground">{source.name}</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
