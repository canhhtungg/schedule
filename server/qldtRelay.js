import { timingSafeEqual } from 'node:crypto'

export const DEFAULT_QLDT_UPSTREAM = 'https://qldt.actvn.edu.vn'
export const MAX_RELAY_REQUEST_BYTES = 1024 * 1024

const ALLOWED_METHODS = new Set(['GET', 'POST', 'HEAD'])
const FORWARDED_REQUEST_HEADERS = [
  'accept',
  'accept-language',
  'cache-control',
  'content-type',
  'cookie',
  'pragma',
  'user-agent',
]

function secretsMatch(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || !expected) return false
  const a = Buffer.from(provided, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

function headerValue(headers, name) {
  const value = headers?.[name] ?? headers?.[name.toLowerCase()]
  return Array.isArray(value) ? value[0] : (typeof value === 'string' ? value : '')
}

function isAllowedQldtPath(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith('/') || rawUrl.startsWith('//')) return false
  if (rawUrl === '/') return true
  return /^\/cmcsoft\.iu\.web\.info(?:\/|$)/i.test(rawUrl)
}

function rewriteHeaderUrlToUpstream(rawValue, upstreamOrigin) {
  if (!rawValue) return ''
  try {
    const parsed = new URL(rawValue)
    return `${upstreamOrigin}${parsed.pathname}${parsed.search}${parsed.hash}`
  } catch {
    return upstreamOrigin
  }
}

