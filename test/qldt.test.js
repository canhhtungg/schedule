import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as XLSX from '@e965/xlsx'
import { fetchQldtSchedule, loginQldt, QldtError } from '../server/qldt.js'

const hidden = (state) => `<input type="hidden" name="__VIEWSTATE" value="${state}">
  <input type="hidden" name="__VIEWSTATEGENERATOR" value="GEN-${state}">
  <input type="hidden" name="__EVENTVALIDATION" value="VALID-${state}">
  <input type="hidden" name="__EVENTTARGET" value="">
  <input type="hidden" name="__EVENTARGUMENT" value="">
  <input type="hidden" name="__LASTFOCUS" value="">`

function timetablePage({ state, selectedSemester, selectedTerm }) {
  const semesters = [
    ['new', '1_2026_2027'],
    ['old', '3_2025_2026'],
  ].map(([value, label]) => `<option value="${value}"${value === selectedSemester ? ' selected' : ''}>${label}</option>`).join('')
  const terms = (selectedSemester === 'new' ? [['1', '1'], ['2', '2']] : [['5', '5']])
    .map(([value, label]) => `<option value="${value}"${value === selectedTerm ? ' selected' : ''}>${label}</option>`).join('')
  return `<html><form>${hidden(state)}
    <select name="drpSemester">${semesters}</select>
    <select name="drpTerm">${terms}</select>
    <select name="drpType"><option value="A" selected>Hiển thị theo học phần</option></select>
    <input type="submit" name="btnView" value="Xuất file Excel">
  </form><table id="gridRegistered"></table></html>`
}

function workbookResponse() {
  const sheet = {
    B9: { t: 's', v: 'Giảng viên' }, B10: { t: 's', v: 'Giảng viên mẫu' },
    F10: { t: 's', v: 'AT101 - Môn học học kỳ mới' },
    G10: { t: 's', v: 'Từ 28/09/2026 đến 05/10/2026: Thứ 2 tiết 1,2,3 tại P.401' },
    '!ref': 'A1:G10',
  }
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'TKB')
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx' })
}

