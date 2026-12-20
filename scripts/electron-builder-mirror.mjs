/**
 * electron-builder 包装脚本：默认走国内镜像下载 Electron 与构建工具链
 * （GitHub Releases 直连在国内网络下经常卡到超时）。
 *
 * 已导出的同名环境变量优先，不会被覆盖：
 * - ELECTRON_MIRROR                    Electron 发行包镜像
 * - ELECTRON_BUILDER_BINARIES_MIRROR   winCodeSign / nsis 等构建工具镜像
 *
 * 用法：node scripts/electron-builder-mirror.mjs --mac --config electron-builder.yml
 */
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import process from 'node:process'

process.env.ELECTRON_MIRROR ||= 'https://npmmirror.com/mirrors/electron/'
process.env.ELECTRON_BUILDER_BINARIES_MIRROR ||= 'https://npmmirror.com/mirrors/electron-builder-binaries/'

const args = process.argv.slice(2)
const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', 'electron-builder', 'cli.js')
const result = spawnSync(process.execPath, [cli, ...args], { stdio: 'inherit' })
process.exit(result.status ?? 1)
