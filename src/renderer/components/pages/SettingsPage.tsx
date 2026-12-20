import { useEffect, useState } from 'react'
import { Settings2, Server, RotateCw, Cpu, FolderOpen, Info, ScanText, CircleCheck, CircleX, Download } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Card, CardHeader, CardTitle, CardDescription, CardContent } from '../ui/card'
import { Switch } from '../ui/switch'
import { Button } from '../ui/button'
import type { AppSettings, BackendStatus, ModelDownloadProgress, OcrModelStatus } from '../../../shared/types'
import { api, isPreview } from '../../api'
import { notify } from '../../toast'

const OCR_OPTIONS: { value: AppSettings['ocrBackend']; label: string; note: string }[] = [
  { value: 'auto', label: '自动（推荐）', note: 'macOS 用 ocrmac，Windows 用 rapidocr' },
  { value: 'ocrmac', label: 'ocrmac', note: '仅 macOS 可用，调用系统 Vision 框架' },
  { value: 'rapidocr', label: 'rapidocr', note: 'ONNX Runtime，跨平台' },
  { value: 'paddle', label: 'paddleocr', note: 'PaddlePaddle 推理（约 2.7 版），需环境内已安装' },
]

interface OcrSelfTest {
  ok: boolean
  backend: string
  expected: string
  recognized: string
  elapsedMs: number
  error: string
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<AppSettings | null>(null)
  const [backend, setBackend] = useState<BackendStatus | null>(null)
  const [pythonPath, setPythonPath] = useState('')
  const [busy, setBusy] = useState(false)
  const [selfTesting, setSelfTesting] = useState(false)
  const [selfTest, setSelfTest] = useState<OcrSelfTest | null>(null)
  const [models, setModels] = useState<OcrModelStatus | null>(null)
  const [dlProgress, setDlProgress] = useState<ModelDownloadProgress | null>(null)

  useEffect(() => {
    void api.ocr.modelStatus().then(setModels)
    return api.ocr.onProgress((progress) => setDlProgress(progress.done ? null : progress))
  }, [])

  useEffect(() => {
    void api.settings.getAll().then(setSettings)
    const off = api.backend.onStatus(setBackend)
    return off
  }, [])

  async function patch<K extends keyof AppSettings>(key: K, value: AppSettings[K], restart = false) {
    setSettings((current) => (current ? { ...current, [key]: value } : current))
    try {
      await api.settings.set(key, value)
      if (restart) await restartService()
    } catch (error) {
      notify(String(error), 'err')
    }
  }

  async function runOcrSelfTest() {
    if (isPreview) {
      notify('预览模式下不会真正调用后端')
      return
    }
    setSelfTesting(true)
    setSelfTest(null)
    try {
      const baseUrl = await api.backend.baseUrl()
      const res = await fetch(`${baseUrl}/ocr/selftest`).then((r) => r.json())
      const data = (res && typeof res === 'object' && 'data' in res ? res.data : res) as OcrSelfTest
      setSelfTest(data)
      notify(data?.ok ? 'OCR 自检通过' : 'OCR 自检未通过', data?.ok ? 'ok' : 'err')
    } catch (error) {
      setSelfTest({ ok: false, backend: '', expected: '', recognized: '', elapsedMs: 0, error: String(error) })
    } finally {
      setSelfTesting(false)
    }
  }

  async function downloadOcrModels() {
    setDlProgress({ name: '准备中', received: 0, total: 0, done: false })
    try {
      const status = await api.ocr.downloadModels()
      setModels(status)
      notify('模型下载完成，重启答题服务后生效', 'ok')
    } catch (error) {
      notify(String(error), 'err')
    } finally {
      setDlProgress(null)
    }
  }

