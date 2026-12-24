/** BGM 音频文件管理：导入到 userData/bgm 目录，供渲染层以 data URL 播放。 */
import { app, dialog } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import type { BgmAudio } from '../shared/types'

const AUDIO_EXTENSIONS = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'webm']

function audioDir(): string {
  return path.join(app.getPath('userData'), 'bgm')
}

function mimeOf(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase().replace('.', '')
  const map: Record<string, string> = {
    mp3: 'audio/mpeg',
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    aac: 'audio/aac',
    ogg: 'audio/ogg',
    flac: 'audio/flac',
    webm: 'audio/webm',
  }
  return map[ext] ?? 'audio/mpeg'
}

function ensureDir(): void {
  fs.mkdirSync(audioDir(), { recursive: true })
}

/** 打开文件选择器，把选中的音频复制到应用数据目录，返回可持久化的音频元数据。 */
export async function pickAudioFiles(): Promise<BgmAudio[]> {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: '选择背景音乐',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: '音频文件', extensions: AUDIO_EXTENSIONS }],
  })
  if (canceled || filePaths.length === 0) return []

  ensureDir()
  const imported: BgmAudio[] = []
  for (const source of filePaths) {
    const ext = path.extname(source).toLowerCase()
    if (!AUDIO_EXTENSIONS.includes(ext.replace('.', ''))) continue
    const id = `bgm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    const fileName = `${id}${ext}`
    try {
      fs.copyFileSync(source, path.join(audioDir(), fileName))
      imported.push({
        id,
        name: path.basename(source, ext),
        fileName,
        mimeType: mimeOf(source),
        addedAt: Date.now(),
      })
    } catch (error) {
      console.error('[bgm] 导入音频失败', source, error)
    }
  }
  return imported
}

/** 读取音频为 data URL，供渲染层 <audio> 元素直接播放。 */
export function readAudioDataUrl(audio: BgmAudio): string {
  try {
    const file = path.join(audioDir(), path.basename(audio.fileName))
    const buffer = fs.readFileSync(file)
    return `data:${audio.mimeType};base64,${buffer.toString('base64')}`
  } catch (error) {
    console.error('[bgm] 读取音频失败', audio.fileName, error)
    throw new Error(`读取音频失败：${audio.name}`)
  }
}

/** 删除一个或多个音频文件（忽略不存在的文件）。 */
export function deleteAudioFiles(audios: BgmAudio[]): void {
  for (const audio of audios) {
    try {
      fs.unlinkSync(path.join(audioDir(), path.basename(audio.fileName)))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.warn('[bgm] 删除音频失败', audio.fileName, error)
      }
    }
  }
}
