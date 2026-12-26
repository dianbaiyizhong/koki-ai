/** 召唤兽图谱：分类浏览、搜索、形态切换、序列帧动画播放与四动作对比。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  FolderOpen,
  Grid2x2,
  Heart,
  Info,
  PawPrint,
  Play,
  Search,
  Sparkles,
  Star,
  X,
} from 'lucide-react'
import type { AtlasData, AtlasForm, AtlasPet, AtlasStatus } from '../../../shared/types'
import { api, isPreview } from '../../api'
import { cn } from '@/lib/utils'
import { Button } from '../ui/button'
import AtlasPlayer from '../AtlasPlayer'
import {
  assetUrl,
  availableActions,
  availableVariants,
  formatNumber,
  petBadge,
  pickVariant,
} from '../../lib/atlas'
import { notify } from '../../toast'

const CATEGORY_ORDER = ['神兽', '普通召唤兽', '稀有召唤兽', '泡泡灵仙', '孩子', '其他召唤兽']
const COMPARE_ACTIONS = ['站立', '行走', '施法', '攻击']
const FAV_KEY = 'koki-atlas-favorites'

function loadFavorites(): Set<string> {
  try {
    const raw = localStorage.getItem(FAV_KEY)
    return new Set<string>(raw ? (JSON.parse(raw) as string[]) : [])
  } catch {
    return new Set()
  }
}

export default function PetAtlasPage() {
  const [atlas, setAtlas] = useState<AtlasData | null>(null)
  const [status, setStatus] = useState<AtlasStatus | null>(null)
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)

  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('全部')
  const [level, setLevel] = useState('全部')
  const [onlyFav, setOnlyFav] = useState(false)
  const [favorites, setFavorites] = useState<Set<string>>(loadFavorites)

  const [selectedKey, setSelectedKey] = useState('')
  const [formIndex, setFormIndex] = useState(0)
  const [variant, setVariant] = useState('')
  const [action, setAction] = useState('')
  const [compareMode, setCompareMode] = useState(false)
  const containerRef = useRef<HTMLDivElement | null>(null)

  const baseUrl = status?.baseUrl ?? ''

  const refreshStatus = useCallback(async () => {
    try {
      const info = await api.atlas.status()
      setStatus(info)
      return info
    } catch {
      return null
    }
  }, [])

  const loadAtlas = useCallback(async (info: AtlasStatus | null) => {
    setLoading(true)
    setLoadError('')
    try {
      const resp = await fetch(`${info?.baseUrl ?? ''}/atlas.json`, { cache: 'no-cache' })
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
      const data = (await resp.json()) as AtlasData
      setAtlas(data)
      setSelectedKey((prev) => (data.pets.some((p) => p.key === prev) ? prev : data.pets[0]?.key ?? ''))
    } catch (error) {
      setAtlas(null)
      setLoadError(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void (async () => {
      const info = await refreshStatus()
      await loadAtlas(info)
    })()
  }, [refreshStatus, loadAtlas])

  useEffect(() => {
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify([...favorites]))
    } catch {
      // 忽略存储受限
    }
  }, [favorites])

  const categories = useMemo(() => {
    const order = CATEGORY_ORDER.filter((c) => atlas?.categories.includes(c))
    const extra = (atlas?.categories ?? []).filter((c) => !order.includes(c))
    return [...order, ...extra]
  }, [atlas])

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const pet of atlas?.pets ?? []) counts[pet.category] = (counts[pet.category] ?? 0) + 1
    return counts
  }, [atlas])

  const levels = useMemo(() => {
    const scoped = (atlas?.pets ?? []).filter((p) => category === '全部' || p.category === category)
    const set = new Set(scoped.map((p) => p.subcat).filter(Boolean))
    return [...set].sort((a, b) => (parseInt(a, 10) || 0) - (parseInt(b, 10) || 0))
  }, [atlas, category])

  const pets = useMemo(() => {
    const kw = query.trim().toLowerCase()
    return (atlas?.pets ?? []).filter((pet) => {
      if (category !== '全部' && pet.category !== category) return false
      if (level !== '全部' && pet.subcat !== level) return false
      if (onlyFav && !favorites.has(pet.key)) return false
      if (kw && !`${pet.name} ${pet.category} ${pet.subcat}`.toLowerCase().includes(kw)) return false
      return true
    })
  }, [atlas, category, level, onlyFav, favorites, query])

  const selected: AtlasPet | undefined = useMemo(
    () => atlas?.pets.find((p) => p.key === selectedKey) ?? pets[0],
    [atlas, selectedKey, pets],
  )

  const currentForm: AtlasForm | undefined = selected?.forms[Math.min(formIndex, selected.forms.length - 1)]

  useEffect(() => {
    setFormIndex(0)
    setVariant('')
    setAction('')
  }, [selectedKey])

  useEffect(() => {
    if (!currentForm) return
    const v = pickVariant(currentForm, variant)
    if (v !== variant) setVariant(v)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentForm])

  const toggleFavorite = (key: string) => {
    setFavorites((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const pickDir = async () => {
    if (isPreview) {
      notify('浏览器预览模式固定使用工程目录 xyq_pets_frames', 'err')
      return
    }
    try {
      const info = await api.atlas.pickDir()
      setStatus(info)
      await loadAtlas(info)
      notify(info.available ? '已切换召唤兽帧资源目录' : '目录已设置，但未找到 atlas.json', info.available ? 'ok' : 'err')
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), 'err')
    }
  }

  // 快捷键：空格播放/暂停，左右逐帧，1~4 切换动作
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!containerRef.current?.contains(document.activeElement) && document.activeElement !== document.body) return
      const tag = (event.target as HTMLElement | null)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (event.key === ' ' || event.key.startsWith('Arrow') || /^[1-4]$/.test(event.key)) {
        window.dispatchEvent(new CustomEvent('atlas:key', { detail: event.key }))
        if (event.key === ' ' || event.key.startsWith('Arrow')) event.preventDefault()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <div ref={containerRef} className="flex h-full min-h-0 flex-col">
      {/* 标题栏 */}
      <div className="mb-3 flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <PawPrint className="size-[18px] text-primary" />
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold leading-tight">召唤兽图谱</h2>
              {atlas && (
                <span className="rounded-full bg-primary/12 px-2 py-0.5 text-[10px] text-primary">
                  {formatNumber(atlas.stats.pets)} 只 · {formatNumber(atlas.stats.forms)} 形态 ·{' '}
                  {formatNumber(atlas.stats.frames)} 帧
                </span>
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">
              官方图鉴动画帧本地图鉴 · 站立 / 行走 / 施法 / 攻击全状态播放
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant={onlyFav ? 'default' : 'ghost'}
            size="sm"
            onClick={() => setOnlyFav((v) => !v)}
            title="只看收藏"
          >
            <Heart className={cn('size-3.5', onlyFav && 'fill-current')} />
            收藏 {favorites.size > 0 && `(${favorites.size})`}
          </Button>
          {!isPreview && (
            <>
              <Button variant="ghost" size="sm" onClick={() => void api.atlas.openDir()} title="打开资源目录">
                <FolderOpen />
                打开目录
              </Button>
              <Button variant="outline" size="sm" onClick={() => void pickDir()} title="切换帧资源目录">
                切换资源
              </Button>
            </>
          )}
        </div>
      </div>

      {loading ? (
        <div className="flex flex-1 items-center justify-center">
          <div className="flex flex-col items-center gap-2 text-xs text-muted-foreground">
            <div className="size-6 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
            正在载入图谱索引…
          </div>
        </div>
      ) : !atlas ? (
        <div className="surface flex flex-1 flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border/70 p-8 text-center">
          <div className="flex size-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Info className="size-6" />
          </div>
          <p className="text-sm font-medium">未找到召唤兽动画帧资源</p>
          <p className="max-w-lg text-[11px] leading-relaxed text-muted-foreground">
            {loadError ? `加载 atlas.json 失败：${loadError}` : '当前资源目录缺少 atlas.json。'}
            <br />
            请先运行 <code className="text-primary">scripts/crawl_xyq_pet_frames.py</code> 下载帧，再运行{' '}
            <code className="text-primary">scripts/build_pet_atlas.py</code> 生成索引；或在右上角「切换资源」选择包含
            atlas.json 的目录。
          </p>
          <div className="text-[10px] text-muted-foreground/80">当前探测目录：{status?.root || '(未知)'}</div>
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-[240px_minmax(0,1fr)_220px] gap-3">
          {/* 左栏：筛选与召唤兽列表 */}
          <div className="surface flex min-h-0 flex-col overflow-hidden rounded-xl border border-border/70">
            <div className="space-y-2 border-b border-border/40 p-2.5">
              <div className="flex items-center gap-1.5 rounded-lg border border-border/60 bg-background/40 px-2.5">
                <Search className="size-3.5 text-muted-foreground" />
                <input
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="搜索召唤兽名字…"
                  className="h-8 min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                />
                {query && (
                  <button onClick={() => setQuery('')} className="text-muted-foreground hover:text-foreground">
                    <X className="size-3.5" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap gap-1">
                {['全部', ...categories].map((cat) => (
                  <button
                    key={cat}
                    onClick={() => {
                      setCategory(cat)
                      setLevel('全部')
                    }}
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[10px] font-medium transition-colors',
                      category === cat
                        ? 'bg-primary/20 text-primary'
                        : 'bg-background/40 text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                  >
                    {cat}
                    <span className="ml-1 opacity-60">
                      {cat === '全部' ? atlas.pets.length : categoryCounts[cat] ?? 0}
                    </span>
                  </button>
                ))}
              </div>

              {levels.length > 0 && (
                <select
                  value={level}
                  onChange={(event) => setLevel(event.target.value)}
                  className="h-7 w-full rounded-md border border-border/60 bg-background/40 px-2 text-[11px] text-foreground outline-none"
                >
                  <option value="全部">全部携带等级</option>
                  {levels.map((lv) => (
                    <option key={lv} value={lv}>
                      {lv}
                    </option>
                  ))}
                </select>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
              {pets.length === 0 ? (
                <p className="py-8 text-center text-[11px] text-muted-foreground">没有匹配的召唤兽</p>
              ) : (
                <div className="space-y-0.5">
                  {pets.map((pet) => {
                    const active = selected?.key === pet.key
                    const fav = favorites.has(pet.key)
                    return (
                      <button
                        key={pet.key}
                        onClick={() => setSelectedKey(pet.key)}
                        className={cn(
                          'group flex w-full items-center gap-2 rounded-lg px-1.5 py-1 text-left transition-colors',
                          active ? 'bg-primary/15 ring-1 ring-primary/30' : 'hover:bg-accent/60',
                        )}
                      >
                        <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/40 bg-background/60">
                          {pet.avatar || pet.thumb ? (
                            <img
                              src={assetUrl(baseUrl, pet.avatar || pet.thumb)}
                              alt=""
                              loading="lazy"
                              className="max-h-full max-w-full object-contain"
                            />
                          ) : (
                            <PawPrint className="size-4 opacity-40" />
                          )}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1">
                            <span className={cn('truncate text-xs font-medium', active ? 'text-primary' : 'text-foreground')}>
                              {pet.name}
                            </span>
                            {fav && <Star className="size-2.5 shrink-0 fill-amber-400 text-amber-400" />}
                          </div>
                          <div className="truncate text-[10px] text-muted-foreground">{petBadge(pet)}</div>
                        </div>
                        <span className="shrink-0 text-[9px] text-muted-foreground/70">{pet.forms.length}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 中栏：动画舞台 */}
          <div className="flex min-h-0 flex-col rounded-xl border border-border/70 surface p-3">
            {selected && currentForm ? (
              <>
                <div className="mb-2.5 flex shrink-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    {(selected.avatar || selected.thumb) && (
                      <img
                        src={assetUrl(baseUrl, selected.avatar || selected.thumb)}
                        alt=""
                        className="size-9 shrink-0 rounded-md border border-border/40 bg-background/60 object-contain p-0.5"
                      />
                    )}
                    <h3 className="truncate text-sm font-semibold">{selected.name}</h3>
                    <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] text-secondary-foreground">
                      {petBadge(selected)}
                    </span>
                    <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                      {currentForm.label}
                    </span>
                    <button
                      onClick={() => toggleFavorite(selected.key)}
                      className="rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-amber-400"
                      title={favorites.has(selected.key) ? '取消收藏' : '收藏召唤兽'}
                    >
                      <Heart
                        className={cn('size-3.5', favorites.has(selected.key) && 'fill-amber-400 text-amber-400')}
                      />
                    </button>
                  </div>

                  <div className="flex items-center gap-1 rounded-lg border border-border/50 bg-background/40 p-0.5">
                    <button
                      onClick={() => setCompareMode(false)}
                      className={cn(
                        'flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                        !compareMode ? 'bg-primary/20 text-primary' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <Play className="size-3" />
                      单只播放
                    </button>
                    <button
                      onClick={() => setCompareMode(true)}
                      className={cn(
                        'flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors',
                        compareMode ? 'bg-primary/20 text-primary' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <Grid2x2 className="size-3" />
                      四动作同屏
                    </button>
                  </div>
                </div>

                {!compareMode ? (
                  <AtlasPlayer
                    key={`${selected.key}::${currentForm.key}`}
                    baseUrl={baseUrl}
                    form={currentForm}
                    variant={variant || undefined}
                    onVariantChange={setVariant}
                    action={action || undefined}
                    onActionChange={setAction}
                    className="min-h-0 flex-1"
                  />
                ) : (
                  <div className="grid min-h-0 flex-1 grid-cols-2 grid-rows-2 gap-2.5">
                    {COMPARE_ACTIONS.map((a) => {
                      const v = pickVariant(currentForm, variant)
                      const exists = Boolean(currentForm.variants[v]?.[a]) || Object.keys(currentForm.variants).length > 0
                      return exists ? (
                        <div key={a} className="flex min-h-0 flex-col rounded-lg border border-border/40 bg-background/20 p-1.5">
                          <AtlasPlayer
                            baseUrl={baseUrl}
                            form={currentForm}
                            compact
                            lockedAction={currentForm.variants[v]?.[a] ? a : availableActions(currentForm, v)[0]}
                            variant={v}
                            className="min-h-0 flex-1"
                          />
                        </div>
                      ) : (
                        <div key={a} className="flex items-center justify-center rounded-lg border border-dashed border-border/50 text-[11px] text-muted-foreground">
                          {a}（无帧）
                        </div>
                      )
                    })}
                  </div>
                )}
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center text-xs text-muted-foreground">
                请选择一只召唤兽
              </div>
            )}
          </div>

          {/* 右栏：形态与动作信息 */}
          <div className="surface flex min-h-0 flex-col overflow-hidden rounded-xl border border-border/70">
            <div className="flex items-center gap-1.5 border-b border-border/40 px-3 py-2.5">
              <Sparkles className="size-3.5 text-primary" />
              <span className="text-xs font-medium">形态 / 星级</span>
              <span className="ml-auto text-[10px] text-muted-foreground">{selected?.forms.length ?? 0}</span>
            </div>

            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
              {selected?.forms.map((form, idx) => (
                <button
                  key={form.key}
                  onClick={() => setFormIndex(idx)}
                  className={cn(
                    'w-full rounded-lg border px-2.5 py-1.5 text-left transition-colors',
                    idx === formIndex
                      ? 'border-primary/40 bg-primary/12 text-primary'
                      : 'border-border/40 bg-background/30 text-foreground hover:bg-accent/60',
                  )}
                >
                  <div className="truncate text-[11px] font-medium">{form.label}</div>
                  <div className="mt-0.5 flex flex-wrap gap-1">
                    {availableVariants(form).map((v) => (
                      <span key={v} className="rounded bg-secondary/70 px-1 text-[9px] text-muted-foreground">
                        {v} {availableActions(form, v).length}
                      </span>
                    ))}
                  </div>
                </button>
              ))}
            </div>

            {currentForm && (
              <div className="space-y-1.5 border-t border-border/40 p-2.5 text-[10px] text-muted-foreground">
                <div className="flex items-center justify-between">
                  <span>可用动作</span>
                  <span className="text-foreground">
                    {availableActions(currentForm, pickVariant(currentForm, variant)).join(' / ') || '无'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span>变体</span>
                  <span className="text-foreground">{availableVariants(currentForm).join(' / ')}</span>
                </div>
                <div className="rounded-md bg-background/40 px-2 py-1.5 leading-relaxed">
                  快捷键：空格 播放/暂停 · ← → 逐帧 · 1~4 切换动作
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
