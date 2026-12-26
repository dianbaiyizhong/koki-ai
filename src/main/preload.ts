/** 安全的 contextBridge：渲染层不接触 Node，只走白名单 IPC。 */
import { contextBridge, ipcRenderer } from 'electron'

const invoke = (channel: string, ...args: unknown[]) => ipcRenderer.invoke(channel, ...args)

const api = {
  window: {
    minimize: () => invoke('window:minimize'),
    maximize: () => invoke('window:maximize'),
    close: () => invoke('window:close'),
    focus: (name: string) => invoke('window:focus', name),
  },
  appearance: {
    getTheme: () => invoke('appearance:theme:get'),
    setTheme: (theme: 'dark' | 'light') => invoke('appearance:theme:set', theme),
    getOpacity: () => invoke('window:opacity:get'),
    setOpacity: (value: number) => invoke('window:opacity:set', value),
    getCardOpacity: () => invoke('window:cardOpacity:get'),
    setCardOpacity: (value: number | null) => invoke('window:cardOpacity:set', value),
  },
  settings: {
    getAll: () => invoke('settings:getAll'),
    get: (key: string) => invoke('settings:get', key),
    set: (key: string, value: unknown) => invoke('settings:set', key, value),
  },
  backend: {
    status: () => invoke('backend:status'),
    start: () => invoke('backend:start'),
    restart: () => invoke('backend:restart'),
    baseUrl: () => invoke('backend:baseUrl'),
    onStatus: (callback: (status: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, status: unknown) => callback(status)
      void invoke('backend:onStatus')
      ipcRenderer.on('backend:status', listener)
      return () => ipcRenderer.removeListener('backend:status', listener)
    },
  },
  sources: {
    list: (force?: boolean, withThumbs?: boolean) => invoke('sources:list', force, withThumbs),
  },
  ocr: {
    modelStatus: () => invoke('ocr:modelStatus'),
    downloadModels: () => invoke('ocr:downloadModels'),
    onProgress: (callback: (progress: unknown) => void) => {
      const listener = (_event: Electron.IpcRendererEvent, progress: unknown) => callback(progress)
      ipcRenderer.on('ocr:model-progress', listener)
      return () => ipcRenderer.removeListener('ocr:model-progress', listener)
    },
  },
  app: {
    dataPath: () => invoke('app:dataPath'),
    openDataDir: () => invoke('app:openDataDir'),
  },
  bgm: {
    pickAudio: () => invoke('bgm:pickAudio'),
    readAudio: (audio: unknown) => invoke('bgm:readAudio', audio),
    deleteAudio: (audios: unknown[]) => invoke('bgm:deleteAudio', audios),
  },
  audioControl: {
    status: () => invoke('audioControl:status'),
    setMute: (targets: string[], mute: boolean) => invoke('audioControl:setMute', targets, mute),
    startHelper: () => invoke('audioControl:startHelper'),
    openHelperPage: () => invoke('audioControl:openHelperPage'),
  },
  atlas: {
    status: () => invoke('atlas:status'),
    pickDir: () => invoke('atlas:pickDir'),
    openDir: () => invoke('atlas:openDir'),
  },
}

contextBridge.exposeInMainWorld('koki', api)
