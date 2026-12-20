#!/usr/bin/env node
/** 启动 Electron 开发进程；清掉可能 inherited 的 ELECTRON_RUN_AS_NODE（否则会以纯 Node 运行）。 */
import { spawn } from 'node:child_process'
import electron from 'electron'

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

// 某些受限容器/沙箱环境里 Chromium 自带沙箱无法初始化，可用环境变量临时关闭
const extraArgs = process.env.KOKI_ELECTRON_NO_SANDBOX === '1' ? ['--no-sandbox'] : []

const child = spawn(electron, [...extraArgs, '.'], {
  stdio: 'inherit',
  env,
  shell: process.platform === 'win32',
})
child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal)
  else process.exit(code ?? 0)
})
