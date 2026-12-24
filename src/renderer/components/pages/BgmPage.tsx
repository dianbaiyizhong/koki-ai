import { useEffect, useMemo, useState } from 'react'
import {
  Music2,
  Plus,
  RefreshCw,
  MonitorPlay,
  Trash2,
  Search,
  X,
  Library,
  Upload,
  Pencil,
  Check,
  Info,
} from 'lucide-react'
import type { BgmAudio, SourceInfo } from '../../../shared/types'
import { api, isPreview } from '../../api'
import { notify } from '../../toast'
import {
  addBgmMonitor,
  addBgmAudios,
  clearBgmMonitors,
  removeBgmAudios,
  renameBgmAudio,
  useBgmAudios,
  useBgmMonitors,
} from '../../store/bgm'
import { Button } from '../ui/button'
import BgmMonitorCard from '../BgmMonitorCard'

export default function BgmPage() {
  const monitors = useBgmMonitors()
  const audios = useBgmAudios()
  const [sources, setSources] = useState<SourceInfo[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [importing, setImporting] = useState(false)
  const [editingAudio, setEditingAudio] = useState<string | null>(null)
  const [audioNameDraft, setAudioNameDraft] = useState('')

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
    void refreshSources(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function add(source: SourceInfo) {
    if (monitors.some((monitor) => monitor.sourceId === source.id)) {
      notify('该窗口已在监听列表中', 'err')
      return
    }
    addBgmMonitor({ sourceId: source.id, sourceName: source.name })
    setPickerOpen(false)
    setSearch('')
    notify(`已添加监听：${source.name}`)
  }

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

  async function deleteAudio(audio: BgmAudio) {
    if (isPreview) {
      removeBgmAudios([audio.id])
      notify('已移除音乐')
      return
    }
    try {
      await api.bgm.deleteAudio([audio])
      removeBgmAudios([audio.id])
      notify(`已移除音乐：${audio.name}`)
    } catch (error) {
      notify(String(error), 'err')
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="mb-3 flex shrink-0 items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Music2 className="size-[18px] text-primary" />
          <div>
            <h2 className="text-base font-semibold leading-tight">BGM 场景音乐</h2>
            <p className="text-[11px] text-muted-foreground">
              监听窗口指定区域，识别到文字自动切换背景音乐
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => void refreshSources(true, true)} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />
            刷新窗口
          </Button>
          {monitors.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                clearBgmMonitors()
                notify('已清空所有监听器')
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

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
        {/* 使用说明 */}
        <div className="flex items-start gap-2 rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-[10px] leading-relaxed text-muted-foreground">
          <Info className="mt-0.5 size-3.5 shrink-0 text-primary" />
          <span>
            使用步骤：① 在「音乐库」导入本地音频 → ② 添加要监听的窗口 → ③ 点卡片的「调整区域」框住出现文字的位置 →
            ④ 在卡片里添加规则，填「要识别的文字」并选择对应音乐。识别命中即自动播放，可设置包含/完全相同/正则匹配。
          </span>
        </div>

        {/* 音乐库 */}
        <div className="surface rounded-xl border border-border/70">
          <div className="flex items-center justify-between border-b border-border/40 px-3 py-2">
            <div className="flex items-center gap-2">
              <Library className="size-3.5 text-primary" />
              <span className="text-xs font-medium">音乐库</span>
              <span className="text-[10px] text-muted-foreground">{audios.length} 首</span>
            </div>
            <Button variant="outline" size="sm" onClick={() => void importAudio()} disabled={importing}>
              <Upload className={importing ? 'animate-pulse' : ''} />
              {importing ? '导入中…' : '导入音乐'}
            </Button>
          </div>
          <div className="p-3">
            {audios.length === 0 ? (
              <p className="py-4 text-center text-[11px] text-muted-foreground">
                还没有音乐，点击「导入音乐」选择本地音频文件（mp3 / wav / m4a 等）。文件会保存在应用数据目录，不会上传。
              </p>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
                {audios.map((audio) => (
                  <div
                    key={audio.id}
                    className="flex items-center gap-1.5 rounded-lg border border-border/50 bg-background/30 px-2 py-1.5"
                  >
                    <Music2 className="size-3.5 shrink-0 text-muted-foreground" />
                    {editingAudio === audio.id ? (
                      <input
                        autoFocus
                        value={audioNameDraft}
                        onChange={(event) => setAudioNameDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') {
                            renameBgmAudio(audio.id, audioNameDraft.trim() || audio.name)
                            setEditingAudio(null)
                          } else if (event.key === 'Escape') {
                            setEditingAudio(null)
                          }
                        }}
                        onBlur={() => {
                          renameBgmAudio(audio.id, audioNameDraft.trim() || audio.name)
                          setEditingAudio(null)
                        }}
                        className="h-6 min-w-0 flex-1 rounded border border-primary/60 bg-background/60 px-1 text-[11px] outline-none"
                      />
                    ) : (
                      <span
                        className="min-w-0 flex-1 truncate text-[11px] text-foreground"
                        title={audio.name}
                      >
                        {audio.name}
                      </span>
                    )}
                    <button
                      className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      title="重命名"
                      onClick={() => {
                        setEditingAudio(audio.id)
                        setAudioNameDraft(audio.name)
                      }}
                    >
                      {editingAudio === audio.id ? <Check className="size-3" /> : <Pencil className="size-3" />}
                    </button>
                    <button
                      className="rounded p-1 text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
                      title="删除音乐"
                      onClick={() => void deleteAudio(audio)}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* 监听器列表 */}
        {monitors.length === 0 ? (
          <div className="flex min-h-[220px] items-center justify-center">
            <div className="surface flex w-full max-w-md flex-col items-center gap-3 rounded-xl border border-dashed border-border/70 px-6 py-8 text-center">
              <div className="flex size-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <MonitorPlay className="size-5" />
              </div>
              <p className="text-sm font-medium">还没有监听窗口</p>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                点击「添加窗口」选择要监听文字的窗口，框选区域并设置识别规则后即可自动切换 BGM。
              </p>
              <Button size="sm" onClick={() => { setPickerOpen(true); void refreshSources(true, true) }}>
                <Plus />
                添加第一个窗口
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fit,minmax(360px,1fr))] gap-3">
            {monitors.map((monitor) => (
              <BgmMonitorCard key={monitor.id} monitor={monitor} audios={audios} />
            ))}
          </div>
        )}
      </div>

      {/* 窗口选择器 */}
      {pickerOpen && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-6">
          <div className="surface flex max-h-[80vh] w-full max-w-[760px] flex-col rounded-xl border border-border shadow-2xl">
            <div className="flex items-center justify-between border-b border-border/50 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-semibold">选择要监听的窗口</h3>
                <p className="mt-0.5 text-[11px] text-muted-foreground">可添加多个窗口，逐个设置识别规则</p>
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
                    const added = monitors.some((monitor) => monitor.sourceId === source.id)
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
