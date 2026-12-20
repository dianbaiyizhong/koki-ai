import { useSyncExternalStore } from 'react'

export interface Toast {
  msg: string
  kind: 'ok' | 'err'
}

let current: Toast | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

export function notify(msg: string, kind: 'ok' | 'err' = 'ok'): void {
  current = { msg, kind }
  emit()
  window.setTimeout(() => {
    if (current?.msg === msg) {
      current = null
      emit()
    }
  }, 3200)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useToast(): Toast | null {
  return useSyncExternalStore(subscribe, () => current)
}
