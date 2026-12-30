import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  createQldtRelayHandler,
  DEFAULT_QLDT_UPSTREAM,
  executeBrokerJob,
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
const rawUpstream = (process.env.QLDT_UPSTREAM_URL || DEFAULT_QLDT_UPSTREAM).trim().replace(/\/+$/, '')
const upstreamBaseUrl = /^http:\/\/qldt\.actvn\.edu\.vn$/i.test(rawUpstream) ? 'https://qldt.actvn.edu.vn' : rawUpstream
const secret = (process.env.QLDT_RELAY_SECRET || '').trim()
const tunnelToken = (process.env.CLOUDFLARE_TUNNEL_TOKEN || '').trim()
const routerUrl = (process.env.QLDT_RELAY_ROUTER_URL || '').trim().replace(/\/+$/, '')

if (!secret) {
  console.error('[qldt-relay] Thieu bien QLDT_RELAY_SECRET trong .env.relay (bat buoc de bao ve IP nha ban).')
  console.error('[qldt-relay] Tao ma ngau nhien bang lenh:')
  console.error('  node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'hex\'))"')
  console.error('[qldt-relay] Sau do luu vao file .env.relay (xem mau .env.relay.example).')
  process.exit(1)
}

let shuttingDown = false
let tunnelProc = null
let server = null

async function runDirectBrokerAgent() {
  console.log(`[qldt-relay] Dang ket noi truc tiep toi Cloudflare Worker: ${routerUrl}`)
  console.log(`[qldt-relay] Dich QLDT: ${upstreamBaseUrl} (khong can cloudflared / khong can mo cong)`)

  let announcedReady = false

  const workerLoop = async (workerId) => {
    while (!shuttingDown) {
      try {
        const pollRes = await fetch(`${routerUrl}/__poll`, {
          method: 'GET',
          headers: { 'x-qldt-relay-secret': secret },
          signal: AbortSignal.timeout(30_000),
        })

        if (pollRes.status === 401) {
          console.error('[qldt-relay] LOI: Sai QLDT_RELAY_SECRET giua .env.relay va Cloudflare Worker!')
          process.exit(1)
        }

        if (!announcedReady && (pollRes.status === 200 || pollRes.status === 204)) {
          announcedReady = true
          console.log('')
          console.log('==================================================================')
          console.log(`[qldt-relay] SAN SANG! Da ket noi truc tiep vao: ${routerUrl}`)
          console.log('[qldt-relay] Bay gio ban co the mo web/dien thoai bam Dang nhap')
          console.log('[qldt-relay] hoac Cai dat -> Cap nhat lich moi nhat (QLDT).')
          console.log('[qldt-relay] Xong viec bam Ctrl+C (hoac dong cua so nay) de tat.')
          console.log('==================================================================')
          console.log('')
        }

        if (pollRes.status === 204) continue
        if (!pollRes.ok) {
          console.error(`[qldt-relay] [w${workerId}] Poll tra ve HTTP ${pollRes.status}, thu lai sau 2s...`)
          await new Promise((r) => setTimeout(r, 2000))
          continue
        }

        const job = await pollRes.json()
        if (!job?.reqId) continue

        // Handle job asynchronously so this worker immediately goes back to polling
        void (async () => {
          const started = Date.now()
          const reply = await executeBrokerJob(job, { upstreamBaseUrl })
          const ms = Date.now() - started
          const statusLabel = reply.error ? `ERR: ${reply.error}` : `HTTP ${reply.status}`
          const locLabel = reply.headers?.location ? ` -> ${reply.headers.location}` : ''
          console.log(`[qldt-relay] ${job.method} ${job.path} -> ${statusLabel}${locLabel} (${ms}ms)`)
          try {
            await fetch(`${routerUrl}/__reply`, {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                'x-qldt-relay-secret': secret,
              },
              body: JSON.stringify(reply),
              signal: AbortSignal.timeout(15_000),
            })
          } catch (replyErr) {
            console.error('[qldt-relay] Khong gui duoc phan hoi ve Worker:', replyErr?.message || replyErr)
          }
        })()
      } catch (err) {
        if (shuttingDown) break
        if (err?.name !== 'TimeoutError' && err?.name !== 'AbortError') {
          console.error(`[qldt-relay] [w${workerId}] Mat ket noi tam thoi:`, err?.message || err)
          await new Promise((r) => setTimeout(r, 2000))
        }
      }
    }
  }

  // First check /health to confirm Worker is reachable immediately
  try {
    const h = await fetch(`${routerUrl}/health`, { signal: AbortSignal.timeout(8000) })
    if (h.ok) {
      announcedReady = true
      console.log('')
      console.log('==================================================================')
      console.log(`[qldt-relay] SAN SANG! Da ket noi truc tiep vao: ${routerUrl}`)
      console.log('[qldt-relay] Bay gio ban co the mo web/dien thoai bam Dang nhap')
      console.log('[qldt-relay] hoac Cai dat -> Cap nhat lich moi nhat (QLDT).')
      console.log('[qldt-relay] Xong viec bam Ctrl+C (hoac dong cua so nay) de tat.')
      console.log('==================================================================')
      console.log('')
    }
  } catch (err) {
    console.error('[qldt-relay] Canh bao: Khong kiem tra duoc /health luc khoi dong:', err?.message || err)
  }

  await Promise.all([workerLoop(1), workerLoop(2)])
}

