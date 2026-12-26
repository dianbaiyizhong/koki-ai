/** 按应用静音/恢复：命中 BGM 关键字时静音游戏音频，保留本应用自定义音乐输出。
 *
 * macOS：通过开源 Background Music.app 的 AppleScript 字典按应用设置 vol（0 静音）。
 * Windows：通过 PowerShell + 内置 WASAPI（IAudioSessionManager2 / ISimpleAudioVolume）按进程静音。
 * 原音量会持久化到 userData，应用启动/退出时尽力恢复，避免游戏变哑。
 */
import { app, shell } from 'electron'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { AudioControlStatus, AudioMuteResult } from '../shared/types'

const execFileAsync = promisify(execFile)

interface SavedVolume {
  /** macOS 为 0~100 原音量，Windows 为原静音状态 */
  value: number | boolean
  app: string
}

interface StateFile {
  platform: string
  saved: SavedVolume[]
}

let saved = new Map<string, SavedVolume>()
let mutedApps: string[] = []
let lastError = ''
let stateLoaded = false

function stateFile(): string {
  return path.join(app.getPath('userData'), 'audio-mute-state.json')
}

function loadState(): void {
  if (stateLoaded) return
  stateLoaded = true
  try {
    const data = JSON.parse(fs.readFileSync(stateFile(), 'utf-8')) as StateFile
    if (data.platform === process.platform && Array.isArray(data.saved)) {
      for (const item of data.saved) {
        if (item && typeof item.app === 'string') saved.set(item.app, item)
      }
    }
  } catch {
    /* 首次运行无状态文件 */
  }
}

function persistState(): void {
  try {
    fs.mkdirSync(path.dirname(stateFile()), { recursive: true })
    const data: StateFile = { platform: process.platform, saved: [...saved.values()] }
    fs.writeFileSync(stateFile(), JSON.stringify(data, null, 2), 'utf-8')
  } catch (error) {
    console.warn('[audio-control] 保存音量状态失败', error)
  }
}

function asLiteral(value: string): string {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
}

function matchesTarget(name: string, targets: string[]): boolean {
  const lower = name.toLowerCase()
  return targets.some((target) => target.trim() && lower.includes(target.trim().toLowerCase()))
}

function collectLines(stdout: string): string[] {
  return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
}

function readableError(error: unknown): string {
  const err = error as { stderr?: string; message?: string }
  const stderr = typeof err?.stderr === 'string' ? err.stderr.trim() : ''
  const msg = stderr || err?.message || String(error)
  const lines = msg.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  const key = lines.find((line) => /error|failed|not found/i.test(line)) ?? lines[0] ?? msg
  return key.slice(0, 220)
}

// ---------------------------------------------------------------- macOS (Background Music)
function macQueryScript(): string {
  return [
    'tell application "Background Music"',
    '  set out to ""',
    '  repeat with a in (every audio application)',
    '    set out to out & (name of a) & "=" & (vol of a) & linefeed',
    '  end repeat',
    '  return out',
    'end tell',
  ].join('\n')
}

async function macQueryApps(): Promise<Map<string, number>> {
  const { stdout } = await execFileAsync('osascript', ['-e', macQueryScript()], { timeout: 15 })
  const result = new Map<string, number>()
  for (const line of collectLines(stdout)) {
    const idx = line.lastIndexOf('=')
    if (idx <= 0) continue
    const name = line.slice(0, idx)
    const vol = Number(line.slice(idx + 1))
    if (Number.isFinite(vol)) result.set(name, vol)
  }
  return result
}

