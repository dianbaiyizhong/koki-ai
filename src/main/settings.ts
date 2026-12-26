/** 简单 JSON 配置持久化，放在 userData 下，跨平台通用。 */
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { AppSettings } from '../shared/types'

export const DEFAULT_SETTINGS: AppSettings = {
  backendPort: 8088,
  ocrBackend: 'auto',
  autoClick: false,
  captureInterval: 300,
  minScore: 5,
  theme: 'dark',
  opacity: 0.82,
  cardOpacity: null,
  atlasDir: '',
}

let cache: Partial<AppSettings> | null = null

function settingsFile(): string {
  return path.join(app.getPath('userData'), 'koki-settings.json')
}

export function loadSettings(): Partial<AppSettings> {
  if (cache) return cache
  try {
    cache = JSON.parse(fs.readFileSync(settingsFile(), 'utf-8')) as Partial<AppSettings>
  } catch {
    cache = {}
  }
  return cache
}

export function getSetting<K extends keyof AppSettings>(key: K, fallback: AppSettings[K]): AppSettings[K] {
  const value = loadSettings()[key]
  return value === undefined ? fallback : value
}

export function setSetting<K extends keyof AppSettings>(key: K, value: AppSettings[K]): void {
  const current = loadSettings()
  current[key] = value
  try {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
    fs.writeFileSync(settingsFile(), JSON.stringify(current, null, 2), 'utf-8')
  } catch (error) {
    console.error('[settings] 保存失败', error)
  }
}

export function getAllSettings(): AppSettings {
  return { ...DEFAULT_SETTINGS, ...loadSettings() }
}