async function shutdown(signal) {
  if (shuttingDown) return
  shuttingDown = true
  console.log(`\n[qldt-relay] Dang dung (${signal})...`)
  if (routerUrl && !tunnelToken) {
    try {
      await fetch(`${routerUrl}/__disconnect`, {
        method: 'POST',
        headers: { 'x-qldt-relay-secret': secret },
        signal: AbortSignal.timeout(3000),
      })
    } catch {
      // ignore disconnect error
    }
  }
  if (tunnelProc && !tunnelProc.killed) {
    tunnelProc.kill('SIGTERM')
  }
  if (server) {
    server.close(() => process.exit(0))
  } else {
    process.exit(0)
  }
  setTimeout(() => process.exit(0), 2000).unref()
}

process.on('SIGINT', () => { void shutdown('SIGINT') })
process.on('SIGTERM', () => { void shutdown('SIGTERM') })

if (routerUrl && !tunnelToken) {
  void runDirectBrokerAgent()
} else {
  const handler = createQldtRelayHandler({
    upstreamBaseUrl,
    secret,
  })
  server = createServer((req, res) => {
    handler(req, res).catch((err) => {
      console.error('[qldt-relay] Unhandled error:', err?.message || err)
      if (!res.headersSent) {
        res.statusCode = 500
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.end(JSON.stringify({ code: 'RELAY_INTERNAL_ERROR', message: 'Internal relay error.' }))
      }
    })
  })
  server.listen(port, host, () => {
    console.log(`[qldt-relay] Dang chay tai http://${host}:${port} -> ${upstreamBaseUrl}`)
    console.log('[qldt-relay] Xac thuc x-qldt-relay-secret: DANG BAT')
    if (tunnelToken) {
      console.log('[qldt-relay] Dang khoi dong Cloudflare Named Tunnel (HTTP/2)...')
      tunnelProc = spawn('cloudflared', ['tunnel', '--protocol', 'http2', 'run'], {
        stdio: 'inherit',
        env: { ...process.env, TUNNEL_TOKEN: tunnelToken },
      })
      tunnelProc.on('error', (err) => {
        console.error('[qldt-relay] Khong chay duoc `cloudflared`:', err.message)
      })
    } else {
      console.log('[qldt-relay] Chua co QLDT_RELAY_ROUTER_URL hoac CLOUDFLARE_TUNNEL_TOKEN trong .env.relay.')
    }
  })
}