async function macSetMute(targets: string[], mute: boolean): Promise<string[]> {
  const conditions = targets
    .map((target) => `(nm contains ${asLiteral(target.trim())})`)
    .filter((c) => !c.includes('""'))
    .join(' or ')
  if (!conditions) return []

  if (mute) {
    const script = [
      'tell application "Background Music"',
      '  set out to ""',
      '  repeat with a in (every audio application)',
      '    set nm to name of a',
      `    if (${conditions}) then`,
      '      set oldVol to vol of a',
      '      set vol of a to 0',
      '      set out to out & nm & "=" & oldVol & linefeed',
      '    end if',
      '  end repeat',
      '  return out',
      'end tell',
    ].join('\n')
    const { stdout } = await execFileAsync('osascript', ['-e', script], { timeout: 15 })
    const touched: string[] = []
    for (const line of collectLines(stdout)) {
      const idx = line.lastIndexOf('=')
      if (idx <= 0) continue
      const name = line.slice(0, idx)
      const oldVol = Number(line.slice(idx + 1))
      if (!saved.has(name)) saved.set(name, { app: name, value: Number.isFinite(oldVol) ? oldVol : 100 })
      touched.push(name)
    }
    persistState()
    return touched
  }

  // 恢复：逐应用写回最初保存的音量；若没有保存记录则不改动
  const { stdout } = await execFileAsync('osascript', ['-e', macQueryScript()], { timeout: 15 })
  const running = collectLines(stdout).map((line) => line.slice(0, line.lastIndexOf('=')))
  const touched: string[] = []
  for (const name of running) {
    if (!matchesTarget(name, targets)) continue
    const record = saved.get(name)
    if (!record || typeof record.value !== 'number') continue
    const restoreScript = [
      'tell application "Background Music"',
      '  repeat with a in (every audio application)',
      `    if (name of a is ${asLiteral(name)}) then set vol of a to ${Math.round(record.value)}`,
      '  end repeat',
      'end tell',
    ].join('\n')
    await execFileAsync('osascript', ['-e', restoreScript], { timeout: 15 })
    saved.delete(name)
    touched.push(name)
  }
  persistState()
  return touched
}

