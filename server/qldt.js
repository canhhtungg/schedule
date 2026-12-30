import * as cheerio from 'cheerio'
import { createHash } from 'node:crypto'
import makeFetchCookie from 'fetch-cookie'
import { CookieJar } from 'tough-cookie'
import { parseTimetableHtml } from './parser.js'
import { parseTimetableWorkbook } from './workbookParser.js'

export const BASE_URL = 'http://qldt.actvn.edu.vn'
export const LOGIN_URL = `${BASE_URL}/CMCSoft.IU.Web.Info/Login.aspx`
const TIMETABLE_URL = `${BASE_URL}/CMCSoft.IU.Web.Info/Reports/Form/StudentTimeTable.aspx`
export const DEFAULT_TIMEOUT_MS = 12_000
export const DEFAULT_MAX_BODY_BYTES = 8 * 1024 * 1024

export class QldtError extends Error {
  constructor(code, message, status = 502) {
    super(message)
    this.name = 'QldtError'
    this.code = code
    this.status = status
  }
}

async function readBytes(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) throw new QldtError('UPSTREAM_BODY_TOO_LARGE', 'Phản hồi từ QLĐT vượt quá giới hạn cho phép.')
  if (!response.body) return Buffer.alloc(0)

  const reader = response.body.getReader()
  const chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw new QldtError('UPSTREAM_BODY_TOO_LARGE', 'Phản hồi từ QLĐT vượt quá giới hạn cho phép.')
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks)
}

function requestOptions(options, timeoutMs) {
  return {
    ...options,
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      accept: 'text/html,application/xhtml+xml,application/vnd.ms-excel,*/*;q=0.8',
      'accept-language': 'vi-VN,vi;q=0.9,en;q=0.5',
      'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/124 Safari/537.36',
      'cache-control': 'no-cache, no-store',
      pragma: 'no-cache',
      ...options.headers,
    },
  }
}

