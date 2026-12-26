/** BGM 场景监听的全局状态：监听器配置 + 音频库，持久化到 localStorage。 */
import { useSyncExternalStore } from 'react'
import type {
  BgmAudio,
  BgmAudioOutputConfig,
  BgmMonitor,
  BgmMonitorConfig,
  BgmMonitorRuntime,
  BgmRule,
  Rect,
} from '../../shared/types'

const MONITORS_KEY = 'koki-bgm-monitors-v1'
const AUDIO_KEY = 'koki-bgm-audio-v1'
const AUDIO_OUTPUT_KEY = 'koki-bgm-audio-output-v1'

const DEFAULT_AUDIO_OUTPUT: BgmAudioOutputConfig = {
  enabled: true,
  targets: ['梦幻西游'],
  restoreOnMiss: true,
}

const ZERO_AREA: Rect = { left: 0, top: 0, width: 0, height: 0 }

function defaultRuntime(): BgmMonitorRuntime {
  return {
    status: 'idle',
    ocrText: '',
    matchedRuleId: '',
    currentAudioName: '',
    error: '',
    lastAt: 0,
    videoWidth: 0,
    videoHeight: 0,
  }
}

function load<T>(key: string): T[] {
  try {
    const raw = localStorage.getItem(key)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

function save<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* 隐私模式下忽略 */
  }
}

// ---------------------------------------------------------------- 监听器
let monitors: BgmMonitor[] = load<BgmMonitorConfig>(MONITORS_KEY).map((config) => ({
  ...config,
  area: { ...ZERO_AREA, ...config.area },
  rules: Array.isArray(config.rules) ? config.rules : [],
  runtime: defaultRuntime(),
}))

// ---------------------------------------------------------------- 音频库
let audios: BgmAudio[] = load<BgmAudio>(AUDIO_KEY)

// ---------------------------------------------------------------- 音频输出控制配置
function loadOne<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw) as Partial<T>
    return parsed && typeof parsed === 'object' ? { ...fallback, ...parsed } : fallback
  } catch {
    return fallback
  }
}

let audioOutput: BgmAudioOutputConfig = loadOne(AUDIO_OUTPUT_KEY, DEFAULT_AUDIO_OUTPUT)

const listeners = new Set<() => void>()
function emit(): void {
  for (const listener of listeners) listener()
}
function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useBgmMonitors(): BgmMonitor[] {
  return useSyncExternalStore(subscribe, () => monitors)
}
export function useBgmAudios(): BgmAudio[] {
  return useSyncExternalStore(subscribe, () => audios)
}
export function useBgmAudioOutput(): BgmAudioOutputConfig {
  return useSyncExternalStore(subscribe, () => audioOutput)
}
export function getBgmAudioOutput(): BgmAudioOutputConfig {
  return audioOutput
}
export function updateBgmAudioOutput(patch: Partial<BgmAudioOutputConfig>): void {
  audioOutput = { ...audioOutput, ...patch }
  save(AUDIO_OUTPUT_KEY, audioOutput)
  emit()
}

function persistMonitors(): void {
  const configs = monitors.map(({ runtime: _runtime, ...config }) => config)
  save(MONITORS_KEY, configs)
}
function persistAudios(): void {
  save(AUDIO_KEY, audios)
}

// ---------------------------------------------------------------- 监听器操作
export function addBgmMonitor(input: Pick<BgmMonitorConfig, 'sourceId' | 'sourceName'>): BgmMonitor {
  const monitor: BgmMonitor = {
    id: `bgmon-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    enabled: true,
    area: { ...ZERO_AREA },
    interval: 600,
    rules: [],
    volume: 0.8,
    debounce: true,
    optimize: false,
    ...input,
    runtime: defaultRuntime(),
  }
  monitors = [...monitors, monitor]
  persistMonitors()
  emit()
  return monitor
}

export function removeBgmMonitor(id: string): void {
  monitors = monitors.filter((monitor) => monitor.id !== id)
  persistMonitors()
  emit()
}

export function updateBgmConfig(id: string, patch: Partial<BgmMonitorConfig>): void {
  monitors = monitors.map((monitor) => (monitor.id === id ? { ...monitor, ...patch } : monitor))
  persistMonitors()
  emit()
}

export function updateBgmRuntime(id: string, patch: Partial<BgmMonitorRuntime>): void {
  monitors = monitors.map((monitor) =>
    monitor.id === id ? { ...monitor, runtime: { ...monitor.runtime, ...patch } } : monitor,
  )
  emit()
}

export function clearBgmMonitors(): void {
  monitors = []
  persistMonitors()
  emit()
}

// ---------------------------------------------------------------- 规则操作
export function addBgmRule(monitorId: string, rule: BgmRule): void {
  const monitor = monitors.find((item) => item.id === monitorId)
  if (!monitor) return
  updateBgmConfig(monitorId, { rules: [...monitor.rules, rule] })
}

export function updateBgmRule(monitorId: string, ruleId: string, patch: Partial<BgmRule>): void {
  const monitor = monitors.find((item) => item.id === monitorId)
  if (!monitor) return
  updateBgmConfig(monitorId, {
    rules: monitor.rules.map((rule) => (rule.id === ruleId ? { ...rule, ...patch } : rule)),
  })
}

export function removeBgmRule(monitorId: string, ruleId: string): void {
  const monitor = monitors.find((item) => item.id === monitorId)
  if (!monitor) return
  updateBgmConfig(monitorId, { rules: monitor.rules.filter((rule) => rule.id !== ruleId) })
}

export function getBgmMonitor(id: string): BgmMonitor | undefined {
  return monitors.find((monitor) => monitor.id === id)
}

// ---------------------------------------------------------------- 音频库操作
export function addBgmAudios(items: BgmAudio[]): void {
  if (items.length === 0) return
  audios = [...audios, ...items]
  persistAudios()
  emit()
}

export function renameBgmAudio(id: string, name: string): void {
  audios = audios.map((audio) => (audio.id === id ? { ...audio, name } : audio))
  persistAudios()
  emit()
}

/** 删除音频元数据，并清除所有监听器规则里对它的引用。 */
export function removeBgmAudios(ids: string[]): void {
  const idSet = new Set(ids)
  audios = audios.filter((audio) => !idSet.has(audio.id))
  monitors = monitors.map((monitor) => ({
    ...monitor,
    rules: monitor.rules.map((rule) => (idSet.has(rule.audioId) ? { ...rule, audioId: '' } : rule)),
  }))
  persistAudios()
  persistMonitors()
  emit()
}
