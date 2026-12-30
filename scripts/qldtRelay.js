import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  createQldtRelayHandler,
  DEFAULT_QLDT_UPSTREAM,
  parseTryCloudflareUrl,
  registerTunnelWithRouter,
  unregisterTunnelWithRouter,
} from '../server/qldtRelay.js'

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
const routerUrl = (process.env.QLDT_RELAY_ROUTER_URL || '').trim().replace(/\/+$/, '')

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
let registeredWithRouter = false
let shuttingDown = false

async function registerWithRetry(tunnelUrl) {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      await new Promise((r) => setTimeout(r, attempt === 1 ? 1500 : 2000))
      await registerTunnelWithRouter({ routerUrl, tunnelUrl, secret })
      registeredWithRouter = true
      console.log('')
      console.log('==================================================================')
      console.log(`[qldt-relay] SAN SANG! Da ket noi tunnel vao: ${routerUrl}`)
      console.log('[qldt-relay] Bay gio ban co the mo web/dien thoai bam Dang nhap')
      console.log('[qldt-relay] hoac Cai dat -> Cap nhat lich moi nhat (QLDT).')
      console.log('[qldt-relay] Xong viec bam Ctrl+C (hoac dong cua so nay) de tat.')
      console.log('==================================================================')
      console.log('')
      return
    } catch (err) {
      console.error(`[qldt-relay] Lan thu dang ky ${attempt}/4 that bai:`, err?.message || err)
    }
  }
  console.error('[qldt-relay] Khong dang ky duoc tunnel len Cloudflare Worker. Hay kiem tra mang va thu lai.')
}

async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`\n[qldt-relay] Dang dung (${signal})...`)
  if (registeredWithRouter && routerUrl) {
    await unregisterTunnelWithRouter({ routerUrl, secret })
    console.log('[qldt-relay] Da ngat dang ky tunnel tren Cloudflare Worker.')
  }
  if (tunnelProc && !tunnelProc.killed) {
    tunnelProc.kill('SIGTERM')
  }
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 2000).unref()
}

process.on('SIGINT', () => { void shutdown('SIGINT') })
process.on('SIGTERM', () => { void shutdown('SIGTERM') })

server.listen(port, host, () => {
  console.log(`[qldt-relay] Dang chay tai http://${host}:${port} -> ${upstreamBaseUrl}`)
  console.log('[qldt-relay] Xac thuc x-qldt-relay-secret: DANG BAT')

  if (tunnelToken) {
    console.log('[qldt-relay] Dang khoi dong Cloudflare Named Tunnel (cloudflared)...')
    tunnelProc = spawn('cloudflared', ['tunnel', 'run'], {
      stdio: 'inherit',
      env: { ...process.env, TUNNEL_TOKEN: tunnelToken },
    })
  } else if (routerUrl) {
    console.log(`[qldt-relay] Dang mo Cloudflare Quick Tunnel va tu dong gan vao ${routerUrl}...`)
    tunnelProc = spawn('cloudflared', ['tunnel', '--url', `http://${host}:${port}`, '--no-autoupdate'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: process.env,
    })
    let foundUrl = ''
    const onChunk = (buf) => {
      const text = buf.toString('utf8')
      process.stdout.write(text)
      if (!foundUrl) {
        const parsed = parseTryCloudflareUrl(text)
        if (parsed) {
          foundUrl = parsed
          console.log(`[qldt-relay] Da nhan Quick Tunnel: ${parsed}`)
          void registerWithRetry(parsed)
        }
      }
    }
    tunnelProc.stdout.on('data', onChunk)
    tunnelProc.stderr.on('data', onChunk)
  } else {
    console.log('[qldt-relay] Chua co CLOUDFLARE_TUNNEL_TOKEN hoac QLDT_RELAY_ROUTER_URL trong .env.relay.')
    console.log('[qldt-relay] Xem huong dan trong docs/qldt-cloudflare-tunnel.md')
  }

  if (tunnelProc) {
    tunnelProc.on('error', (err) => {
      console.error('[qldt-relay] Khong chay duoc `cloudflared` (hay cai dat cloudflared truoc):', err.message)
    })
    tunnelProc.on('exit', (code) => {
      if (!shuttingDown && code !== null && code !== 0) {
        console.error(`[qldt-relay] cloudflared da dung voi ma loi ${code}.`)
      }
    })
  }
})
