import { useEffect, useState } from 'react'
import {
  Settings2,
  Palette,
  ShieldCheck,
  CheckCircle2,
  AlertCircle,
  Music2,
  PawPrint,
} from 'lucide-react'
import fangduweiIcon from './assets/menu/fangduwei.png'
import xiangshiIcon from './assets/menu/xiangshi.png'
import huishiIcon from './assets/menu/huishi.png'
import dianshiIcon from './assets/menu/dianshi.png'
import { cn } from '@/lib/utils'
import TitleBar from './components/TitleBar'
import BottomScene from './components/BottomScene'
import MonitorPage from './components/pages/MonitorPage'
import SettingsPage from './components/pages/SettingsPage'
import AppearancePage from './components/pages/AppearancePage'
import BgmPage from './components/pages/BgmPage'
import PetAtlasPage from './components/pages/PetAtlasPage'
import { api, isPreview } from './api'
import { useToast } from './toast'
import { addMonitor, useMonitors } from './store/monitors'

type Tab = 'fdw' | 'xs' | 'hs' | 'ds' | 'atlas' | 'bgm' | 'settings' | 'appearance'

const NAV: {
  id: Tab
  label: string
  icon?: typeof Settings2
  img?: string
  typeId?: number
}[] = [
  { id: 'fdw', label: '房都尉', img: fangduweiIcon, typeId: 25 },
  { id: 'xs', label: '乡试', img: xiangshiIcon, typeId: 15 },
  { id: 'hs', label: '会试', img: huishiIcon, typeId: 16 },
  { id: 'ds', label: '殿试', img: dianshiIcon, typeId: 17 },
  { id: 'atlas', label: '图谱', icon: PawPrint },
  { id: 'bgm', label: 'BGM', icon: Music2 },
  { id: 'settings', label: '设置', icon: Settings2 },
  { id: 'appearance', label: '外观', icon: Palette },
]

export default function App() {
  const [tab, setTab] = useState<Tab>('fdw')
  const toast = useToast()
  const monitors = useMonitors()

  useEffect(() => {
    void api.appearance.getTheme().then((theme) => {
      document.documentElement.dataset.theme = theme
    })
    void api.appearance.getOpacity().then((value) => {
      document.documentElement.style.setProperty('--backdrop-opacity', String(value))
    })
    void api.appearance.getCardOpacity().then((value) => {
      if (value !== null && value !== undefined) {
        document.documentElement.style.setProperty('--surface-alpha', String(value))
      }
    })
  }, [])

  // 浏览器预览模式：塞两个示例监视器，方便直接看多窗口版式
  useEffect(() => {
    if (!isPreview || monitors.length > 0) return
    addMonitor({ typeId: 25, sourceId: 'preview:1', sourceName: '梦幻西游 - 房都尉' })
    addMonitor({ typeId: 25, sourceId: 'preview:2', sourceName: '梦幻西游 - 乡试' })
  }, [isPreview, monitors.length])

  return (
    <div className="relative flex h-screen w-screen flex-col overflow-hidden">
      <div className="window-backdrop" aria-hidden />
      <BottomScene />
      <TitleBar />

      <div className="relative z-10 flex min-h-0 flex-1">
        <aside className="chrome-panel flex w-[74px] shrink-0 flex-col items-center gap-1 border-r border-border/40 py-3">
          <nav className="flex w-full flex-col items-center gap-1 px-2">
            {NAV.map((item) => {
              const active = tab === item.id
              const count = item.typeId ? monitors.filter((m) => m.typeId === item.typeId).length : 0
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  title={item.label}
                  className={cn(
                    'group relative flex h-[58px] w-full flex-col items-center justify-center gap-1 rounded-lg text-[10px] font-medium transition-all',
                    active
                      ? 'bg-primary/12 text-primary'
                      : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                  )}
                >
                  {active && (
                    <span className="absolute -left-2 top-1/2 h-6 w-[3px] -translate-y-1/2 rounded-full bg-primary shadow-[0_0_10px] shadow-primary/70" />
                  )}
                  {item.img ? (
                    <img
                      src={item.img}
                      alt=""
                      draggable={false}
                      className={cn(
                        'size-[26px] object-contain transition-all',
                        active ? 'drop-shadow-[0_0_6px_rgba(139,92,246,0.6)]' : 'opacity-80 grayscale-[35%] group-hover:opacity-100 group-hover:grayscale-0',
                      )}
                    />
                  ) : (
                    (() => {
                      const Icon = item.icon!
                      return <Icon className="size-[19px]" strokeWidth={active ? 2.2 : 1.8} />
                    })()
                  )}
                  <span>{item.label}</span>
                  {count > 0 && (
                    <span className="absolute right-1.5 top-1.5 rounded-full bg-primary/25 px-1 text-[9px] leading-4 text-primary">
                      {count}
                    </span>
                  )}
                </button>
              )
            })}
          </nav>

          <div className="mt-auto flex flex-col items-center gap-1 px-2 text-center">
            <div className="flex size-8 items-center justify-center rounded-lg bg-emerald-500/10 text-emerald-400">
              <ShieldCheck className="size-4" />
            </div>
            <span className="text-[9px] leading-tight text-muted-foreground">
              本地识别
              <br />
              数据不上云
            </span>
          </div>
        </aside>

        <main className="min-h-0 min-w-0 flex-1 overflow-hidden px-5 pb-5 pt-4">
          <div className={cn('h-full', tab === 'fdw' ? '' : 'hidden')}>
            <MonitorPage typeId={25} active={tab === 'fdw'} />
          </div>
          <div className={cn('h-full', tab === 'xs' ? '' : 'hidden')}>
            <MonitorPage typeId={15} active={tab === 'xs'} />
          </div>
          <div className={cn('h-full', tab === 'hs' ? '' : 'hidden')}>
            <MonitorPage typeId={16} active={tab === 'hs'} />
          </div>
          <div className={cn('h-full', tab === 'ds' ? '' : 'hidden')}>
            <MonitorPage typeId={17} active={tab === 'ds'} />
          </div>
          {tab === 'atlas' && <PetAtlasPage />}
          {tab === 'bgm' && <BgmPage />}
          {tab === 'settings' && <SettingsPage />}
          {tab === 'appearance' && <AppearancePage />}
        </main>
      </div>

      {toast && (
        <div
          className={cn(
            'fixed left-1/2 top-6 z-50 flex -translate-x-1/2 animate-in fade-in slide-in-from-top-3 items-center gap-2 rounded-lg border px-4 py-2.5 text-xs font-medium shadow-2xl',
            toast.kind === 'err'
              ? 'border-destructive/40 bg-destructive/15 text-destructive'
              : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
          )}
        >
          {toast.kind === 'err' ? <AlertCircle className="size-4" /> : <CheckCircle2 className="size-4" />}
          {toast.msg}
        </div>
      )}
    </div>
  )
}
