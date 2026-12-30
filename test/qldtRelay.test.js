import assert from 'node:assert/strict'
import test from 'node:test'
import { Readable } from 'node:stream'
import { createQldtRelayHandler } from '../server/qldtRelay.js'

function mockReq(method, url, headers = {}, body = '') {
  const stream = Readable.from(body ? [Buffer.from(body)] : [])
  stream.method = method
  stream.url = url
  stream.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  return stream
}

function mockRes() {
  const headers = {}
  const chunks = []
  return {
    statusCode: 0,
    headers,
    setHeader(name, value) {
      headers[name.toLowerCase()] = value
    },
    end(chunk) {
      if (chunk !== undefined) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
      this.body = Buffer.concat(chunks)
    },
  }
}

test('GET /health returns relay status without exposing secret', async () => {
  const handler = createQldtRelayHandler({
    secret: 'super-secret-relay-key',
    upstreamBaseUrl: 'http://qldt.actvn.edu.vn',
  })
  const res = mockRes()
  await handler(mockReq('GET', '/health'), res)
  assert.equal(res.statusCode, 200)
  const payload = JSON.parse(res.body.toString('utf8'))
  assert.equal(payload.ok, true)
  assert.equal(payload.service, 'qldt-relay')
  assert.equal(payload.upstream, 'http://qldt.actvn.edu.vn')
  assert.doesNotMatch(res.body.toString('utf8'), /super-secret-relay-key/)
})

test('rejects requests with missing or invalid x-qldt-relay-secret', async () => {
  let upstreamCalls = 0
  const handler = createQldtRelayHandler({
    secret: 'expected-secret',
    fetchImpl: async () => {
      upstreamCalls += 1
      return new Response('ok')
    },
  })

  const missing = mockRes()
  await handler(mockReq('GET', '/CMCSoft.IU.Web.Info/Login.aspx'), missing)
  assert.equal(missing.statusCode, 401)
  assert.equal(missing.headers['x-qldt-relay-error'], 'unauthorized')

  const wrong = mockRes()
  await handler(mockReq('GET', '/CMCSoft.IU.Web.Info/Login.aspx', { 'x-qldt-relay-secret': 'wrong-secret' }), wrong)
  assert.equal(wrong.statusCode, 401)
  assert.equal(upstreamCalls, 0)
})

test('rejects non-QLDT paths and open-proxy attempts', async () => {
  let upstreamCalls = 0
  const handler = createQldtRelayHandler({
    secret: 'secret-123',
    fetchImpl: async () => {
      upstreamCalls += 1
      return new Response('ok')
    },
  })

  for (const badPath of ['/admin', '/etc/passwd', '//evil.com/CMCSoft.IU.Web.Info/Login.aspx', '/https://evil.com/']) {
    const res = mockRes()
    await handler(mockReq('GET', badPath, { 'x-qldt-relay-secret': 'secret-123' }), res)
    assert.equal(res.statusCode, 403, `Expected 403 for ${badPath}`)
  }
  assert.equal(upstreamCalls, 0)
})