function rewriteRedirectLocation(locationValue, upstreamOrigin) {
  if (!locationValue) return ''
  try {
    const parsed = new URL(locationValue, upstreamOrigin)
    if (parsed.origin === upstreamOrigin || /^qldt\.actvn\.edu\.vn$/i.test(parsed.hostname)) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`
    }
    return locationValue
  } catch {
    return locationValue
  }
}

function samePathSchemeUpgradeUrl(currentUrl, locationValue) {
  if (!locationValue) return ''
  try {
    const cur = new URL(currentUrl)
    const next = new URL(locationValue, cur)
    if (
      cur.protocol !== next.protocol
      && cur.hostname.toLowerCase() === next.hostname.toLowerCase()
      && cur.pathname.toLowerCase() === next.pathname.toLowerCase()
      && cur.search === next.search
    ) {
      return next.toString()
    }
    return ''
  } catch {
    return ''
  }
}

function sanitizeSetCookie(cookieStr) {
  return String(cookieStr || '')
    .replace(/;\s*domain=[^;]*/gi, '')
    .replace(/;\s*secure\b/gi, '')
}

async function readRequestBody(req, maxBytes) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      const err = new Error('Request body too large')
      err.status = 413
      throw err
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v)
  res.end(JSON.stringify(payload))
}

export function createQldtRelayHandler({
  upstreamBaseUrl = DEFAULT_QLDT_UPSTREAM,
  secret = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 20_000,
  maxBodyBytes = MAX_RELAY_REQUEST_BYTES,
} = {}) {
  const normalizedUpstream = String(upstreamBaseUrl || DEFAULT_QLDT_UPSTREAM).trim().replace(/\/+$/, '')
  const upstreamOrigin = new URL(normalizedUpstream).origin
  const expectedSecret = typeof secret === 'string' ? secret.trim() : ''

  return async function qldtRelayHandler(req, res) {
    const method = (req.method || 'GET').toUpperCase()
    const rawUrl = req.url || '/'

    if (rawUrl === '/health' || rawUrl === '/health/') {
      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }, { allow: 'GET, HEAD' })
      }
      return sendJson(res, 200, {
        ok: true,
        service: 'qldt-relay',
        upstream: normalizedUpstream,
        authRequired: Boolean(expectedSecret),
      })
    }

    if (expectedSecret) {
      const provided = headerValue(req.headers, 'x-qldt-relay-secret')
      if (!secretsMatch(provided, expectedSecret)) {
        return sendJson(
          res,
          401,
          { code: 'RELAY_UNAUTHORIZED', message: 'Unauthorized relay request.' },
          { 'x-qldt-relay-error': 'unauthorized' }
        )
      }
    }

    if (!ALLOWED_METHODS.has(method)) {
      return sendJson(res, 405, { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' }, { allow: 'GET, POST, HEAD' })
    }

    if (!isAllowedQldtPath(rawUrl)) {
      return sendJson(res, 403, { code: 'PATH_NOT_ALLOWED', message: 'Path is not allowed by QLDT relay.' })
    }

    let targetUrl
    try {
      targetUrl = new URL(rawUrl, upstreamOrigin)
      if (targetUrl.origin !== upstreamOrigin) {
        return sendJson(res, 403, { code: 'PATH_NOT_ALLOWED', message: 'Target origin mismatch.' })
      }
    } catch {
      return sendJson(res, 400, { code: 'INVALID_URL', message: 'Invalid request path.' })
    }

    const forwardHeaders = {}
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const val = headerValue(req.headers, name)
      if (val) forwardHeaders[name] = val
    }
    const rawOrigin = headerValue(req.headers, 'origin')
    if (rawOrigin) forwardHeaders.origin = upstreamOrigin
    const rawReferer = headerValue(req.headers, 'referer')
    if (rawReferer) forwardHeaders.referer = rewriteHeaderUrlToUpstream(rawReferer, upstreamOrigin)

    let body
    if (method === 'POST') {
      try {
        body = await readRequestBody(req, maxBodyBytes)
      } catch (err) {
        return sendJson(res, err.status || 400, { code: 'BODY_ERROR', message: err.message || 'Invalid request body.' })
      }
    }

    let upstreamRes
    try {
      upstreamRes = await fetchImpl(targetUrl.toString(), {
        method,
        headers: forwardHeaders,
        body: method === 'POST' ? body : undefined,
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError'
      return sendJson(res, isTimeout ? 504 : 502, {
        code: isTimeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_UNAVAILABLE',
        message: isTimeout ? 'QLĐT phản hồi quá chậm qua relay.' : 'Relay không kết nối được tới máy chủ QLĐT.',
      })
    }

    const rawBytes = Buffer.from(await upstreamRes.arrayBuffer())
    res.statusCode = upstreamRes.status
    res.setHeader('cache-control', 'no-store')

    const contentType = upstreamRes.headers.get('content-type')
    if (contentType) res.setHeader('content-type', contentType)
    const contentDisposition = upstreamRes.headers.get('content-disposition')
    if (contentDisposition) res.setHeader('content-disposition', contentDisposition)
    const location = upstreamRes.headers.get('location')
    if (location) res.setHeader('location', rewriteRedirectLocation(location, upstreamOrigin))

    const rawCookies = typeof upstreamRes.headers.getSetCookie === 'function'
      ? upstreamRes.headers.getSetCookie()
      : (upstreamRes.headers.get('set-cookie') ? [upstreamRes.headers.get('set-cookie')] : [])
    if (rawCookies.length > 0) {
      res.setHeader('set-cookie', rawCookies.map(sanitizeSetCookie))
    }

    res.end(method === 'HEAD' ? undefined : rawBytes)
  }
}

export function parseTryCloudflareUrl(text) {
  const match = String(text || '').match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i)
  return match ? match[0].toLowerCase() : ''
}

export async function registerTunnelWithRouter({
  routerUrl,
  tunnelUrl,
  secret,
  fetchImpl = globalThis.fetch,
  timeoutMs = 10_000,
}) {
  const base = String(routerUrl || '').trim().replace(/\/+$/, '')
  if (!base || !tunnelUrl || !secret) throw new Error('Missing routerUrl, tunnelUrl, or secret')
  const res = await fetchImpl(`${base}/__register`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-qldt-relay-secret': secret,
    },
    body: JSON.stringify({ url: tunnelUrl }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!res.ok) {
    const detail = await res.text().catch(() => '')
    throw new Error(`Router registration failed (HTTP ${res.status}): ${detail.slice(0, 160)}`)
  }
  return res.json().catch(() => ({ ok: true }))
}

export async function unregisterTunnelWithRouter({
  routerUrl,
  secret,
  fetchImpl = globalThis.fetch,
  timeoutMs = 5_000,
}) {
  const base = String(routerUrl || '').trim().replace(/\/+$/, '')
  if (!base || !secret) return
  try {
    await fetchImpl(`${base}/__register`, {
      method: 'DELETE',
      headers: { 'x-qldt-relay-secret': secret },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    // best-effort cleanup on shutdown
  }
}

export async function waitForTunnelReady({
  tunnelUrl,
  fetchImpl = globalThis.fetch,
  maxAttempts = 12,
  delayMs = 2000,
  timeoutMs = 5000,
}) {
  const base = String(tunnelUrl || '').trim().replace(/\/+$/, '')
  if (!base) return false
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const res = await fetchImpl(`${base}/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (res.ok) return true
    } catch {
      // DNS or edge still propagating
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, delayMs))
    }
  }
  return false
}

