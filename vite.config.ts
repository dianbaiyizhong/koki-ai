import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { fileURLToPath, URL } from 'node:url'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 浏览器预览模式：把工程根 xyq_pets_frames 下的 atlas.json 与序列帧直接提供给前端。 */
function petAtlasPreview(): Plugin {
  const root = fileURLToPath(new URL('./xyq_pets_frames', import.meta.url))
  const mime: Record<string, string> = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.webp': 'image/webp',
    '.json': 'application/json; charset=utf-8',
  }
  const staticPrefixes = [
    '/atlas.json',
    '/神兽/',
    '/普通召唤兽/',
    '/稀有召唤兽/',
    '/泡泡灵仙/',
    '/孩子/',
    '/其他召唤兽/',
  ]

  return {
    name: 'pet-atlas-preview',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url || '').split('?')[0]
        let decoded = ''
        try {
          decoded = decodeURIComponent(pathname)
        } catch {
          return next()
        }
        if (!staticPrefixes.some((p) => decoded === p || decoded.startsWith(p))) return next()

        const target = path.resolve(root, decoded.replace(/^\/+/, ''))
        if (target !== root && !target.startsWith(root + path.sep)) {
          res.statusCode = 403
          res.end('Forbidden')
          return
        }
        if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
          res.statusCode = 404
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ error: 'not_found', path: decoded }))
          return
        }
        const ext = path.extname(target).toLowerCase()
        res.setHeader('Content-Type', mime[ext] || 'application/octet-stream')
        res.setHeader('Cache-Control', ext === '.json' ? 'no-cache' : 'public, max-age=86400')
        fs.createReadStream(target).pipe(res)
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), petAtlasPreview()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  base: './',
  cacheDir: path.join(os.tmpdir(), 'koki-desktop-vite'),
  server: {
    host: '127.0.0.1',
    port: 5178,
    strictPort: true,
    watch: {
      ignored: ['**/resources/backend/**', '**/dist-electron/**', '**/release/**', '**/xyq_pets_frames/**'],
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 2000,
  },
})