test('forwards QLDT POST cleanly, strips proxy headers, rewrites absolute redirects and Set-Cookie Domain', async () => {
  let capturedUrl = ''
  let capturedInit = null
  const handler = createQldtRelayHandler({
    secret: 'relay-key-999',
    upstreamBaseUrl: 'http://qldt.actvn.edu.vn',
    fetchImpl: async (url, init) => {
      capturedUrl = String(url)
      capturedInit = init
      const headers = new Headers()
      headers.set('location', 'http://qldt.actvn.edu.vn/CMCSoft.IU.Web.Info/Home.aspx?ok=1')
      headers.append('set-cookie', 'ASP.NET_SessionId=abc123; Domain=qldt.actvn.edu.vn; Path=/; Secure; HttpOnly')
      return new Response('', { status: 302, headers })
    },
  })

  const req = mockReq(
    'POST',
    '/CMCSoft.IU.Web.Info/Login.aspx',
    {
      'x-qldt-relay-secret': 'relay-key-999',
      'content-type': 'application/x-www-form-urlencoded',
      origin: 'https://qldt-relay.example.com',
      referer: 'https://qldt-relay.example.com/CMCSoft.IU.Web.Info/Login.aspx',
      cookie: 'ASP.NET_SessionId=init',
      'x-forwarded-for': '1.2.3.4',
      'cf-connecting-ip': '5.6.7.8',
    },
    'txtUserName=AT210153&txtPassword=test'
  )
  const res = mockRes()
  await handler(req, res)

  assert.equal(capturedUrl, 'http://qldt.actvn.edu.vn/CMCSoft.IU.Web.Info/Login.aspx')
  assert.equal(capturedInit.method, 'POST')
  assert.equal(capturedInit.redirect, 'manual')
  assert.equal(capturedInit.headers.origin, 'http://qldt.actvn.edu.vn')
  assert.equal(capturedInit.headers.referer, 'http://qldt.actvn.edu.vn/CMCSoft.IU.Web.Info/Login.aspx')
  assert.equal(capturedInit.headers.cookie, 'ASP.NET_SessionId=init')
  assert.equal(capturedInit.headers['x-qldt-relay-secret'], undefined)
  assert.equal(capturedInit.headers['x-forwarded-for'], undefined)
  assert.equal(capturedInit.headers['cf-connecting-ip'], undefined)

  assert.equal(res.statusCode, 302)
  assert.equal(res.headers.location, '/CMCSoft.IU.Web.Info/Home.aspx?ok=1')
  const setCookies = Array.isArray(res.headers['set-cookie']) ? res.headers['set-cookie'] : [res.headers['set-cookie']]
  assert.equal(setCookies.length, 1)
  assert.doesNotMatch(setCookies[0], /Domain=/i)
  assert.doesNotMatch(setCookies[0], /;\s*Secure\b/i)
  assert.match(setCookies[0], /ASP\.NET_SessionId=abc123/)
})

test('streams binary Excel response intact through relay', async () => {
  const binary = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00])
  const handler = createQldtRelayHandler({
    secret: 'bin-secret',
    fetchImpl: async () => new Response(binary, {
      status: 200,
      headers: {
        'content-type': 'application/vnd.ms-excel',
        'content-disposition': 'attachment; filename="tkb.xls"',
      },
    }),
  })

  const res = mockRes()
  await handler(mockReq('POST', '/CMCSoft.IU.Web.Info/Reports/Form/StudentTimeTable.aspx', { 'x-qldt-relay-secret': 'bin-secret' }, 'btnView=1'), res)
  assert.equal(res.statusCode, 200)
  assert.equal(res.headers['content-type'], 'application/vnd.ms-excel')
  assert.deepEqual(res.body, binary)
})

test('parseTryCloudflareUrl extracts quick tunnel URL from cloudflared output', async () => {
  const { parseTryCloudflareUrl } = await import('../server/qldtRelay.js')
  const sampleLog = '2026-12-30T04:55:00Z INF |  https://solar-ocean-42.trycloudflare.com  |'
  assert.equal(parseTryCloudflareUrl(sampleLog), 'https://solar-ocean-42.trycloudflare.com')
  assert.equal(parseTryCloudflareUrl('no url here'), '')
})

test('registerTunnelWithRouter and unregisterTunnelWithRouter authenticate with x-qldt-relay-secret', async () => {
  const { registerTunnelWithRouter, unregisterTunnelWithRouter } = await import('../server/qldtRelay.js')
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body })
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  await registerTunnelWithRouter({
    routerUrl: 'https://kma-qldt-relay.canhtung-kma.workers.dev/',
    tunnelUrl: 'https://solar-ocean-42.trycloudflare.com',
    secret: 'sec-123',
    fetchImpl,
  })
  await unregisterTunnelWithRouter({
    routerUrl: 'https://kma-qldt-relay.canhtung-kma.workers.dev',
    secret: 'sec-123',
    fetchImpl,
  })

  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'https://kma-qldt-relay.canhtung-kma.workers.dev/__register')
  assert.equal(calls[0].method, 'POST')
  assert.equal(calls[0].headers['x-qldt-relay-secret'], 'sec-123')
  assert.deepEqual(JSON.parse(calls[0].body), { url: 'https://solar-ocean-42.trycloudflare.com' })

  assert.equal(calls[1].url, 'https://kma-qldt-relay.canhtung-kma.workers.dev/__register')
  assert.equal(calls[1].method, 'DELETE')
  assert.equal(calls[1].headers['x-qldt-relay-secret'], 'sec-123')
})