// ---------------------------------------------------------------- Windows (WASAPI)
const WIN_PS_SCRIPT = String.raw`
param([string]$TargetsJson, [int]$MuteFlag, [string]$RestoreJson)
$ErrorActionPreference = 'Stop'
$targets = @(ConvertFrom-Json $TargetsJson)
$restore = @{}
if ($RestoreJson) {
  foreach ($item in @(ConvertFrom-Json $RestoreJson)) {
    $restore[$item.app] = [bool]$item.value
  }
}

$src = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class KokiAudioSession
{
    [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
    private class MMDeviceEnumerator { }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr ppDevices);
        int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface);
    }

    [ComImport, Guid("BFA971F1-4D5E-40BB-935E-967039BFBEE4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionManager
    {
        int GetAudioSessionControl(ref Guid guid, int flags, out IAudioSessionControl session);
        int GetSimpleAudioVolume(ref Guid guid, int flags, out ISimpleAudioVolume volume);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionManager2 : IAudioSessionManager
    {
        int GetSessionEnumerator(out IAudioSessionEnumerator ppEnum);
    }

    [ComImport, Guid("E2F5F168-3E68-45BE-9257-F31CBBBE3B31"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionEnumerator
    {
        int GetCount(out int count);
        int GetSession(int index, out IAudioSessionControl session);
    }

    [ComImport, Guid("F4B1A599-7266-4319-A8CA-E70ACB11E8CD"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionControl
    {
        int GetState(out int state);
        int GetDisplayName([MarshalAs(UnmanagedType.LPWStr)] out string name);
        int SetDisplayName([MarshalAs(UnmanagedType.LPWStr)] string name, ref Guid ctx);
        int GetIconPath([MarshalAs(UnmanagedType.LPWStr)] out string path);
        int SetIconPath([MarshalAs(UnmanagedType.LPWStr)] string path, ref Guid ctx);
        int GetGroupingParam(out Guid group);
        int SetGroupingParam(ref Guid group, ref Guid ctx);
        int RegisterAudioSessionNotification(IntPtr notifications);
        int UnregisterAudioSessionNotification(IntPtr notifications);
    }

    [ComImport, Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionControl2 : IAudioSessionControl
    {
        int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
        int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)] out string id);
        int GetProcessId(out int pid);
        int IsSystemSoundsSession();
        int SetDuckingPreference(bool optOut);
    }

    [ComImport, Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ISimpleAudioVolume
    {
        int SetMasterVolume(float level, ref Guid ctx);
        int GetMasterVolume(out float level);
        int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid ctx);
        int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
    }

    public static string Apply(string[] targets, bool mute, string[] restoreApps, bool[] restoreMutes)
    {
        var lines = new List<string>();
        var restoreMap = new Dictionary<string, bool>();
        for (int i = 0; i < restoreApps.Length && i < restoreMutes.Length; i++) restoreMap[restoreApps[i]] = restoreMutes[i];

        var en = new MMDeviceEnumerator();
        IMMDevice dev;
        if (en.GetDefaultAudioEndpoint(0, 0, out dev) != 0) return "ERR:no-default-device";
        Guid iidMgr = typeof(IAudioSessionManager2).GUID;
        object mgrObj;
        if (dev.Activate(ref iidMgr, 23, IntPtr.Zero, out mgrObj) != 0) return "ERR:no-session-manager";
        var mgr = (IAudioSessionManager2)mgrObj;
        IAudioSessionEnumerator sessions;
        if (mgr.GetSessionEnumerator(out sessions) != 0) return "ERR:no-enumerator";
        int count;
        sessions.GetCount(out count);
        Guid ctx = Guid.Empty;
        Guid iidVol = typeof(ISimpleAudioVolume).GUID;

        for (int i = 0; i < count; i++)
        {
            IAudioSessionControl ctrl;
            if (sessions.GetSession(i, out ctrl) != 0) continue;
            var ctrl2 = ctrl as IAudioSessionControl2;
            if (ctrl2 == null) continue;
            int pid;
            if (ctrl2.GetProcessId(out pid) != 0 || pid <= 0) continue;
            string procName = "";
            try { procName = System.Diagnostics.Process.GetProcessById(pid).ProcessName; } catch { continue; }
            bool matched = false;
            foreach (var t in targets)
            {
                if (!string.IsNullOrWhiteSpace(t) && procName.ToLowerInvariant().Contains(t.Trim().ToLowerInvariant())) { matched = true; break; }
            }
            if (!mute && restoreMap.ContainsKey(procName)) matched = true;
            if (!matched) continue;

            IntPtr punk = Marshal.GetIUnknownForObject(ctrl);
            IntPtr ppv = IntPtr.Zero;
            try
            {
                if (Marshal.QueryInterface(punk, ref iidVol, out ppv) != 0) continue;
                var vol = (ISimpleAudioVolume)Marshal.GetObjectForIUnknown(ppv);
                bool oldMute;
                vol.GetMute(out oldMute);
                bool desired = mute ? true : (restoreMap.ContainsKey(procName) ? restoreMap[procName] : false);
                vol.SetMute(desired, ref ctx);
                lines.Add(procName + "|" + pid + "|" + (oldMute ? "1" : "0"));
            }
            finally
            {
                if (ppv != IntPtr.Zero) Marshal.Release(ppv);
                Marshal.Release(punk);
            }
        }
        return string.Join("\n", lines);
    }
}
'@

Add-Type -TypeDefinition $src -ErrorAction Stop
$restoreApps = @($restore.Keys | ForEach-Object { [string]$_ })
$restoreMutes = @($restoreApps | ForEach-Object { [bool]$restore[$_] })
$result = [KokiAudioSession]::Apply($targets, ($MuteFlag -eq 1), $restoreApps, $restoreMutes)
if ($result -like 'ERR:*') { throw $result }
Write-Output $result
`