export function resolveQldtBaseUrl(explicitBaseUrl, env = process.env) {
  const raw = typeof explicitBaseUrl === 'string' && explicitBaseUrl.trim()
    ? explicitBaseUrl.trim()
    : (typeof env?.QLDT_BASE_URL === 'string' ? env.QLDT_BASE_URL.trim() : '')
  if (!raw || !/^https?:\/\//i.test(raw)) return ''
  return raw.replace(/\/+$/, '')
}

export function resolveQldtRelaySecret(explicitSecret, env = process.env) {
  const raw = typeof explicitSecret === 'string' && explicitSecret.trim()
    ? explicitSecret.trim()
    : (typeof env?.QLDT_RELAY_SECRET === 'string' ? env.QLDT_RELAY_SECRET.trim() : '')
  return raw
}

export function isOfficialQldtOrigin(urlStr) {
  try {
    return /^qldt\.actvn\.edu\.vn$/i.test(new URL(urlStr).hostname)
  } catch {
    return false
  }
}

export function isWorkerRouterOrigin(urlStr) {
  try {
    return /\.workers\.dev$/i.test(new URL(urlStr).hostname)
  } catch {
    return false
  }
}

export async function resolveActiveRelayBaseUrl(configuredBase, options = {}) {
  if (!configuredBase || !isWorkerRouterOrigin(configuredBase)) return configuredBase
  const relaySecret = resolveQldtRelaySecret(options.relaySecret, options.env)
  const fetchImpl = options.fetchImpl || globalThis.fetch
  const timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS
  const activeEndpoint = `${configuredBase}/__active`

  let res
  try {
    res = await fetchImpl(activeEndpoint, {
      method: 'GET',
      headers: relaySecret ? { 'x-qldt-relay-secret': relaySecret } : {},
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch {
    throw new QldtError('RELAY_OFFLINE', 'Không thể kết nối tới Cloudflare Worker Router. Vui lòng thử lại sau.', 503)
  }

  if (res.status === 401 && res.headers.get('x-qldt-relay-error') === 'unauthorized') {
    throw new QldtError('RELAY_UNAUTHORIZED', 'Sai mã bảo mật QLDT_RELAY_SECRET giữa Vercel và Cloudflare Worker.', 502)
  }
  if (!res.ok) {
    throw new QldtError('RELAY_OFFLINE', 'Máy tính chạy QLĐT Relay (Cloudflare Tunnel) hiện đang tắt. Hãy nháy đúp Bat-QLDT-Relay.bat trên Desktop, hoặc chuyển sang tab "Dùng file/HTML" / Xếp lịch ảo.', 503)
  }

  const data = await res.json().catch(() => null)
  if (data?.mode === 'direct') {
    return configuredBase
  }
  const activeUrl = typeof data?.url === 'string' ? data.url.trim().replace(/\/+$/, '') : ''
  if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(activeUrl)) {
    throw new QldtError('RELAY_OFFLINE', 'Máy tính chạy QLĐT Relay (Cloudflare Tunnel) hiện đang tắt. Hãy nháy đúp Bat-QLDT-Relay.bat trên Desktop, hoặc chuyển sang tab "Dùng file/HTML" / Xếp lịch ảo.', 503)
  }
  return activeUrl
}

export function keepUrlOnBaseOrigin(resolvedUrl, baseUrl) {
  if (!resolvedUrl || !baseUrl) return resolvedUrl
  try {
    const parsed = new URL(resolvedUrl)
    const base = new URL(baseUrl)
    if (!isOfficialQldtOrigin(base.origin) && isOfficialQldtOrigin(parsed.origin)) {
      return `${base.origin}${parsed.pathname}${parsed.search}${parsed.hash}`
    }
    return parsed.toString()
  } catch {
    return resolvedUrl
  }
}

function isIpOrVpnBlockedHtml(html) {
  return /turn off your vpn|tắt vpn hoặc proxy|403\s*[-–]\s*access denied|access denied/i.test(html || '')
}

function isCloudflareTunnelOffline(status, html) {
  return status === 530 || (status >= 502 && /cloudflare tunnel|argo tunnel|error\s*1033|tunnel error/i.test(html || ''))
}

export async function qldtRequest(fetchWithCookies, url, options, limits) {
  const reqHeaders = { ...(options?.headers || {}) }
  if (limits?.relaySecret && limits?.relayOrigin) {
    try {
      if (new URL(url).origin === limits.relayOrigin) {
        reqHeaders['x-qldt-relay-secret'] = limits.relaySecret
      }
    } catch {
      // ignore invalid URL
    }
  }

  let response
  try {
    response = await fetchWithCookies(url, requestOptions({ ...options, headers: reqHeaders }, limits.timeoutMs))
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw new QldtError('UPSTREAM_TIMEOUT', 'QLĐT phản hồi quá chậm. Vui lòng thử lại sau.', 504)
    if (limits?.relayOrigin) {
      throw new QldtError('RELAY_OFFLINE', 'Không thể kết nối tới máy chạy QLĐT Relay. Hãy bật máy tính chạy `npm run relay` + Cloudflare Tunnel, hoặc chuyển sang tab "Dùng file/HTML" / Xếp lịch ảo.', 503)
    }
    throw new QldtError('UPSTREAM_UNAVAILABLE', 'Không thể kết nối trực tiếp tới QLĐT. Vui lòng thử lại sau.', 502)
  }
  const bytes = await readBytes(response, limits.maxBodyBytes)
  const html = new TextDecoder('utf-8').decode(bytes)
  if (!response.ok) {
    if (response.status === 401 && response.headers.get('x-qldt-relay-error') === 'unauthorized') {
      throw new QldtError('RELAY_UNAUTHORIZED', 'Sai mã bảo mật QLDT_RELAY_SECRET giữa Vercel và máy chạy relay. Hãy kiểm tra lại biến môi trường ở cả hai bên.', 502)
    }
    if (limits?.relayOrigin && isCloudflareTunnelOffline(response.status, html)) {
      throw new QldtError('RELAY_OFFLINE', 'Máy tính chạy QLĐT Relay (Cloudflare Tunnel) hiện đang tắt. Hãy bật máy chạy lệnh `npm run relay`, hoặc chuyển sang tab "Dùng file/HTML" / Xếp lịch ảo.', 503)
    }
    if (response.status === 403) {
      const blockedDetail = isIpOrVpnBlockedHtml(html)
        ? 'QLĐT đang chặn kết nối từ IP máy chủ/VPN (HTTP 403 - Access Denied). Hãy chuyển sang tab "Dùng file/HTML" (tải file Excel hoặc copy HTML từ trình duyệt của bạn) hoặc đồng bộ từ Xếp lịch ảo.'
        : 'QLĐT từ chối quyền truy cập từ máy chủ này (HTTP 403). Hãy chuyển sang tab "Dùng file/HTML" hoặc đồng bộ từ Xếp lịch ảo.'
      throw new QldtError('UPSTREAM_IP_BLOCKED', blockedDetail, 502)
    }
    throw new QldtError('UPSTREAM_HTTP_ERROR', `QLĐT trả về lỗi HTTP ${response.status}.`, 502)
  }
  return { bytes, html, url: response.url, contentType: response.headers.get('content-type') || '' }
}

const request = qldtRequest

export function formFields(html, requireWebForms = true) {
  const $ = cheerio.load(html)
  const fields = new URLSearchParams()
  const form = $('form').first()
  form.find('input[name]').each((_, input) => {
    const $input = $(input)
    if ($input.attr('disabled') !== undefined) return
    const type = ($input.attr('type') || 'text').toLowerCase()
    if (type === 'submit' || type === 'button' || type === 'image' || type === 'reset' || type === 'file') return
    if (type === 'checkbox' || type === 'radio') {
      if ($input.attr('checked') === undefined) return
      fields.set($input.attr('name'), $input.attr('value') ?? 'on')
      return
    }
    fields.set($input.attr('name'), $input.attr('value') || '')
  })
  form.find('textarea[name]').each((_, textarea) => {
    const $textarea = $(textarea)
    if ($textarea.attr('disabled') !== undefined) return
    fields.set($textarea.attr('name'), $textarea.text() || '')
  })
  form.find('select[name]').each((_, select) => {
    const $select = $(select)
    if ($select.attr('disabled') !== undefined) return
    const options = $select.find('option')
    if (!options.length) return
    const selected = options.filter('[selected]').first()
    const chosen = selected.length ? selected : options.first()
    const val = chosen.attr('value')
    fields.set($select.attr('name'), val !== undefined ? val : chosen.text().trim())
  })
  if (requireWebForms) {
    if (!fields.has('__VIEWSTATE')) {
      throw new QldtError('UPSTREAM_FORM_CHANGED', 'QLĐT không còn cung cấp trường __VIEWSTATE.', 502)
    }
  }
  return fields
}

export function looksLikeLogin(html) {
  const $ = cheerio.load(html)
  const error = $('#lblErrorInfo').text().trim()
  const guest = $('#PageHeader1_lblUserFullName').text().trim().toLowerCase()
  return Boolean(error) || guest === 'khách' || $('input[name="txtPassword"]').length > 0 || $('input[name="txtUserName"]').length > 0
}

export function getDropdownOptions(html, fieldName) {
  const $ = cheerio.load(html)
  const select = $(`select[name="${fieldName}"]`).first()
  if (!select.length) return []
  return select.find('option').map((_, option) => ({
      value: $(option).attr('value') || '',
      label: $(option).text().trim(),
      selected: Boolean($(option).is('[selected]')),
    })).get().filter((option) => option.value)
}

function getSemesterOptions(html) {
  return getDropdownOptions(html, 'drpSemester')
}

function getTermOptions(html) {
  return getDropdownOptions(html, 'drpTerm')
}

function semesterRank(option) {
  const match = option.label.match(/^\s*(\d+)_(\d{4})_(\d{4})\s*$/)
  if (!match) return null
  return [Number(match[3]), Number(match[2]), Number(match[1])]
}

function rankSemesters(options) {
  if (!options.length) throw new QldtError('SEMESTER_DROPDOWN_NOT_FOUND', 'Không tìm thấy danh sách học kỳ trên QLĐT.')
  const ranked = options.map((option) => ({ ...option, rank: semesterRank(option) }))
  if (ranked.some((option) => !option.rank)) {
    if (ranked.length === 1) return ranked
    throw new QldtError('SEMESTER_LABEL_UNRECOGNIZED', 'Không nhận diện được định dạng học kỳ do QLĐT cung cấp.')
  }
  return ranked.sort((a, b) => {
    for (let index = 0; index < a.rank.length; index += 1) {
      if (a.rank[index] !== b.rank[index]) return b.rank[index] - a.rank[index]
    }
    return 0
  })
}

function chooseLatestSemester(options) {
  return rankSemesters(options)[0]
}

function rankTerms(options) {
  if (!options.length) throw new QldtError('TERM_DROPDOWN_NOT_FOUND', 'Không tìm thấy danh sách đợt học sau khi chọn học kỳ trên QLĐT.')
  const ranked = options.map((option, index) => {
    const match = `${option.label} ${option.value}`.match(/\d+/)
    return { ...option, rank: match ? Number(match[0]) : index }
  })
  return ranked.sort((a, b) => b.rank - a.rank)
}

function chooseLatestTerm(options) {
  return rankTerms(options)[0]
}

function configureExportForm(html, semesterValue, termValue) {
  const fields = formFields(html)
  fields.set('drpSemester', semesterValue)
  fields.set('drpTerm', termValue)
  fields.set('drpType', 'A')
  fields.set('btnView', 'Xuất file Excel')
  return fields
}

export function configurePostbackForm(html, target, field, value) {
  const fields = formFields(html)
  fields.set('__EVENTTARGET', target)
  fields.set('__EVENTARGUMENT', '')
  fields.set('__LASTFOCUS', '')
  fields.set(field, value)
  return fields
}

export function selectedOptionValue(html, fieldName) {
  const $ = cheerio.load(html)
  const select = $(`select[name="${fieldName}"]`).first()
  if (!select.length) return undefined
  const selected = select.find('option:selected').attr('value')
  if (selected !== undefined) return selected
  const firstNonEmpty = select.find('option').filter((_, el) => Boolean($(el).attr('value'))).first().attr('value')
  return firstNonEmpty ?? select.find('option').first().attr('value')
}

function parseExport(result) {
  const looksHtml = /html/i.test(result.contentType) || /^\s*</.test(result.html)
  if (looksHtml) {
    if (looksLikeLogin(result.html)) throw new QldtError('SESSION_REJECTED', 'Phiên đăng nhập QLĐT không hợp lệ hoặc đã bị chuyển hướng.', 401)
    const htmlEvents = parseTimetableHtml(result.html)
    if (htmlEvents.length) return htmlEvents
  }
  try {
    const workbookEvents = parseTimetableWorkbook(result.bytes)
    if (workbookEvents.length) return workbookEvents
  } catch {
    // Convert a changing upstream format into one stable API error without exposing workbook contents.
  }
  throw new QldtError('TIMETABLE_PARSE_FAILED', 'Đã đăng nhập nhưng chưa nhận diện được dữ liệu thời khóa biểu.', 502)
}

function md5Hex(value) {
  return createHash('md5').update(value, 'utf8').digest('hex')
}

function usesClientMd5(html) {
  return /onblur\s*=\s*["']?\s*md5\s*\(|CryptoJS\.MD5\s*\(|function\s+md5\s*\(/i.test(html || '')
}

function loginErrorDetail(html) {
  const $ = cheerio.load(html || '')
  return $('#lblErrorInfo').text().replace(/\s+/g, ' ').trim()
}

function resolveLoginPostUrl(html, pageUrl, baseUrl) {
  const $ = cheerio.load(html || '')
  const action = $('form').first().attr('action') || './Login.aspx'
  try {
    return keepUrlOnBaseOrigin(new URL(action, pageUrl || LOGIN_URL).toString(), baseUrl)
  } catch {
    return keepUrlOnBaseOrigin(LOGIN_URL, baseUrl)
  }
}

async function submitLoginAttempt(fetchWithCookies, pageHtml, pageUrl, username, submittedPassword, limits, baseUrl) {
  const postUrl = resolveLoginPostUrl(pageHtml, pageUrl, baseUrl)
  const postOrigin = new URL(postUrl).origin
  const loginForm = formFields(pageHtml)
  loginForm.set('txtUserName', username)
  loginForm.set('txtPassword', submittedPassword)
  loginForm.set('btnSubmit', 'Đăng nhập')

  try {
    return await request(fetchWithCookies, postUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: postOrigin,
        referer: pageUrl || LOGIN_URL,
      },
      body: loginForm,
    }, limits)
  } finally {
    loginForm.set('txtPassword', '')
  }
}

export async function loginQldt(username, password, options = {}) {
  const baseUrl = options.baseUrl || BASE_URL
  const isCustomRelay = !isOfficialQldtOrigin(baseUrl)
  const relaySecret = isCustomRelay ? resolveQldtRelaySecret(options.relaySecret, options.env) : ''
  const relayOrigin = isCustomRelay ? new URL(baseUrl).origin : ''
  const limits = {
    timeoutMs: options.timeoutMs || DEFAULT_TIMEOUT_MS,
    maxBodyBytes: options.maxBodyBytes || DEFAULT_MAX_BODY_BYTES,
    relaySecret,
    relayOrigin,
  }
  const loginPath = options.loginPath || '/CMCSoft.IU.Web.Info/Login.aspx'
  const loginUrl = `${baseUrl}${loginPath}`
  const jar = new CookieJar()
  const fetchWithCookies = makeFetchCookie(options.fetchImpl || globalThis.fetch, jar)

  const loginPage = await request(fetchWithCookies, loginUrl, { method: 'GET' }, limits)
  const effectiveLoginUrl = keepUrlOnBaseOrigin(loginPage.url || loginUrl, baseUrl)
  const clientMd5 = usesClientMd5(loginPage.html)
  const alreadyMd5 = /^[a-f0-9]{32}$/i.test(password)
  const primaryPassword = clientMd5 && !alreadyMd5 ? md5Hex(password) : password

  let loginResult = await submitLoginAttempt(
    fetchWithCookies,
    loginPage.html,
    effectiveLoginUrl,
    username,
    primaryPassword,
    limits,
    baseUrl
  )

  if (looksLikeLogin(loginResult.html) && clientMd5 && primaryPassword !== password) {
    const $retry = cheerio.load(loginResult.html)
    if ($retry('input[name="__VIEWSTATE"]').length > 0 && $retry('input[name="txtPassword"]').length > 0) {
      loginResult = await submitLoginAttempt(
        fetchWithCookies,
        loginResult.html,
        keepUrlOnBaseOrigin(loginResult.url || effectiveLoginUrl, baseUrl),
        username,
        password,
        limits,
        baseUrl
      )
    }
  }

  if (/ErrorPage/i.test(loginResult.url || '')) {
    throw new QldtError('UPSTREAM_ERROR_PAGE', 'QLĐT trả về trang lỗi hệ thống sau khi đăng nhập.', 502)
  }

  if (looksLikeLogin(loginResult.html)) {
    const detail = loginErrorDetail(loginResult.html)
    const message = detail
      ? `QLĐT từ chối tài khoản hoặc mật khẩu (${detail}).`
      : 'QLĐT từ chối tài khoản hoặc mật khẩu.'
    throw new QldtError('INVALID_CREDENTIALS', message, 401)
  }
  return { fetchWithCookies, loginResult, limits, baseUrl, loginUrl: effectiveLoginUrl }
}

async function fetchScheduleWithBase(username, password, baseUrl, options = {}) {
  const { fetchWithCookies, loginResult, limits, loginUrl } = await loginQldt(username, password, { ...options, baseUrl })
  const startedAt = Date.now()
  const totalBudgetMs = options.totalBudgetMs || 45_000
  const timetableUrl = `${baseUrl}/CMCSoft.IU.Web.Info/Reports/Form/StudentTimeTable.aspx`

  const fetchTimetablePage = () => request(fetchWithCookies, timetableUrl, {
    method: 'GET',
    headers: { referer: loginResult.url || loginUrl || LOGIN_URL },
  }, limits)

  const timetablePage = await fetchTimetablePage()
  const ensureAuthenticatedPage = (page) => {
    if (looksLikeLogin(page.html) || /Login\.aspx|ErrorPage_PageNotExist/i.test(page.url)) {
      throw new QldtError('SESSION_REJECTED', 'Phiên đăng nhập QLĐT không hợp lệ hoặc đã bị chuyển hướng.', 401)
    }
    if (/ErrorPage/i.test(page.url || '')) {
      throw new QldtError('UPSTREAM_ERROR_PAGE', 'Trang thời khóa biểu QLĐT đang trả lỗi hệ thống (ErrorPage.html).', 502)
    }
  }
  ensureAuthenticatedPage(timetablePage)

  const semesters = rankSemesters(getSemesterOptions(timetablePage.html)).slice(0, 4)
  const postHeaders = {
    'content-type': 'application/x-www-form-urlencoded',
    origin: baseUrl,
    referer: timetableUrl,
  }
  const logger = options.logger || console

  let baseHtml = timetablePage.html
  let lastError = null

  for (let sIdx = 0; sIdx < semesters.length; sIdx += 1) {
    const semester = semesters[sIdx]
    if (Date.now() - startedAt > totalBudgetMs) break

    let currentHtml = baseHtml
    let semesterPage
    try {
      semesterPage = await request(fetchWithCookies, timetableUrl, {
        method: 'POST', headers: postHeaders,
        body: configurePostbackForm(currentHtml, 'drpSemester', 'drpSemester', semester.value),
      }, limits)
      ensureAuthenticatedPage(semesterPage)
    } catch (error) {
      if (error instanceof QldtError && error.code === 'UPSTREAM_ERROR_PAGE' && sIdx < semesters.length - 1) {
        lastError = error
        const refreshed = await fetchTimetablePage()
        ensureAuthenticatedPage(refreshed)
        baseHtml = refreshed.html
        continue
      }
      throw error
    }

    currentHtml = semesterPage.html
    if (selectedOptionValue(currentHtml, 'drpSemester') !== semester.value) {
      lastError = new QldtError('SEMESTER_POSTBACK_FAILED', `QLĐT không xác nhận học kỳ đã chọn (${semester.label}).`)
      continue
    }

    const termOptions = getTermOptions(currentHtml)
    if (!termOptions.length) {
      logger.info('[qldt] Semester has no term options yet, trying earlier semester', JSON.stringify({ semester: semester.label }))
      lastError = new QldtError('TERM_DROPDOWN_NOT_FOUND', 'Không tìm thấy danh sách đợt học sau khi chọn học kỳ trên QLĐT.')
      continue
    }

    const terms = rankTerms(termOptions)
    for (const term of terms) {
      if (Date.now() - startedAt > totalBudgetMs) break
      let termPage
      try {
        termPage = await request(fetchWithCookies, timetableUrl, {
          method: 'POST', headers: postHeaders,
          body: configurePostbackForm(currentHtml, 'drpTerm', 'drpTerm', term.value),
        }, limits)
        ensureAuthenticatedPage(termPage)
      } catch (error) {
        if (error instanceof QldtError && error.code === 'UPSTREAM_ERROR_PAGE') {
          lastError = error
          continue
        }
        throw error
      }
      currentHtml = termPage.html
      if (selectedOptionValue(currentHtml, 'drpTerm') !== term.value) {
        lastError = new QldtError('TERM_POSTBACK_FAILED', `QLĐT không xác nhận đợt học đã chọn (${semester.label}/${term.label}).`)
        continue
      }

      logger.info('[qldt] Selected schedule period', JSON.stringify({ semester: semester.label, term: term.label }))
      const exported = await request(fetchWithCookies, timetableUrl, {
        method: 'POST', headers: postHeaders,
        body: configureExportForm(currentHtml, semester.value, term.value),
      }, limits)
      ensureAuthenticatedPage(exported)

      try {
        const events = parseExport(exported)
        logger.info('[qldt] Schedule export succeeded', JSON.stringify({ semester: semester.label, term: term.label, eventCount: events.length }))
        return events
      } catch (error) {
        if (error instanceof QldtError && error.code === 'TIMETABLE_PARSE_FAILED') {
          lastError = error
          continue
        }
        throw error
      }
    }
  }

  throw lastError || new QldtError('TERM_DROPDOWN_NOT_FOUND', 'Không tìm thấy danh sách đợt học sau khi chọn học kỳ trên QLĐT.')
}

export async function fetchQldtSchedule(username, password, options = {}) {
  const configuredBase = resolveQldtBaseUrl(options.baseUrl, options.env)
  const resolvedBase = configuredBase ? await resolveActiveRelayBaseUrl(configuredBase, options) : ''
  const baseCandidates = resolvedBase ? [resolvedBase] : [BASE_URL, 'https://qldt.actvn.edu.vn']
  let lastError = null

  for (const baseUrl of baseCandidates) {
    try {
      return await fetchScheduleWithBase(username, password, baseUrl, options)
    } catch (error) {
      if (
        error instanceof QldtError
        && (
          error.code === 'INVALID_CREDENTIALS'
          || error.code === 'SEMESTER_DROPDOWN_NOT_FOUND'
          || error.code === 'UPSTREAM_IP_BLOCKED'
          || error.code === 'RELAY_OFFLINE'
          || error.code === 'RELAY_UNAUTHORIZED'
        )
      ) {
        throw error
      }
      lastError = error
    }
  }

  throw lastError
}