  async function restartService() {
    if (isPreview) {
      notify('预览模式下不会真正重启服务')
      return
    }
    setBusy(true)
    try {
      await api.backend.restart()
      notify('答题服务已重启')
    } catch (error) {
      notify(String(error), 'err')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="h-full min-h-0 overflow-y-auto pr-1">
      <div className="mx-auto max-w-[920px] space-y-4 pb-2">
        <div className="flex items-center gap-2">
          <Settings2 className="size-[18px] text-primary" />
          <h2 className="text-base font-semibold">设置</h2>
          <span className="text-[11px] text-muted-foreground">OCR 引擎与答题服务</span>
        </div>

        <Card className="border-border/70 bg-card/40">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Server className="size-4 text-primary" />
              答题服务
              <span
                className={cn(
                  'rounded px-1.5 py-0.5 text-[10px] font-normal',
                  backend?.state === 'ready'
                    ? 'bg-emerald-500/10 text-emerald-400'
                    : backend?.state === 'error'
                      ? 'bg-destructive/10 text-destructive'
                      : 'bg-primary/10 text-primary',
                )}
              >
                {backend?.state ?? 'starting'}
              </span>
            </CardTitle>
            <CardDescription>
              FastAPI + 题库检索由 Electron 主进程托管；端口 {backend?.port ?? settings?.backendPort ?? 8088}，OCR 引擎 {backend?.ocrBackend ?? '—'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <p className="text-[11px] text-muted-foreground">{backend?.message ?? '正在连接…'}</p>
              <Button variant="outline" size="sm" onClick={() => void restartService()} disabled={busy}>
                <RotateCw className={cn('size-3.5', busy && 'animate-spin')} />
                重启服务
              </Button>
            </div>
            <div className="max-h-32 overflow-y-auto rounded-lg border border-border/60 bg-background/40 p-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
              {(backend?.logs ?? []).length === 0 ? (
                <span>暂无日志</span>
              ) : (
                backend?.logs.map((line, index) => (
                  <div key={index} className="truncate">
                    {line}
                  </div>
                ))
              )}
            </div>
          </CardContent>
        </Card>

        <Card className="border-border/70 bg-card/40">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Cpu className="size-4 text-primary" />OCR 引擎
            </CardTitle>
            <CardDescription>修改后需要重启答题服务才生效。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-2">
              {OCR_OPTIONS.map((option) => {
                const active = settings?.ocrBackend === option.value
                return (
                  <button
                    key={option.value}
                    onClick={() => void patch('ocrBackend', option.value)}
                    className={cn(
                      'flex items-center justify-between rounded-lg border px-3 py-2.5 text-left transition-all',
                      active
                        ? 'border-primary/50 bg-primary/12'
                        : 'border-border/60 bg-background/40 hover:border-border hover:bg-accent/40',
                    )}
                  >
                    <span className={cn('text-xs font-medium', active ? 'text-foreground' : 'text-muted-foreground')}>
                      {option.label}
                    </span>
                    <span className="text-[10px] text-muted-foreground">{option.note}</span>
                  </button>
                )
              })}
            </div>
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5">
              <div>
                <p className="text-xs font-medium">OCR 自检</p>
                <p className="mt-0.5 text-[10px] text-muted-foreground">
                  生成一张中文测试图走一遍真实识别，验证引擎是否正常
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => void runOcrSelfTest()} disabled={selfTesting}>
                <ScanText className={cn('size-3.5', selfTesting && 'animate-pulse')} />
                {selfTesting ? '检测中…' : '开始检测'}
              </Button>
            </div>
            {selfTest && (
              <div
                className={cn(
                  'space-y-1.5 rounded-lg border p-3 text-[11px] leading-relaxed',
                  selfTest.ok
                    ? 'border-emerald-500/40 bg-emerald-500/8 text-emerald-400'
                    : 'border-destructive/40 bg-destructive/8 text-destructive',
                )}
              >
                <p className="flex items-center gap-1.5 font-medium">
                  {selfTest.ok ? (
                    <CircleCheck className="size-3.5" />
                  ) : (
                    <CircleX className="size-3.5" />
                  )}
                  {selfTest.ok
                    ? `识别正常 · ${selfTest.backend} · 耗时 ${selfTest.elapsedMs}ms（首次检测含引擎加载，偏长属正常）`
                    : `自检未通过 · 耗时 ${selfTest.elapsedMs}ms`}
                </p>
                <p className="break-all text-muted-foreground">期望文本：{selfTest.expected}</p>
                <p className="break-all text-muted-foreground">识别结果：{selfTest.recognized || '（空）'}</p>
                {selfTest.error && <p className="break-all text-destructive">错误：{selfTest.error}</p>}
              </div>
            )}
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-background/40 px-3 py-2.5">
              <div className="min-w-0">
                <p className="flex items-center gap-1.5 text-xs font-medium">
                  rapidocr 精度模型
                  {models?.det && models?.rec ? (
                    <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-normal text-emerald-400">server 版已就绪</span>
                  ) : (
                    <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-normal text-primary">未安装 · 当前 mobile 版</span>
                  )}
                </p>
                <p className="mt-0.5 truncate text-[10px] text-muted-foreground" title={models?.dir}>
                  {dlProgress
                    ? `正在下载 ${dlProgress.name}${dlProgress.total ? ` · ${Math.round((dlProgress.received / dlProgress.total) * 100)}%` : ''}`
                    : 'PP-OCRv4 server 版（约 204MB），识别精度明显高于内置轻量版；下载后重启答题服务生效'}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void downloadOcrModels()}
                disabled={models?.downloading || Boolean(dlProgress)}
              >
                <Download className="size-3.5" />
                {dlProgress ? '下载中…' : models?.det && models?.rec ? '重新下载' : '下载模型'}
              </Button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="block">
                <span className="mb-1.5 block text-xs text-muted-foreground">后端端口</span>
                <input
                  type="number"
                  value={settings?.backendPort ?? 8088}
                  onChange={(event) => void patch('backendPort', Number(event.target.value))}
                  className="h-9 w-full rounded-md border border-input bg-background/60 px-3 text-xs"
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs text-muted-foreground">抓帧间隔（毫秒）</span>
                <input
                  type="number"
                  min={100}
                  step={50}
                  value={settings?.captureInterval ?? 300}
                  onChange={(event) => void patch('captureInterval', Number(event.target.value))}
                  className="h-9 w-full rounded-md border border-input bg-background/60 px-3 text-xs"
                />
              </label>
            </div>
            <label className="block">
              <span className="mb-1.5 block text-xs text-muted-foreground">Python 解释器路径（可选，留空自动探测）</span>
              <input
                value={pythonPath}
                onChange={(event) => setPythonPath(event.target.value)}
                onBlur={() => void api.settings.set('pythonPath', pythonPath)}
                placeholder="例如 /Users/you/miniconda3/envs/rapidocr/bin/python"
                className="h-9 w-full rounded-md border border-input bg-background/60 px-3 text-xs"
              />
            </label>
          </CardContent>
        </Card>

        <Card className="border-border/70 bg-card/40">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2">
              <Info className="size-4 text-primary" />答题行为
            </CardTitle>
            <CardDescription>每个窗口还可以单独开关自动点击与设置坐标偏移。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium">启用自动点击</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">识别到答案后自动点击选项；关闭则只显示答案</p>
              </div>
              <Switch
                checked={settings?.autoClick ?? true}
                onCheckedChange={(checked) => void patch('autoClick', checked)}
              />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium">最低可信分</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">低于该分数的检索结果不参与自动点击</p>
              </div>
              <input
                type="number"
                min={0}
                step={0.5}
                value={settings?.minScore ?? 5}
                onChange={(event) => void patch('minScore', Number(event.target.value))}
                className="h-8 w-20 rounded-md border border-input bg-background/60 px-2 text-xs"
              />
            </div>
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-medium">配置与日志目录</p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">监视器配置、主题、题库缓存</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => void api.app.openDataDir()}>
                <FolderOpen className="size-3.5" />
                打开
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