async function winRun(targets: string[], mute: boolean, restoreList: SavedVolume[]): Promise<string[]> {
  const tmp = path.join(app.getPath('temp'), `koki-audio-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.ps1`)
  fs.writeFileSync(tmp, WIN_PS_SCRIPT, 'utf-8')
  try {
    const { stdout } = await execFileAsync('powershell', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', tmp,
      JSON.stringify(targets), mute ? '1' : '0',
      JSON.stringify(restoreList.map((item) => ({ app: item.app, value: item.value }))),
    ], { timeout: 25 })
    const touched = new Set<string>()
    for (const line of collectLines(stdout)) {
      const parts = line.split('|')
      if (parts.length < 3) continue
      const procName = parts[0]
      const wasMuted = parts[2] === '1'
      if (mute) {
        if (!saved.has(procName)) saved.set(procName, { app: procName, value: wasMuted })
      } else {
        saved.delete(procName)
      }
      touched.add(procName)
    }
    persistState()
    return [...touched]
  } finally {
    try { fs.unlinkSync(tmp) } catch { /* ignore */ }
  }
}

// ---------------------------------------------------------------- 统一接口
export async function getAudioControlStatus(): Promise<AudioControlStatus> {
  const status: AudioControlStatus = {
    platform: process.platform,
    available: false,
    reason: '',
    mutedApps: [...mutedApps],
    lastError: lastError,
    hint: '',
  }
  if (process.platform === 'darwin') {
    try {
      await macQueryApps()
      status.available = true
      status.hint = 'Background Music 正在运行，可按应用静音游戏音频'
    } catch {
      status.reason = '未检测到正在运行的 Background Music.app'
      status.hint = '安装：brew install --cask background-music，然后打开该应用并允许麦克风权限'
    }
  } else if (process.platform === 'win32') {
    status.available = true
    status.hint = 'Windows WASAPI 按进程静音已就绪'
  } else {
    status.reason = '当前平台不支持按应用静音'
  }
  return status
}

export async function setAppsMuted(targets: string[], mute: boolean): Promise<AudioMuteResult> {
  const clean = targets.map((t) => t.trim()).filter(Boolean)
  if (clean.length === 0) return { ok: true, mutedApps: [], touched: [] }
  try {
    let touched: string[]
    if (process.platform === 'darwin') {
      touched = await macSetMute(clean, mute)
    } else if (process.platform === 'win32') {
      touched = await winRun(clean, mute, mute ? [] : [...saved.values()])
    } else {
      throw new Error('当前平台不支持按应用静音')
    }
    lastError = ''
    if (mute) mutedApps = [...new Set([...mutedApps, ...touched])]
    else mutedApps = mutedApps.filter((name) => !touched.includes(name))
    return { ok: true, mutedApps: [...mutedApps], touched }
  } catch (error) {
    lastError = readableError(error)
    return { ok: false, mutedApps: [...mutedApps], touched: [], error: lastError }
  }
}

/** 启动 macOS Background Music（用户已安装但尚未运行时可一键拉起）。 */
export async function startAudioHelper(): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== 'darwin') return { ok: false, error: '仅 macOS 需要启动 Background Music' }
  try {
    await execFileAsync('open', ['-a', 'Background Music'], { timeout: 15 })
    return { ok: true }
  } catch (error) {
    return { ok: false, error: readableError(error) }
  }
}

export function openAudioHelperPage(): void {
  void shell.openExternal('https://github.com/kyleneideck/BackgroundMusic/releases')
}

/** 启动时恢复上次异常退出遗留的静音状态。 */
export async function restoreOnLaunch(): Promise<void> {
  loadState()
  if (saved.size === 0) return
  const apps = [...saved.values()]
  try {
    if (process.platform === 'darwin') {
      await macSetMute(apps.map((item) => item.app), false)
    } else if (process.platform === 'win32') {
      await winRun(apps.map((item) => item.app), false, apps)
    }
    mutedApps = []
    lastError = ''
  } catch (error) {
    console.warn('[audio-control] 启动恢复音量失败', error)
  }
}

/** 退出前恢复所有被本应用静音的应用。 */
export async function restoreOnQuit(): Promise<void> {
  if (saved.size === 0) return
  const apps = [...saved.values()]
  try {
    if (process.platform === 'darwin') {
      await macSetMute(apps.map((item) => item.app), false)
    } else if (process.platform === 'win32') {
      await winRun(apps.map((item) => item.app), false, apps)
    }
  } catch (error) {
    console.warn('[audio-control] 退出恢复音量失败', error)
  }
}