test('selects the newest semester and its latest term using successive WebForms postbacks', async () => {
  const calls = []
  const fetchImpl = async (_url, init = {}) => {
    const method = init.method || 'GET'
    if (method === 'GET' && _url.endsWith('/Login.aspx')) {
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    if (method === 'POST' && _url.endsWith('/Login.aspx')) {
      return new Response('<span id="PageHeader1_lblUserFullName">Sinh viên</span>', { headers: { 'content-type': 'text/html' } })
    }
    if (method === 'GET') return new Response(timetablePage({ state: 'initial', selectedSemester: 'old', selectedTerm: '5' }), { headers: { 'content-type': 'text/html' } })

    const fields = new URLSearchParams(init.body)
    calls.push(fields)
    if (fields.get('__EVENTTARGET') === 'drpSemester') {
      assert.equal(fields.get('drpSemester'), 'new')
      assert.equal(fields.get('__VIEWSTATE'), 'initial')
      return new Response(timetablePage({ state: 'semester', selectedSemester: 'new', selectedTerm: '1' }), { headers: { 'content-type': 'text/html' } })
    }
    if (fields.get('__EVENTTARGET') === 'drpTerm') {
      assert.equal(fields.get('drpTerm'), '2')
      assert.equal(fields.get('__VIEWSTATE'), 'semester')
      return new Response(timetablePage({ state: 'term', selectedSemester: 'new', selectedTerm: '2' }), { headers: { 'content-type': 'text/html' } })
    }
    assert.equal(fields.get('btnView'), 'Xuất file Excel')
    assert.equal(fields.get('drpSemester'), 'new')
    assert.equal(fields.get('drpTerm'), '2')
    assert.equal(fields.get('__VIEWSTATE'), 'term')
    return new Response(workbookResponse(), { headers: { 'content-type': 'application/vnd.ms-excel' } })
  }
  const logs = []
  const events = await fetchQldtSchedule('student', 'secret', {
    fetchImpl,
    logger: { info: (...args) => logs.push(args) },
  })

  assert.equal(calls.length, 3)
  assert.equal(events.length, 2)
  assert.ok(events.every((event) => event.title.includes('Môn học học kỳ mới')))
  assert.equal(logs.length, 2)
  assert.doesNotMatch(JSON.stringify(logs), /secret|student|VIEWSTATE|VALID-/)
})

test('fails clearly when the timetable page has no semester dropdown', async () => {
  const fetchImpl = async (_url, init = {}) => {
    const url = String(_url)
    if (url.endsWith('/Login.aspx') && (init.method || 'GET') === 'GET') {
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    if (url.endsWith('/Login.aspx')) return new Response('<span id="PageHeader1_lblUserFullName">Sinh viên</span>', { headers: { 'content-type': 'text/html' } })
    return new Response(`<form>${hidden('initial')}<select name="drpTerm"><option value="1">1</option></select></form>`, { headers: { 'content-type': 'text/html' } })
  }

  await assert.rejects(fetchQldtSchedule('student', 'secret', { fetchImpl }), (error) => {
    assert.ok(error instanceof QldtError)
    assert.equal(error.code, 'SEMESTER_DROPDOWN_NOT_FOUND')
    return true
  })
})

test('loginQldt hashes password with MD5 when Login.aspx uses onblur md5 and retries raw on rejection', async () => {
  const expectedMd5 = createHash('md5').update('secret', 'utf8').digest('hex')
  const submittedPasswords = []

  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET'
    if (String(url).endsWith('/Login.aspx') && method === 'GET') {
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword" onblur="md5(this);"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    const fields = new URLSearchParams(init.body)
    submittedPasswords.push(fields.get('txtPassword'))
    if (fields.get('txtPassword') === expectedMd5) {
      return new Response('<span id="PageHeader1_lblUserFullName">Sinh viên</span>', { headers: { 'content-type': 'text/html' } })
    }
    return new Response(`<form>${hidden('login-2')}<input name="txtUserName"><input name="txtPassword" onblur="md5(this);"><span id="lblErrorInfo">Mật khẩu không đúng!</span></form>`, { headers: { 'content-type': 'text/html' } })
  }

  await loginQldt('student', 'secret', { fetchImpl })
  assert.deepEqual(submittedPasswords, [expectedMd5])

  // Also test fallback when server expects raw password despite onblur="md5(this);"
  const fallbackPasswords = []
  const fallbackFetch = async (url, init = {}) => {
    const method = init.method || 'GET'
    if (String(url).endsWith('/Login.aspx') && method === 'GET') {
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword" onblur="md5(this);"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    const fields = new URLSearchParams(init.body)
    fallbackPasswords.push(fields.get('txtPassword'))
    if (fields.get('txtPassword') === 'secret') {
      return new Response('<span id="PageHeader1_lblUserFullName">Sinh viên</span>', { headers: { 'content-type': 'text/html' } })
    }
    return new Response(`<form>${hidden('login-retry')}<input name="txtUserName"><input name="txtPassword" onblur="md5(this);"><span id="lblErrorInfo">Mật khẩu không đúng!</span></form>`, { headers: { 'content-type': 'text/html' } })
  }

  await loginQldt('student', 'secret', { fetchImpl: fallbackFetch })
  assert.deepEqual(fallbackPasswords, [expectedMd5, 'secret'])

  // Surfaces #lblErrorInfo detail when both attempts fail
  const rejectFetch = async (url, init = {}) => {
    if (String(url).endsWith('/Login.aspx') && (init.method || 'GET') === 'GET') {
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword" onblur="md5(this);"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    return new Response(`<form>${hidden('login-fail')}<input name="txtUserName"><input name="txtPassword"><span id="lblErrorInfo">Mật khẩu không đúng!</span></form>`, { headers: { 'content-type': 'text/html' } })
  }

  await assert.rejects(loginQldt('student', 'wrong', { fetchImpl: rejectFetch }), (error) => {
    assert.ok(error instanceof QldtError)
    assert.equal(error.code, 'INVALID_CREDENTIALS')
    assert.match(error.message, /Mật khẩu không đúng!/)
    return true
  })
})

test('falls back to an earlier semester when the newest semester has no drpTerm options yet', async () => {
  const pageHtml = ({ state, selectedSemester, terms, selectedTerm }) => {
    const semesters = [
      ['next', '2_2026_2027'],
      ['curr', '1_2026_2027'],
    ].map(([value, label]) => `<option value="${value}"${value === selectedSemester ? ' selected' : ''}>${label}</option>`).join('')
    const termHtml = terms
      .map(([value, label]) => `<option value="${value}"${value === selectedTerm ? ' selected' : ''}>${label}</option>`)
      .join('')
    return `<html><form>${hidden(state)}
      <select name="drpSemester">${semesters}</select>
      <select name="drpTerm">${termHtml}</select>
      <select name="drpType"><option value="A" selected>Hiển thị theo học phần</option></select>
      <input type="submit" name="btnView" value="Xuất file Excel">
    </form></html>`
  }

  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET'
    if (String(url).endsWith('/Login.aspx') && method === 'GET') {
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    if (String(url).endsWith('/Login.aspx')) {
      return new Response('<span id="PageHeader1_lblUserFullName">Sinh viên</span>', { headers: { 'content-type': 'text/html' } })
    }
    if (method === 'GET') {
      return new Response(pageHtml({ state: 's0', selectedSemester: 'next', terms: [] }), { headers: { 'content-type': 'text/html' } })
    }
    const fields = new URLSearchParams(init.body)
    if (fields.get('__EVENTTARGET') === 'drpSemester' && fields.get('drpSemester') === 'next') {
      return new Response(pageHtml({ state: 's1', selectedSemester: 'next', terms: [] }), { headers: { 'content-type': 'text/html' } })
    }
    if (fields.get('__EVENTTARGET') === 'drpSemester' && fields.get('drpSemester') === 'curr') {
      return new Response(pageHtml({ state: 's2', selectedSemester: 'curr', terms: [['1', '1']], selectedTerm: '1' }), { headers: { 'content-type': 'text/html' } })
    }
    if (fields.get('__EVENTTARGET') === 'drpTerm') {
      return new Response(pageHtml({ state: 's3', selectedSemester: 'curr', terms: [['1', '1']], selectedTerm: '1' }), { headers: { 'content-type': 'text/html' } })
    }
    return new Response(workbookResponse(), { headers: { 'content-type': 'application/vnd.ms-excel' } })
  }

  const events = await fetchQldtSchedule('student', 'secret', {
    fetchImpl,
    logger: { info: () => {} },
  })
  assert.equal(events.length, 2)
})

test('fetchQldtSchedule defaults to first non-empty option when selected attribute is omitted and falls back to HTTPS', async () => {
  const seenUrls = []
  const noSelectedHtml = (state) => `<html><form>${hidden(state)}
    <select name="drpSemester"><option value="sem1">1_2026_2027</option></select>
    <select name="drpTerm"><option value="1">1</option></select>
    <select name="drpType"><option value="A">Hiển thị theo học phần</option></select>
    <input type="submit" name="btnView" value="Xuất file Excel">
  </form></html>`

  const fetchImpl = async (url, init = {}) => {
    const urlStr = String(url)
    seenUrls.push(urlStr)
    if (urlStr.startsWith('http://')) {
      throw new Error('ECONNREFUSED')
    }
    const method = init.method || 'GET'
    if (urlStr.endsWith('/Login.aspx') && method === 'GET') {
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    if (urlStr.endsWith('/Login.aspx')) {
      return new Response('<span id="PageHeader1_lblUserFullName">Sinh viên</span>', { headers: { 'content-type': 'text/html' } })
    }
    if (method === 'GET') {
      return new Response(noSelectedHtml('s0'), { headers: { 'content-type': 'text/html' } })
    }
    const fields = new URLSearchParams(init.body)
    if (fields.get('__EVENTTARGET') === 'drpSemester' || fields.get('__EVENTTARGET') === 'drpTerm') {
      return new Response(noSelectedHtml('s1'), { headers: { 'content-type': 'text/html' } })
    }
    return new Response(workbookResponse(), { headers: { 'content-type': 'application/vnd.ms-excel' } })
  }

  const events = await fetchQldtSchedule('student', 'secret', {
    fetchImpl,
    logger: { info: () => {} },
  })
  assert.equal(events.length, 2)
  assert.ok(seenUrls.some((u) => u.startsWith('http://')))
  assert.ok(seenUrls.some((u) => u.startsWith('https://')))
})

test('formFields omits disabled controls and empty selects to satisfy ASP.NET EventValidation', async () => {
  const { formFields } = await import('../server/qldt.js')
  const html = `<form>
    <input type="hidden" name="__VIEWSTATE" value="vs1" />
    <input type="text" name="disabledInput" value="nope" disabled="disabled" />
    <select name="drpCourseMark"></select>
    <select name="drpDisabled" disabled><option value="1" selected>One</option></select>
    <select name="drpCourse"><option value="C1" selected>Course 1</option></select>
    <input type="checkbox" name="chkKeep" value="1" checked="checked" />
    <input type="checkbox" name="chkSkip" value="1" />
  </form>`
  const fields = formFields(html)
  assert.equal(fields.get('__VIEWSTATE'), 'vs1')
  assert.equal(fields.get('drpCourse'), 'C1')
  assert.equal(fields.get('chkKeep'), '1')
  assert.equal(fields.has('chkSkip'), false)
  assert.equal(fields.has('disabledInput'), false)
  assert.equal(fields.has('drpCourseMark'), false)
  assert.equal(fields.has('drpDisabled'), false)
})

test('fetchQldtSchedule detects QLĐT 403 VPN/IP block and fails fast without redundant retries', async () => {
  let calls = 0
  const blockedHtml = `<!DOCTYPE html><html><head><title>403 - Access Denied</title></head><body>
    <h1>403 - Access Denied</h1>
    <p>Please turn off your VPN or proxy to continue.</p>
    <p class="vn" lang="vi">Vui lòng tắt VPN hoặc Proxy để tiếp tục truy cập.</p>
  </body></html>`

  const fetchImpl = async () => {
    calls += 1
    return new Response(blockedHtml, { status: 403, headers: { 'content-type': 'text/html' } })
  }

  await assert.rejects(fetchQldtSchedule('AT210153', 'secret', { fetchImpl }), (error) => {
    assert.ok(error instanceof QldtError)
    assert.equal(error.code, 'UPSTREAM_IP_BLOCKED')
    assert.match(error.message, /403/)
    assert.match(error.message, /VPN|IP/i)
    return true
  })
  assert.equal(calls, 1)
})

test('fetchQldtSchedule uses configured QLDT_BASE_URL override when provided via env', async () => {
  const seenUrls = []
  const fetchImpl = async (url) => {
    seenUrls.push(String(url))
    return new Response('<html><h1>403 - Access Denied</h1><p>Please turn off your VPN or proxy</p></html>', {
      status: 403,
      headers: { 'content-type': 'text/html' },
    })
  }

  await assert.rejects(
    fetchQldtSchedule('AT210153', 'secret', {
      fetchImpl,
      env: { QLDT_BASE_URL: 'https://relay.example.vn///' },
    }),
    (error) => error instanceof QldtError && error.code === 'UPSTREAM_IP_BLOCKED'
  )
  assert.deepEqual(seenUrls, ['https://relay.example.vn/CMCSoft.IU.Web.Info/Login.aspx'])
})

test('fetchQldtSchedule attaches x-qldt-relay-secret only to custom relay and reports RELAY_OFFLINE on HTTP 530', async () => {
  const seenHeaders = []
  const fetchImpl = async (_url, init = {}) => {
    seenHeaders.push(init.headers || {})
    return new Response('<html><title>Cloudflare Tunnel error</title><body>Error 1033</body></html>', {
      status: 530,
      headers: { 'content-type': 'text/html' },
    })
  }

  await assert.rejects(
    fetchQldtSchedule('AT210153', 'secret', {
      fetchImpl,
      env: {
        QLDT_BASE_URL: 'https://qldt-relay.example.com',
        QLDT_RELAY_SECRET: 'my-relay-token',
      },
    }),
    (error) => {
      assert.ok(error instanceof QldtError)
      assert.equal(error.code, 'RELAY_OFFLINE')
      assert.match(error.message, /tắt|relay/i)
      return true
    }
  )
  assert.equal(seenHeaders.length, 1)
  assert.equal(seenHeaders[0]['x-qldt-relay-secret'], 'my-relay-token')
})

test('fetchQldtSchedule reports RELAY_UNAUTHORIZED when relay rejects secret', async () => {
  const fetchImpl = async () => new Response('{"code":"RELAY_UNAUTHORIZED"}', {
    status: 401,
    headers: { 'content-type': 'application/json', 'x-qldt-relay-error': 'unauthorized' },
  })

  await assert.rejects(
    fetchQldtSchedule('AT210153', 'secret', {
      fetchImpl,
      env: {
        QLDT_BASE_URL: 'https://qldt-relay.example.com',
        QLDT_RELAY_SECRET: 'wrong-token',
      },
    }),
    (error) => {
      assert.ok(error instanceof QldtError)
      assert.equal(error.code, 'RELAY_UNAUTHORIZED')
      return true
    }
  )
})

test('fetchQldtSchedule resolves *.workers.dev router via /__active and sends QLĐT requests directly to active trycloudflare tunnel', async () => {
  const seenRequests = []
  const fetchImpl = async (url, init = {}) => {
    const urlStr = String(url)
    seenRequests.push({ url: urlStr, method: init.method || 'GET', secret: init.headers?.['x-qldt-relay-secret'] })
    if (urlStr === 'https://kma-qldt-relay.canhtung-kma.workers.dev/__active') {
      return new Response(JSON.stringify({ ok: true, url: 'https://live-demo.trycloudflare.com' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (urlStr.startsWith('https://live-demo.trycloudflare.com/')) {
      return new Response('<form><input name="txtPassword"><span id="lblErrorInfo">Sai mật khẩu</span></form>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })
    }
    throw new Error(`Unexpected URL: ${urlStr}`)
  }

  await assert.rejects(
    fetchQldtSchedule('AT210153', 'secret', {
      fetchImpl,
      env: {
        QLDT_BASE_URL: 'https://kma-qldt-relay.canhtung-kma.workers.dev',
        QLDT_RELAY_SECRET: 'router-secret-123',
      },
    }),
    (error) => error instanceof QldtError && error.code === 'UPSTREAM_FORM_CHANGED'
  )

  assert.equal(seenRequests[0].url, 'https://kma-qldt-relay.canhtung-kma.workers.dev/__active')
  assert.equal(seenRequests[0].secret, 'router-secret-123')
  assert.equal(seenRequests[1].url, 'https://live-demo.trycloudflare.com/CMCSoft.IU.Web.Info/Login.aspx')
  assert.equal(seenRequests[1].secret, 'router-secret-123')
})

test('fetchQldtSchedule stays on *.workers.dev directly when /__active returns mode=direct', async () => {
  const seenRequests = []
  const fetchImpl = async (url, init = {}) => {
    const urlStr = String(url)
    seenRequests.push({ url: urlStr, secret: init.headers?.['x-qldt-relay-secret'] })
    if (urlStr === 'https://kma-qldt-relay.canhtung-kma.workers.dev/__active') {
      return new Response(JSON.stringify({ ok: true, mode: 'direct', url: 'https://kma-qldt-relay.canhtung-kma.workers.dev' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (urlStr === 'https://kma-qldt-relay.canhtung-kma.workers.dev/CMCSoft.IU.Web.Info/Login.aspx') {
      return new Response('<form><input name="txtPassword"></form>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      })
    }
    throw new Error(`Unexpected URL: ${urlStr}`)
  }

  await assert.rejects(
    fetchQldtSchedule('AT210153', 'secret', {
      fetchImpl,
      env: {
        QLDT_BASE_URL: 'https://kma-qldt-relay.canhtung-kma.workers.dev',
        QLDT_RELAY_SECRET: 'direct-secret',
      },
    }),
    (error) => error instanceof QldtError && error.code === 'UPSTREAM_FORM_CHANGED'
  )

  assert.equal(seenRequests[0].url, 'https://kma-qldt-relay.canhtung-kma.workers.dev/__active')
  assert.equal(seenRequests[1].url, 'https://kma-qldt-relay.canhtung-kma.workers.dev/CMCSoft.IU.Web.Info/Login.aspx')
  assert.equal(seenRequests[1].secret, 'direct-secret')
})