export async function executeBrokerJob(job, {
  upstreamBaseUrl = DEFAULT_QLDT_UPSTREAM,
  fetchImpl = globalThis.fetch,
  timeoutMs = 20_000,
} = {}) {
  const reqId = String(job?.reqId || '')
  const method = String(job?.method || 'GET').toUpperCase()
  const rawPath = String(job?.path || '/')
  const normalizedUpstream = String(upstreamBaseUrl || DEFAULT_QLDT_UPSTREAM).trim().replace(/\/+$/, '')
  const upstreamOrigin = new URL(normalizedUpstream).origin

  if (!ALLOWED_METHODS.has(method)) {
    return { reqId, status: 405, headers: { 'content-type': 'application/json' }, setCookies: [], bodyBase64: Buffer.from('{"code":"METHOD_NOT_ALLOWED"}').toString('base64') }
  }
  if (!isAllowedQldtPath(rawPath)) {
    return { reqId, status: 403, headers: { 'content-type': 'application/json' }, setCookies: [], bodyBase64: Buffer.from('{"code":"PATH_NOT_ALLOWED"}').toString('base64') }
  }

  const targetUrl = new URL(rawPath, upstreamOrigin)
  if (targetUrl.origin !== upstreamOrigin) {
    return { reqId, status: 403, headers: { 'content-type': 'application/json' }, setCookies: [], bodyBase64: Buffer.from('{"code":"PATH_NOT_ALLOWED"}').toString('base64') }
  }

  const forwardHeaders = {}
  const incomingHeaders = job?.headers && typeof job.headers === 'object' ? job.headers : {}
  for (const name of FORWARDED_REQUEST_HEADERS) {
    const val = headerValue(incomingHeaders, name)
    if (val) forwardHeaders[name] = val
  }
  if (headerValue(incomingHeaders, 'origin')) {
    forwardHeaders.origin = upstreamOrigin
  }
  const rawReferer = headerValue(incomingHeaders, 'referer')
  if (rawReferer) {
    forwardHeaders.referer = rewriteHeaderUrlToUpstream(rawReferer, upstreamOrigin)
  }

  const body = method === 'POST' && job?.bodyBase64 ? Buffer.from(job.bodyBase64, 'base64') : undefined

  try {
    let activeTargetUrl = targetUrl.toString()
    let activeOrigin = upstreamOrigin
    let upstreamRes = await fetchImpl(activeTargetUrl, {
      method,
      headers: forwardHeaders,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    })

    const collectedCookies = []
    const collectCookiesFrom = (response) => {
      const list = typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : (response.headers.get('set-cookie') ? [response.headers.get('set-cookie')] : [])
      collectedCookies.push(...list.map(sanitizeSetCookie))
    }
    collectCookiesFrom(upstreamRes)

    if (upstreamRes.status === 301 || upstreamRes.status === 302 || upstreamRes.status === 307 || upstreamRes.status === 308) {
      const upgradeUrl = samePathSchemeUpgradeUrl(activeTargetUrl, upstreamRes.headers.get('location'))
      if (upgradeUrl) {
        activeTargetUrl = upgradeUrl
        activeOrigin = new URL(upgradeUrl).origin
        const upgradedHeaders = { ...forwardHeaders }
        if (upgradedHeaders.origin) upgradedHeaders.origin = activeOrigin
        if (upgradedHeaders.referer) upgradedHeaders.referer = rewriteHeaderUrlToUpstream(upgradedHeaders.referer, activeOrigin)
        upstreamRes = await fetchImpl(activeTargetUrl, {
          method,
          headers: upgradedHeaders,
          body,
          redirect: 'manual',
          signal: AbortSignal.timeout(timeoutMs),
        })
        collectCookiesFrom(upstreamRes)
      }
    }

    const rawBytes = Buffer.from(await upstreamRes.arrayBuffer())
    const outHeaders = {}
    const contentType = upstreamRes.headers.get('content-type')
    if (contentType) outHeaders['content-type'] = contentType
    const contentDisposition = upstreamRes.headers.get('content-disposition')
    if (contentDisposition) outHeaders['content-disposition'] = contentDisposition
    const location = upstreamRes.headers.get('location')
    if (location) outHeaders.location = rewriteRedirectLocation(location, activeOrigin)

    return {
      reqId,
      status: upstreamRes.status,
      headers: outHeaders,
      setCookies: collectedCookies,
      bodyBase64: method === 'HEAD' ? '' : rawBytes.toString('base64'),
    }
  } catch (err) {
    return {
      reqId,
      error: err?.name === 'TimeoutError' || err?.name === 'AbortError'
        ? 'QLĐT phản hồi quá chậm qua máy relay.'
        : 'Máy relay không kết nối được tới QLĐT.',
    }
  }
}
