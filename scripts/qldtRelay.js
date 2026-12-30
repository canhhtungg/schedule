import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createQldtRelayHandler, DEFAULT_QLDT_UPSTREAM } from '../server/qldtRelay.js'

function loadEnvFile(filePath) {
  if (!existsSync(filePath)) return
  const raw = readFileSync(filePath, 'utf8')
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const key = trimmed.slice(0, eq).trim()
    let val = trimmed.slice(eq + 1).trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    if (!process.env[key]) process.env[key] = val
  }
}

loadEnvFile(resolve(process.cwd(), '.env.relay'))
loadEnvFile(resolve(process.cwd(), '.env'))

const host = process.env.QLDT_RELAY_HOST || '127.0.0.1'
const port = Number(process.env.QLDT_RELAY_PORT || 8787)
const upstreamBaseUrl = process.env.QLDT_UPSTREAM_URL || DEFAULT_QLDT_UPSTREAM
const secret = (process.env.QLDT_RELAY_SECRET || '').trim()
const tunnelToken = (process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim()

if (!secret) {
  console.error('[qldt-relay] Thiếu biến QLDT_RELAY_SECRET trong .env.relay (bắt buộc để bảo vệ IP nhà bạn).')
  console.error('[qldt-relay] Tạo mã ngẫu nhiên bằng lệnh:')
  console.error('  node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'hex\'))"')
  console.error('[qldt-relay] Sau đó lưu vào file .env.relay (xem mẫu .env.relay.example).')
  process.exit(1)
}

const handler = createQldtRelayHandler({
  upstreamBaseUrl,
  secret,
})

const server = createServer((req, res) => {
  handler(req, res).catch((err) => {
    console.error('[qldt-relay] Unhandled error:', err?.message || err)
    if (!res.headersSent) {
      res.statusCode = 500
      res.setHeader('content-type', 'application/json; charset=utf-8')
      res.end(JSON.stringify({ code: 'RELAY_INTERNAL_ERROR', message: 'Internal relay error.' }))
    }
  })
})

let tunnelProc = null

function shutdown(signal) {
  console.log(`\n[qldt-relay] Đang dừng (${signal})...`)
  if (tunnelProc && !tunnelProc.killed) {
    tunnelProc.kill('SIGTERM')
  }
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 2000).unref()
}

process.on('SIGINT', () => shutdown('SIGINT'))
process.on('SIGTERM', () => shutdown('SIGTERM'))

server.listen(port, host, () => {
  console.log(`[qldt-relay] Đang chạy tại http://${host}:${port} -> ${upstreamBaseUrl}`)
  console.log('[qldt-relay] Xác thực x-qldt-relay-secret: ĐANG BẬT')

  if (tunnelToken) {
    console.log('[qldt-relay] Đang khởi động Cloudflare Named Tunnel (cloudflared)...')
    tunnelProc = spawn('cloudflared', ['tunnel', 'run'], {
      stdio: 'inherit',
      env: { ...process.env, TUNNEL_TOKEN: tunnelToken },
    })
    tunnelProc.on('error', (err) => {
      console.error('[qldt-relay] Không chạy được `cloudflared` (hãy cài đặt cloudflared trước):', err.message)
    })
    tunnelProc.on('exit', (code) => {
      if (code !== null && code !== 0) {
        console.error(`[qldt-relay] cloudflared đã dừng với mã lỗi ${code}.`)
      }
    })
  } else {
    console.log('[qldt-relay] Chưa có CLOUDFLARE_TUNNEL_TOKEN trong .env.relay.')
    console.log(`[qldt-relay] Chạy Cloudflare Tunnel ở cửa sổ khác: cloudflared tunnel run (hoặc xem docs/qldt-cloudflare-tunnel.md)`)
  }
  console.log('[qldt-relay] Khi cập nhật lịch trên web/điện thoại xong, nhấn Ctrl+C để tắt.')
})
