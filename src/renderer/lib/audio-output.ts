/** 多个 BGM 监听器共享一套「静音游戏音频」状态：任一命中即静音，全部释放才恢复。 */
import type { AudioMuteResult, BgmAudioOutputConfig } from '../../shared/types'
import { api, isPreview } from '../api'

const active = new Set<string>()
let muted = false
let lastTargets: string[] = []
let queue: Promise<unknown> = Promise.resolve()

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn)
  queue = run.catch(() => {})
  return run
}

function effectiveTargets(config: BgmAudioOutputConfig): string[] {
  return config.enabled ? config.targets.map((item) => item.trim()).filter(Boolean) : []
}

function targetKey(targets: string[]): string {
  return targets.join('\u0000')
}

/** 更新某个监听器的静音诉求；返回实际执行的 IPC 结果，无变化时为 null。 */
export function syncAudioMute(
  monitorId: string,
  wantMute: boolean,
  config: BgmAudioOutputConfig,
): Promise<AudioMuteResult | null> {
  if (isPreview) return Promise.resolve(null)
  const targets = effectiveTargets(config)
  if (wantMute && targets.length > 0) active.add(monitorId)
  else active.delete(monitorId)
  lastTargets = targets
  const shouldMute = targets.length > 0 && active.size > 0
  if (shouldMute === muted) return Promise.resolve(null)
  return enqueue(async () => {
    const result = await api.audioControl.setMute(targets, shouldMute)
    if (result.ok) muted = shouldMute
    return result
  })
}

/** 配置（开关或目标应用）变更后重算静音状态，必要时先恢复旧目标再静音新目标。 */
export function reapplyAudioMute(config: BgmAudioOutputConfig): Promise<AudioMuteResult | null> {
  if (isPreview) return Promise.resolve(null)
  const targets = effectiveTargets(config)
  return enqueue(async () => {
    if (muted && targetKey(lastTargets) !== targetKey(targets) && lastTargets.length > 0) {
      await api.audioControl.setMute(lastTargets, false)
      muted = false
    }
    lastTargets = targets
    const shouldMute = targets.length > 0 && active.size > 0
    if (shouldMute === muted) return null
    const result = await api.audioControl.setMute(targets, shouldMute)
    if (result.ok) muted = shouldMute
    return result
  })
}

/** 停用或清空监听器时释放所有静音会话，恢复游戏音量。 */
export function releaseAllAudioMute(config: BgmAudioOutputConfig): Promise<AudioMuteResult | null> {
  if (isPreview) return Promise.resolve(null)
  active.clear()
  if (!muted) return Promise.resolve(null)
  return enqueue(async () => {
    const result = await api.audioControl.setMute(lastTargets, false)
    if (result.ok) muted = false
    return result
  })
}

export function isAudioMuted(): boolean {
  return muted
}
