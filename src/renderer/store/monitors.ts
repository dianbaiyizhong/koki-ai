/** 监视器全局状态：切换左侧菜单时捕获循环不中断。配置持久化到 localStorage。 */
import { useSyncExternalStore } from 'react'
import type { CropRect, Monitor, MonitorConfig, MonitorRuntime } from '../../shared/types'

const STORAGE_KEY = 'koki-monitors-v1'
const ZERO_CROP: CropRect = { left: 0, top: 0, right: 0, bottom: 0 }

function defaultRuntime(): MonitorRuntime {
  return {
    status: 'idle',
    ocrText: '',
    answers: [],
    selectedIndex: -1,
    lastAnswer: '',
    error: '',
    frames: 0,
    lastAt: 0,
    videoWidth: 0,
    videoHeight: 0,
    dpiName: '',
    captureScale: 1,
  }
}

function loadConfigs(): MonitorConfig[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    if (!Array.isArray(parsed)) return []
    // 一次性迁移：自动点击默认改为关闭
    const MIGRATED_KEY = 'koki-autoclick-off-migrated'
    const migrated = localStorage.getItem(MIGRATED_KEY) === '1'
    const configs = parsed as MonitorConfig[]
    if (!migrated) {
      for (const config of configs) config.autoClick = false
      localStorage.setItem(MIGRATED_KEY, '1')
      localStorage.setItem(STORAGE_KEY, JSON.stringify(configs))
    }
    return configs
  } catch {
    return []
  }
}

let monitors: Monitor[] = loadConfigs().map((config) => ({
  ...config,
  crop: { ...ZERO_CROP, ...config.crop },
  runtime: defaultRuntime(),
}))
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function persist(): void {
  try {
    const configs = monitors.map(({ runtime: _runtime, ...config }) => config)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(configs))
  } catch {
    /* 隐私模式下忽略 */
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useMonitors(): Monitor[] {
  return useSyncExternalStore(subscribe, () => monitors)
}

export function getMonitor(id: string): Monitor | undefined {
  return monitors.find((monitor) => monitor.id === id)
}

export function addMonitor(input: Pick<MonitorConfig, 'typeId' | 'sourceId' | 'sourceName'>): Monitor {
  const monitor: Monitor = {
    id: `mon-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    enabled: true,
    autoClick: false,
    offsetX: 0,
    offsetY: 0,
    crop: { ...ZERO_CROP },
    ...input,
    runtime: defaultRuntime(),
  }
  monitors = [...monitors, monitor]
  persist()
  emit()
  return monitor
}

export function removeMonitor(id: string): void {
  monitors = monitors.filter((monitor) => monitor.id !== id)
  persist()
  emit()
}

export function updateConfig(id: string, patch: Partial<MonitorConfig>): void {
  monitors = monitors.map((monitor) => (monitor.id === id ? { ...monitor, ...patch } : monitor))
  persist()
  emit()
}

export function updateRuntime(id: string, patch: Partial<MonitorRuntime>): void {
  monitors = monitors.map((monitor) =>
    monitor.id === id ? { ...monitor, runtime: { ...monitor.runtime, ...patch } } : monitor,
  )
  emit()
}

export function clearMonitorsByType(typeId: number): void {
  monitors = monitors.filter((monitor) => monitor.typeId !== typeId)
  persist()
  emit()
}

export function clearAllMonitors(): void {
  monitors = []
  persist()
  emit()
}
