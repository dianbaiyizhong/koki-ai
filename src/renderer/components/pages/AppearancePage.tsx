import { useEffect, useState } from 'react'
import { Palette, Sun, Moon, Droplets, Check, Square } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Label } from '../ui/label'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '../ui/card'
import { api } from '../../api'
import { notify } from '../../toast'

export default function AppearancePage() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark')
  const [opacity, setOpacity] = useState(0.82)
  const [cardOpacity, setCardOpacity] = useState<number | null>(null)

  useEffect(() => {
    void api.appearance.getTheme().then((value) => {
      setTheme(value)
      document.documentElement.dataset.theme = value
    })
    void api.appearance.getOpacity().then((value) => {
      setOpacity(value)
      document.documentElement.style.setProperty('--backdrop-opacity', String(value))
    })
    void api.appearance.getCardOpacity().then((value) => {
      setCardOpacity(value)
      if (value !== null && value !== undefined) {
        document.documentElement.style.setProperty('--surface-alpha', String(value))
      }
    })
  }, [])

  async function changeTheme(next: 'dark' | 'light') {
    try {
      setTheme(next)
      document.documentElement.dataset.theme = next
      await api.appearance.setTheme(next)
    } catch (error) {
      notify(String(error), 'err')
    }
  }

  async function changeOpacity(value: number) {
    setOpacity(value)
    document.documentElement.style.setProperty('--backdrop-opacity', String(value))
    try {
      const applied = await api.appearance.setOpacity(value)
      setOpacity(applied)
      document.documentElement.style.setProperty('--backdrop-opacity', String(applied))
    } catch (error) {
      notify(String(error), 'err')
    }
  }

  async function changeCardOpacity(value: number | null) {
    setCardOpacity(value)
    if (value === null) document.documentElement.style.removeProperty('--surface-alpha')
    else document.documentElement.style.setProperty('--surface-alpha', String(value))
    try {
      const applied = await api.appearance.setCardOpacity(value)
      setCardOpacity(applied)
      if (applied === null) document.documentElement.style.removeProperty('--surface-alpha')
      else document.documentElement.style.setProperty('--surface-alpha', String(applied))
    } catch (error) {
      notify(String(error), 'err')
    }
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto pr-1">
      <div className="mx-auto max-w-[920px] space-y-4 pb-2">
        <div className="flex items-center gap-2">
          <Palette className="size-[18px] text-primary" />
          <h2 className="text-base font-semibold">外观设置</h2>
          <span className="text-[11px] text-muted-foreground">主题与透明度，设置自动保存</span>
        </div>

        <Card className="border-border/70 bg-card/40">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Sun className="size-4 text-primary" />主题与透明度
            </CardTitle>
            <CardDescription>
              纯色背景，无任何磨砂或模糊效果。6% 时桌面最大程度透出，100% 时完全不透明；背景、顶部栏、侧边栏与卡片底色统一变化。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div>
              <Label className="mb-2 block text-xs">主题</Label>
              <div className="flex gap-2">
                {([
                  { value: 'dark', label: '深色主题', icon: Moon },
                  { value: 'light', label: '浅色主题', icon: Sun },
                ] as const).map((option) => {
                  const Icon = option.icon
                  const active = theme === option.value
                  return (
                    <button
                      key={option.value}
                      onClick={() => void changeTheme(option.value)}
                      className={cn(
                        'flex flex-1 items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-xs font-medium transition-all',
                        active
                          ? 'border-primary/50 bg-primary/12 text-foreground shadow-sm'
                          : 'border-border/60 bg-background/40 text-muted-foreground hover:border-border hover:bg-accent/40',
                      )}
                    >
                      <Icon className="size-4" />
                      {option.label}
                      {active && <Check className="size-3.5 text-primary" />}
                    </button>
                  )
                })}
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <Label className="flex items-center gap-1.5 text-xs">
                  <Droplets className="size-3.5 text-primary" />
                  窗口不透明度
                </Label>
                <span className="rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-primary">
                  {Math.round(opacity * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={6}
                max={100}
                step={1}
                value={Math.round(opacity * 100)}
                onChange={(event) => void changeOpacity(Number(event.target.value) / 100)}
                className="opacity-range w-full cursor-pointer"
                aria-label="窗口不透明度"
              />
              <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
                <span>6%（最大透出）</span>
                <span>100%（不透明）</span>
              </div>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <Label className="flex items-center gap-1.5 text-xs">
                  <Square className="size-3.5 text-primary" />
                  卡片透明度
                </Label>
                <div className="flex items-center gap-1.5">
                  {cardOpacity === null ? (
                    <span className="rounded-md bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">跟随窗口</span>
                  ) : (
                    <>
                      <span className="rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-primary">
                        {Math.round(cardOpacity * 100)}%
                      </span>
                      <button
                        type="button"
                        onClick={() => void changeCardOpacity(null)}
                        className="rounded-md border border-border/60 px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                      >
                        跟随窗口
                      </button>
                    </>
                  )}
                </div>
              </div>
              <input
                type="range"
                min={6}
                max={100}
                step={1}
                value={Math.round((cardOpacity ?? opacity + (1 - opacity) * 0.125) * 100)}
                onChange={(event) => void changeCardOpacity(Number(event.target.value) / 100)}
                className="opacity-range w-full cursor-pointer"
                aria-label="卡片透明度"
              />
              <p className="mt-1.5 text-[10px] leading-relaxed text-muted-foreground">
                只调整卡片/面板底色的浓度；未手动调整时自动取「窗口背景与菜单栏」的中间值跟随窗口变化。
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