test('waitForTunnelReady retries until public tunnel /health returns 200 OK', async () => {
  const { waitForTunnelReady } = await import('../server/qldtRelay.js')
  let attempts = 0
  const fetchImpl = async (url) => {
    attempts += 1
    assert.equal(String(url), 'https://demo-live.trycloudflare.com/health')
    if (attempts < 3) throw new Error('ENOTFOUND')
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }

  const ready = await waitForTunnelReady({
    tunnelUrl: 'https://demo-live.trycloudflare.com',
    fetchImpl,
    maxAttempts: 5,
    delayMs: 1,
  })
  assert.equal(ready, true)
  assert.equal(attempts, 3)
})

test('executeBrokerJob forwards job to QLĐT, rewrites redirect/cookies, and encodes binary response', async () => {
  const { executeBrokerJob } = await import('../server/qldtRelay.js')
  let captured = null
  const fetchImpl = async (url, init) => {
    captured = { url: String(url), init }
    const headers = new Headers()
    headers.set('content-type', 'text/html; charset=utf-8')
    headers.set('location', 'http://qldt.actvn.edu.vn/CMCSoft.IU.Web.Info/Home.aspx')
    headers.append('set-cookie', 'ASP.NET_SessionId=xyz; Domain=qldt.actvn.edu.vn; Path=/; Secure')
    return new Response('<html>OK</html>', { status: 302, headers })
  }

  const reply = await executeBrokerJob(
    {
      reqId: 'job-1',
      method: 'POST',
      path: '/CMCSoft.IU.Web.Info/Login.aspx',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://kma-qldt-relay.canhtung-kma.workers.dev',
        referer: 'https://kma-qldt-relay.canhtung-kma.workers.dev/CMCSoft.IU.Web.Info/Login.aspx',
      },
      bodyBase64: Buffer.from('a=1').toString('base64'),
    },
    { upstreamBaseUrl: 'http://qldt.actvn.edu.vn', fetchImpl }
  )

  assert.equal(captured.url, 'http://qldt.actvn.edu.vn/CMCSoft.IU.Web.Info/Login.aspx')
  assert.equal(captured.init.headers.origin, 'http://qldt.actvn.edu.vn')
  assert.equal(captured.init.headers.referer, 'http://qldt.actvn.edu.vn/CMCSoft.IU.Web.Info/Login.aspx')
  assert.equal(reply.reqId, 'job-1')
  assert.equal(reply.status, 302)
  assert.equal(reply.headers.location, '/CMCSoft.IU.Web.Info/Home.aspx')
  assert.equal(reply.setCookies.length, 1)
  assert.doesNotMatch(reply.setCookies[0], /Domain=|Secure/i)
  assert.equal(Buffer.from(reply.bodyBase64, 'base64').toString('utf8'), '<html>OK</html>')
})

test('executeBrokerJob follows same-path HTTP-to-HTTPS 301 upgrade without looping', async () => {
  const { executeBrokerJob } = await import('../server/qldtRelay.js')
  const seenUrls = []
  const fetchImpl = async (url) => {
    const urlStr = String(url)
    seenUrls.push(urlStr)
    if (urlStr.startsWith('http://')) {
      return new Response('', {
        status: 301,
        headers: { location: 'https://qldt.actvn.edu.vn/CMCSoft.IU.Web.Info/Login.aspx' },
      })
    }
    return new Response('<form><input name="__VIEWSTATE" value="ok"></form>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  }

  const reply = await executeBrokerJob(
    { reqId: 'job-301', method: 'GET', path: '/CMCSoft.IU.Web.Info/Login.aspx', headers: {} },
    { upstreamBaseUrl: 'http://qldt.actvn.edu.vn', fetchImpl }
  )

  assert.equal(reply.status, 200)
  assert.deepEqual(seenUrls, [
    'http://qldt.actvn.edu.vn/CMCSoft.IU.Web.Info/Login.aspx',
    'https://qldt.actvn.edu.vn/CMCSoft.IU.Web.Info/Login.aspx',
  ])
  assert.match(Buffer.from(reply.bodyBase64, 'base64').toString('utf8'), /__VIEWSTATE/)
})
