import * as cheerio from 'cheerio'
import { createHash } from 'node:crypto'
import {
  BASE_URL,
  LOGIN_URL,
  QldtError,
  configurePostbackForm,
  formFields,
  getDropdownOptions,
  keepUrlOnBaseOrigin,
  loginQldt,
  looksLikeLogin,
  qldtRequest,
  resolveActiveRelayBaseUrl,
  resolveQldtBaseUrl,
  selectedOptionValue,
} from './qldt.js'
import { mergeVirtualCatalog } from '../src/virtualScheduleUtils.js'

export const STUDY_REGISTER_URL = `${BASE_URL}/CMCSoft.IU.Web.Info/StudyRegister/StudyRegister.aspx`
export const PAGE_SPLIT_MARKER = '<!-- KMA_PAGE_SPLIT -->'

const PERIOD_BOUNDS = {
  1: { start: '07:00', end: '07:45' },
  2: { start: '07:50', end: '08:35' },
  3: { start: '08:40', end: '09:25' },
  4: { start: '09:35', end: '10:20' },
  5: { start: '10:25', end: '11:10' },
  6: { start: '11:15', end: '12:00' },
  7: { start: '12:30', end: '13:15' },
  8: { start: '13:20', end: '14:05' },
  9: { start: '14:10', end: '14:55' },
  10: { start: '15:05', end: '15:50' },
  11: { start: '15:55', end: '16:40' },
  12: { start: '16:45', end: '17:30' },
  13: { start: '18:00', end: '18:45' },
  14: { start: '18:50', end: '19:35' },
  15: { start: '19:40', end: '20:25' },
  16: { start: '20:30', end: '21:15' },
}

const WEEKDAY_LABELS = ['Chủ nhật', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7']

const clean = (value = '') => String(value).replace(/\r/g, '').replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trim()
const pad = (value) => String(value).padStart(2, '0')
const isoDate = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

function htmlWithNewlines($, element) {
  const clone = element.clone()
  clone.find('br').replaceWith('\n')
  clone.find('p, div, li').each((_, node) => { $(node).append('\n') })
  return clone.text().replace(/\r/g, '').replace(/\u00a0/g, ' ')
}

function parseVietnameseDate(value) {
  const match = clean(value).match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/)
  if (!match) return null
  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  const date = new Date(year, month - 1, day)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null
  return date
}

function weekdayNumber(value) {
  const normalized = clean(value).toLowerCase()
  if (/cn|chủ\s*nhật/.test(normalized)) return 0
  const number = Number(normalized.match(/\d/)?.[0])
  return number >= 2 && number <= 7 ? number - 1 : null
}

function datesForWeekday(start, end, weekday) {
  const dates = []
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate())
  while (cursor <= end) {
    if (cursor.getDay() === weekday) dates.push(isoDate(cursor))
    cursor.setDate(cursor.getDate() + 1)
  }
  return dates
}

export function periodsToTimeRange(periodsRaw) {
  const numbers = String(periodsRaw || '')
    .split(/[^0-9]+/)
    .map(Number)
    .filter((num) => Number.isInteger(num) && num >= 1 && num <= 16)
    .sort((a, b) => a - b)

  if (!numbers.length) {
    const compact = clean(periodsRaw).replace(/\s/g, '')
    return { startTime: '', endTime: '', time: compact ? `Tiết ${compact}` : '' }
  }

  const first = PERIOD_BOUNDS[numbers[0]]
  const last = PERIOD_BOUNDS[numbers[numbers.length - 1]]
  return {
    startTime: first.start,
    endTime: last.end,
    time: `${first.start} – ${last.end}`,
  }
}

function parseRoomMap(roomRaw) {
  const lines = String(roomRaw || '')
    .split('\n')
    .map((line) => clean(line))
    .filter(Boolean)
  const byBlock = new Map()
  const fallback = []
  for (const line of lines) {
    const match = line.match(/^\((\d+)\)\s*(.+)$/)
    if (match) byBlock.set(match[1], clean(match[2]))
    else fallback.push(line)
  }
  return {
    defaultRoom: fallback.join(' / ') || [...byBlock.values()][0] || '',
    byBlock,
  }
}

export function parseStudyRegisterSchedule(scheduleText, roomText = '') {
  const text = String(scheduleText || '')
    .replace(/\r/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n+/g, '\n')
    .trim()

  const roomInfo = parseRoomMap(roomText)
  if (!text) {
    return {
      rawSchedule: '',
      blocks: [],
      sessions: [],
      dates: [],
      timeSummary: '',
    }
  }

  const normalizedForBlocks = text.replace(/\s*(Từ\s+\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4}\s+đến)/gi, '\n$1').trim()
  const blockPattern = /Từ\s+(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4})\s+đến\s+(\d{1,2}[/.\-]\d{1,2}[/.\-]\d{4})\s*:\s*(?:\((\d+)\))?\s*([\s\S]*?)(?=\nTừ\s+\d|$)/gi
  const detailPattern = /(?:Thứ\s*(\d)|((?:Chủ\s*nhật)|CN))\s+tiết\s*([\d,\s-]+?)(?:\s*\(([^)]+)\))?(?:\s+tại\s+([^\n;]+))?(?=\s*(?:Thứ\s*\d|Chủ\s*nhật|CN)\s+tiết|\n|$)/gi

  const blocks = []
  const sessionMap = new Map()
  const times = new Set()

  for (const blockMatch of normalizedForBlocks.matchAll(blockPattern)) {
    const startRaw = blockMatch[1]
    const endRaw = blockMatch[2]
    const blockIndex = blockMatch[3] || String(blocks.length + 1)
    const body = blockMatch[4] || ''

    const startDateObj = parseVietnameseDate(startRaw)
    const endDateObj = parseVietnameseDate(endRaw)
    if (!startDateObj || !endDateObj || startDateObj > endDateObj) continue

    const startDate = isoDate(startDateObj)
    const endDate = isoDate(endDateObj)
    const blockRoom = roomInfo.byBlock.get(blockIndex) || roomInfo.defaultRoom

    for (const detailMatch of body.matchAll(detailPattern)) {
      const dayText = detailMatch[1] ? `Thứ ${detailMatch[1]}` : detailMatch[2]
      const weekday = weekdayNumber(dayText)
      if (weekday === null) continue
      const periods = clean(detailMatch[3]).replace(/\s+/g, '')
      const studyType = clean(detailMatch[4] || '')
      const room = clean(detailMatch[5] || blockRoom)
      const { startTime, endTime, time } = periodsToTimeRange(periods)
      if (time) times.add(time)

      const dates = datesForWeekday(startDateObj, endDateObj, weekday)
      blocks.push({
        blockIndex,
        startDate,
        endDate,
        weekday,
        weekdayLabel: WEEKDAY_LABELS[weekday],
        periods,
        studyType,
        startTime,
        endTime,
        time,
        room,
        dates,
      })

      for (const date of dates) {
        const key = `${date}|${time}|${room}|${periods}|${studyType}`
        if (!sessionMap.has(key)) {
          sessionMap.set(key, {
            date,
            weekday,
            weekdayLabel: WEEKDAY_LABELS[weekday],
            startTime,
            endTime,
            time,
            periods,
            studyType,
            room,
          })
        }
      }
    }
  }

  const sessions = [...sessionMap.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || (a.startTime || '').localeCompare(b.startTime || '')
  )
  const dates = [...new Set(sessions.map((item) => item.date))]
  const timeSummary = [...times].join(', ')

  return {
    rawSchedule: text,
    blocks,
    sessions,
    dates,
    timeSummary,
  }
}

export function parseCourseOptionLabel(rawLabel) {
  const text = clean(rawLabel)
  const creditMatch = text.match(/\(\s*(\d+(?:[.,]\d+)?)\s*TC\s*\)\s*$/i)
  const credits = creditMatch ? Number(creditMatch[1].replace(',', '.')) : 0
  const name = creditMatch ? clean(text.slice(0, creditMatch.index)) : text
  return { name, credits: Number.isFinite(credits) ? credits : 0, rawLabel: text }
}

function inferCohort(className, fallbackAcademicYear = '') {
  const match = clean(className).match(/\(([A-Z]+)(\d{2})\d*\)\s*$/i)
  if (match) {
    const prefix = match[1].toUpperCase()
    const num = match[2]
    if (prefix === 'A') return `AT${num}`
    return `${prefix}${num}`
  }
  return clean(fallbackAcademicYear)
}

export function isStudyRegisterPage(html) {
  if (typeof html !== 'string' || !html.trim()) return false
  const $ = cheerio.load(html)
  return (
    $('select[name="drpCourse"]').length > 0
    || $('#gridRegistration').length > 0
    || $('#lblStudent').length > 0
    || $('#hidSemester').length > 0
    || $('select[name="drpAcademicYear"]').length > 0
    || $('input[name="btnViewCourseClass"]').length > 0
    || $('form[action*="StudyRegister.aspx" i]').length > 0
  )
}

function parseTableRows($, tableSelector, mode = 'registration') {
  const table = $(tableSelector).first()
  if (!table.length) return []

  const rows = table.find('tr').toArray()
  const items = []

  for (let idx = 0; idx < rows.length; idx += 1) {
    const tr = $(rows[idx])
    if (tr.hasClass('DataGridFixedHeader') || tr.find('td.cssListHeader').length > 0) continue

    const cells = tr.find('td').toArray()
    if (cells.length < 7) continue

    if (mode === 'registered') {
      const orderText = clean($(cells[0]).text())
      const className = clean(tr.find('[id*="_lblCourseClass_"]').text() || $(cells[2]).text())
      if (!className || className === 'Tổng' || (!orderText && !tr.find('[id*="_lblCourseClass_"]').length)) continue
      const courseCode = clean(tr.find('[id*="_lblCourseName_"]').text() || $(cells[3]).text())
      const scheduleText = htmlWithNewlines($, $(cells[4]))
      const roomText = htmlWithNewlines($, $(cells[5]))
      const teacher = clean($(cells[6]).text())
      const maxStudents = Number.parseInt(clean($(cells[7]).text()), 10)
      const registeredStudents = Number.parseInt(clean($(cells[8]).text()), 10)
      const credits = Number.parseFloat(clean($(cells[9]).text()).replace(',', '.'))
      const parsedSchedule = parseStudyRegisterSchedule(scheduleText, roomText)

      items.push({
        id: createHash('sha256').update(`reg|${courseCode}|${className}`).digest('hex').slice(0, 14),
        className,
        courseCode,
        credits: Number.isFinite(credits) ? credits : 0,
        room: clean(roomText.replace(/\n+/g, ' / ')),
        teacher,
        maxStudents: Number.isFinite(maxStudents) ? maxStudents : null,
        registeredStudents: Number.isFinite(registeredStudents) ? registeredStudents : null,
        ...parsedSchedule,
      })
      continue
    }

    const className = clean(tr.find('[id^="gridRegistration_lblCourseClass_"]').text() || $(cells[2]).text())
    if (!className) continue
    const courseCode = clean(tr.find('[id^="gridRegistration_lblCourseName_"]').text() || $(cells[3]).text())
    const scheduleText = htmlWithNewlines($, $(cells[4]))
    const roomText = htmlWithNewlines($, $(cells[5]))
    const teacher = clean($(cells[6]).text())
    const maxStudents = Number.parseInt(clean(tr.find('[id^="gridRegistration_lblExpectationStudent_"]').text() || $(cells[7]).text()), 10)
    const registeredStudents = Number.parseInt(clean(tr.find('[id^="gridRegistration_lblCurrentStudent_"]').text() || $(cells[8]).text()), 10)
    const radioName = clean(tr.find('input[type="radio"]').attr('name') || '')
    const parsedSchedule = parseStudyRegisterSchedule(scheduleText, roomText)

    items.push({
      id: createHash('sha256').update(`${courseCode}|${className}`).digest('hex').slice(0, 14),
      className,
      courseCode,
      room: clean(roomText.replace(/\n+/g, ' / ')),
      teacher,
      maxStudents: Number.isFinite(maxStudents) ? maxStudents : null,
      registeredStudents: Number.isFinite(registeredStudents) ? registeredStudents : null,
      radioName,
      ...parsedSchedule,
    })
  }

  return items
}

export function parseStudyRegisterPage(html) {
  if (typeof html !== 'string' || !html.trim()) {
    throw new TypeError('StudyRegister HTML must be a non-empty string')
  }
  const $ = cheerio.load(html)
  const academicYears = getDropdownOptions(html, 'drpAcademicYear')
  const fields = getDropdownOptions(html, 'drpField')
  const courseOptions = getDropdownOptions(html, 'drpCourse').map((option) => ({
    value: option.value,
    selected: option.selected,
    ...parseCourseOptionLabel(option.label),
  }))

  const selectedAcademicYear = academicYears.find((item) => item.selected)?.label || academicYears[0]?.label || ''
  const selectedField = fields.find((item) => item.selected)?.label || fields[0]?.label || ''
  const selectedCourseOption = courseOptions.find((item) => item.selected) || null

  const student = clean($('#lblStudent').text())
  const title = clean($('#lblTitle').text())
  const semester = clean($('#hidSemester').attr('value') || '')
  const term = clean($('#hidTerm').attr('value') || '')
  const minCreditRaw = Number.parseFloat(clean($('#lblMinCredit').text() || $('#hidMinCredit').attr('value') || '0'))
  const maxCreditRaw = Number.parseFloat(clean($('#lblMaxCredit').text() || $('#hidMaxCredit').attr('value') || '25'))
  const registrationWindow = clean(`${$('#lblStartHourTitle').text()} ${$('#lblDuration').text()}`)
  const errorInfo = clean($('#lblErrorInfo').text())
  const selectedWeekDay = selectedOptionValue(html, 'drpWeekDay') || '0'

  const registrationClasses = parseTableRows($, '#gridRegistration', 'registration').map((cls) => ({
    ...cls,
    cohort: inferCohort(cls.className, selectedAcademicYear),
    academicYear: selectedAcademicYear,
    field: selectedField,
  }))
  const registeredClasses = parseTableRows($, '#gridRegistered', 'registered')

  return {
    student,
    title,
    semester,
    term,
    minCredit: Number.isFinite(minCreditRaw) ? minCreditRaw : 0,
    maxCredit: Number.isFinite(maxCreditRaw) ? maxCreditRaw : 25,
    registrationWindow,
    errorInfo,
    selectedWeekDay,
    academicYears,
    fields,
    selectedAcademicYear,
    selectedField,
    courseOptions,
    selectedCourseOption,
    registrationClasses,
    registeredClasses,
  }
}

function parseSingleStudyRegisterHtml(html) {
  if (!isStudyRegisterPage(html)) {
    if (looksLikeLogin(html)) {
      throw new QldtError('SESSION_REJECTED', 'HTML này là trang đăng nhập QLĐT, không phải trang StudyRegister.aspx.', 422)
    }
    throw new QldtError('INVALID_STUDY_REGISTER_HTML', 'Không nhận diện được cấu trúc trang Đăng ký học (StudyRegister.aspx).', 422)
  }

  const parsed = parseStudyRegisterPage(html)
  const coursesByKey = new Map()

  for (const option of parsed.courseOptions) {
    coursesByKey.set(option.value, {
      courseId: option.value,
      courseCode: '',
      courseName: option.name,
      credits: option.credits,
      academicYear: parsed.selectedAcademicYear,
      field: parsed.selectedField,
      classes: [],
    })
  }

  const activeCourse = parsed.selectedCourseOption
  if (parsed.registrationClasses.length > 0) {
    if (activeCourse && coursesByKey.has(activeCourse.value)) {
      const target = coursesByKey.get(activeCourse.value)
      target.courseCode = parsed.registrationClasses[0].courseCode || target.courseCode
      target.classes = parsed.registrationClasses.map((cls) => ({
        ...cls,
        courseId: target.courseId,
        courseName: target.courseName,
        credits: target.credits,
      }))
    } else {
      for (const cls of parsed.registrationClasses) {
        const key = cls.courseCode || cls.className
        if (!coursesByKey.has(key)) {
          coursesByKey.set(key, {
            courseId: key,
            courseCode: cls.courseCode,
            courseName: cls.className.replace(/-\d+-\d+.*$/, '').trim() || cls.courseCode,
            credits: 0,
            academicYear: parsed.selectedAcademicYear,
            field: parsed.selectedField,
            classes: [],
          })
        }
        const target = coursesByKey.get(key)
        target.classes.push({
          ...cls,
          courseId: target.courseId,
          courseName: target.courseName,
          credits: target.credits,
        })
      }
    }
  }

  const courses = [...coursesByKey.values()]
  if (!courses.length && parsed.errorInfo) {
    throw new QldtError('STUDY_REGISTER_UNAVAILABLE', parsed.errorInfo, 422)
  }

  return {
    mode: 'html',
    user: parsed.student || 'HTML đã nhập',
    student: parsed.student,
    title: parsed.title,
    semester: parsed.semester,
    term: parsed.term,
    minCredit: parsed.minCredit,
    maxCredit: parsed.maxCredit,
    registrationWindow: parsed.registrationWindow,
    academicYears: parsed.academicYears.map((item) => item.label),
    fields: parsed.fields.map((item) => item.label),
    courses,
    registeredClasses: parsed.registeredClasses,
    partial: courses.some((course) => course.classes.length === 0),
  }
}

export function parseStudyRegisterHtml(html) {
  const chunks = String(html || '')
    .split(PAGE_SPLIT_MARKER)
    .map((chunk) => chunk.trim())
    .filter(Boolean)

  if (chunks.length <= 1) {
    return parseSingleStudyRegisterHtml(html)
  }

  let merged = null
  for (const chunk of chunks) {
    const parsedChunk = parseSingleStudyRegisterHtml(chunk)
    merged = merged ? mergeVirtualCatalog(merged, parsedChunk) : parsedChunk
  }
  return { ...merged, mode: 'html' }
}

function resolveFormPostUrl(html, pageUrl) {
  const $ = cheerio.load(html)
  const action = $('form').first().attr('action') || './StudyRegister.aspx'
  try {
    return new URL(action, pageUrl || STUDY_REGISTER_URL).toString()
  } catch {
    return STUDY_REGISTER_URL
  }
}

function buildPostHeaders(postUrl) {
  const parsed = new URL(postUrl)
  return {
    'content-type': 'application/x-www-form-urlencoded',
    origin: parsed.origin,
    referer: postUrl,
  }
}

function describeUnexpectedPage(page) {
  const html = page?.html || ''
  const $ = cheerio.load(html)
  const alertMatch = html.match(/alert\(\s*(['"])([\s\S]*?)\1\s*\)/i)
  const alertText = alertMatch ? clean(alertMatch[2]) : ''
  const errorInfo = clean($('#lblErrorInfo').text() || $('#lblMessage').text() || $('.cssPageTitle').text())
  const titleText = clean($('title').text())
  let pathInfo = ''
  try {
    if (page?.url) pathInfo = new URL(page.url).pathname
  } catch {
    pathInfo = ''
  }
  const detail = errorInfo || alertText || titleText
  if (detail && pathInfo) return `${detail} (${pathInfo})`
  return detail || pathInfo || ''
}

function discoverStudyRegisterUrls(loginResult, baseUrl) {
  const urls = []
  const add = (candidate) => {
    if (!candidate) return
    try {
      const resolved = keepUrlOnBaseOrigin(
        new URL(candidate, loginResult?.url || `${baseUrl}/CMCSoft.IU.Web.Info/Home.aspx`).toString(),
        baseUrl
      )
      if (!urls.includes(resolved)) urls.push(resolved)
    } catch {
      // ignore invalid href
    }
  }

  if (loginResult?.html) {
    const $ = cheerio.load(loginResult.html)
    $('a[href*="StudyRegister" i]').each((_, el) => add($(el).attr('href')))
    $('a').each((_, el) => {
      const text = clean($(el).text())
      const href = $(el).attr('href') || ''
      if (/đăng\s*ký\s*học/i.test(text) && href && !/^javascript:/i.test(href) && !/Report|Result|History/i.test(href)) {
        add(href)
      }
    })
    const scriptMatches = loginResult.html.matchAll(/["']([^"']*StudyRegister\.aspx[^"']*)["']/gi)
    for (const match of scriptMatches) add(match[1])
  }

  let origin = baseUrl
  try {
    if (loginResult?.url) origin = new URL(loginResult.url).origin
  } catch {
    // keep baseUrl
  }

  add(`${origin}/CMCSoft.IU.Web.info/StudyRegister/StudyRegister.aspx`)
  add(`${origin}/CMCSoft.IU.Web.Info/StudyRegister/StudyRegister.aspx`)
  if (origin !== baseUrl) {
    add(`${baseUrl}/CMCSoft.IU.Web.info/StudyRegister/StudyRegister.aspx`)
    add(`${baseUrl}/CMCSoft.IU.Web.Info/StudyRegister/StudyRegister.aspx`)
  }
  return urls
}

function ensureStudyRegisterSession(page) {
  if (/Login\.aspx|ErrorPage_PageNotExist/i.test(page.url || '')) {
    throw new QldtError('SESSION_REJECTED', 'Phiên đăng nhập QLĐT không hợp lệ hoặc đã bị chuyển hướng.', 401)
  }
  if (!isStudyRegisterPage(page.html)) {
    if (looksLikeLogin(page.html)) {
      throw new QldtError('SESSION_REJECTED', 'Phiên đăng nhập QLĐT không hợp lệ hoặc đã bị chuyển hướng.', 401)
    }
    const detail = describeUnexpectedPage(page)
    const msg = detail
      ? `Không thể mở trang Đăng ký học trên QLĐT: ${detail}`
      : 'Không thể mở trang Đăng ký học (StudyRegister.aspx) trên QLĐT.'
    throw new QldtError('STUDY_REGISTER_UNAVAILABLE', msg, 502)
  }
}

async function warmUpSessionForStudyRegister(fetchWithCookies, loginResult, baseUrl, limits) {
  const extraUrls = []
  let activeHomePage = loginResult
  if (loginResult?.html) {
    const $ = cheerio.load(loginResult.html)
    $('frame[src], iframe[src]').each((_, el) => {
      const src = $(el).attr('src')
      if (!src) return
      try {
        extraUrls.push(new URL(src, loginResult.url || baseUrl).toString())
      } catch {
        // ignore invalid src
      }
    })
  }
  const homeUrl = `${baseUrl}/CMCSoft.IU.Web.Info/Home.aspx`
  if (!extraUrls.includes(homeUrl) && loginResult?.url !== homeUrl) extraUrls.push(homeUrl)
  const lowerHomeUrl = `${baseUrl}/CMCSoft.IU.Web.info/Home.aspx`
  if (!extraUrls.includes(lowerHomeUrl) && loginResult?.url !== lowerHomeUrl) extraUrls.push(lowerHomeUrl)
  extraUrls.push(`${baseUrl}/CMCSoft.IU.Web.Info/Reports/Form/StudentTimeTable.aspx`)

  const discovered = []
  let directStudyRegisterPage = null

  for (const url of extraUrls.slice(0, 4)) {
    try {
      const res = await qldtRequest(
        fetchWithCookies,
        url,
        { method: 'GET', headers: { referer: loginResult?.url || homeUrl } },
        limits
      )
      if (isStudyRegisterPage(res.html)) {
        directStudyRegisterPage = res
        break
      }
      if (/Home\.aspx/i.test(res.url || url) && res.html) {
        activeHomePage = res
      }
      for (const found of discoverStudyRegisterUrls(res, baseUrl)) {
        if (!discovered.includes(found)) discovered.push(found)
      }
    } catch {
      // best-effort warm-up only
    }
  }

  // If Home.aspx uses a __doPostBack link for "Đăng ký học", trigger that postback directly
  if (!directStudyRegisterPage && activeHomePage?.html) {
    const $ = cheerio.load(activeHomePage.html)
    let postbackTarget = ''
    let postbackArg = ''
    $('a[href*="__doPostBack"]').each((_, el) => {
      const text = clean($(el).text())
      const href = $(el).attr('href') || ''
      if (/sinh\s*viên\s*đăng\s*ký\s*học|^đăng\s*ký\s*học$/i.test(text)) {
        const m = href.match(/__doPostBack\(\s*['"]([^'"]+)['"]\s*,\s*['"]([^'"]*)['"]\s*\)/i)
        if (m) {
          postbackTarget = m[1]
          postbackArg = m[2]
        }
      }
    })
    if (postbackTarget) {
      try {
        const postUrl = resolveFormPostUrl(activeHomePage.html, activeHomePage.url || homeUrl)
        const form = formFields(activeHomePage.html, false)
        form.set('__EVENTTARGET', postbackTarget)
        form.set('__EVENTARGUMENT', postbackArg)
        const pbRes = await qldtRequest(
          fetchWithCookies,
          postUrl,
          { method: 'POST', headers: buildPostHeaders(postUrl), body: form },
          limits
        )
        if (isStudyRegisterPage(pbRes.html)) {
          directStudyRegisterPage = pbRes
        } else {
          for (const found of discoverStudyRegisterUrls(pbRes, baseUrl)) {
            if (!discovered.includes(found)) discovered.push(found)
          }
        }
      } catch {
        // ignore postback failure
      }
    }
  }

  return { discovered, directStudyRegisterPage }
}

async function openInitialStudyRegister(username, password, options) {
  const configuredBase = resolveQldtBaseUrl(options.baseUrl, options.env)
  const resolvedBase = configuredBase ? await resolveActiveRelayBaseUrl(configuredBase, options) : ''
  const baseCandidates = resolvedBase
    ? [resolvedBase]
    : ['https://qldt.actvn.edu.vn', BASE_URL]
  const loginPaths = options.loginPath
    ? [options.loginPath]
    : ['/CMCSoft.IU.Web.Info/Login.aspx', '/CMCSoft.IU.Web.info/Login.aspx']

  let lastError = null

  for (const baseUrl of baseCandidates) {
    for (const loginPath of loginPaths) {
      let auth
      try {
        auth = await loginQldt(username, password, { ...options, baseUrl, loginPath })
      } catch (error) {
        if (
          error instanceof QldtError
          && (
            error.code === 'INVALID_CREDENTIALS'
            || error.code === 'UPSTREAM_IP_BLOCKED'
            || error.code === 'RELAY_OFFLINE'
            || error.code === 'RELAY_UNAUTHORIZED'
          )
        ) {
          throw error
        }
        lastError = error
        continue
      }

      const { fetchWithCookies, loginResult, limits, loginUrl } = auth
      if (isStudyRegisterPage(loginResult.html)) {
        return { fetchWithCookies, loginResult, limits, initialPage: loginResult }
      }

      const tryCandidateUrls = async (urls, refererUrl) => {
        let sawErrorPage = false
        for (const targetUrl of urls) {
          let page
          try {
            page = await qldtRequest(
              fetchWithCookies,
              targetUrl,
              {
                method: 'GET',
                headers: { referer: refererUrl || loginResult.url || loginUrl || LOGIN_URL },
              },
              limits
            )
          } catch (error) {
            lastError = error
            continue
          }

          if (isStudyRegisterPage(page.html)) {
            return { page, sawErrorPage: false }
          }
          if (/ErrorPage/i.test(page.url || '')) sawErrorPage = true
          try {
            ensureStudyRegisterSession(page)
          } catch (error) {
            lastError = error
          }
        }
        return { page: null, sawErrorPage }
      }

      const candidateUrls = discoverStudyRegisterUrls(loginResult, baseUrl)
      const firstAttempt = await tryCandidateUrls(candidateUrls, loginResult.url || loginUrl)
      if (firstAttempt.page) {
        return { fetchWithCookies, loginResult, limits, initialPage: firstAttempt.page }
      }

      if (firstAttempt.sawErrorPage) {
        const { discovered: warmedUrls, directStudyRegisterPage } = await warmUpSessionForStudyRegister(
          fetchWithCookies,
          loginResult,
          baseUrl,
          limits
        )
        if (directStudyRegisterPage) {
          return { fetchWithCookies, loginResult, limits, initialPage: directStudyRegisterPage }
        }
        const secondAttempt = await tryCandidateUrls(warmedUrls, `${baseUrl}/CMCSoft.IU.Web.Info/Home.aspx`)
        if (secondAttempt.page) {
          return { fetchWithCookies, loginResult, limits, initialPage: secondAttempt.page }
        }
      }
    }
  }

  throw lastError || new QldtError('STUDY_REGISTER_UNAVAILABLE', 'Không thể mở trang Đăng ký học (StudyRegister.aspx) trên QLĐT.', 502)
}

export async function fetchQldtStudyRegister(username, password, options = {}) {
  const { fetchWithCookies, limits, initialPage } = await openInitialStudyRegister(username, password, options)
  const totalBudgetMs = options.totalBudgetMs || 50_000
  const startedAt = Date.now()
  const logger = options.logger || console

  const initialParsed = parseStudyRegisterPage(initialPage.html)
  if (!initialParsed.courseOptions.length && initialParsed.errorInfo) {
    throw new QldtError('STUDY_REGISTER_UNAVAILABLE', initialParsed.errorInfo, 422)
  }

  const academicYears = initialParsed.academicYears.length
    ? initialParsed.academicYears
    : [{ value: '', label: initialParsed.selectedAcademicYear || 'Mặc định', selected: true }]
  const fields = initialParsed.fields.length
    ? initialParsed.fields
    : [{ value: '', label: initialParsed.selectedField || 'Mặc định', selected: true }]

  const coursesMap = new Map()
  const allAcademicYears = new Set()
  const allFields = new Set()
  let partial = false
  let lastCourseError = ''

  let currentPage = initialPage
  let currentParsed = initialParsed

  const collectCoursesInCurrentScope = async () => {
    const scopeYear = currentParsed.selectedAcademicYear || ''
    const scopeField = currentParsed.selectedField || ''
    if (scopeYear) allAcademicYears.add(scopeYear)
    if (scopeField) allFields.add(scopeField)

    const optionsList = currentParsed.courseOptions
    const preloadedCourseValue = currentParsed.selectedWeekDay === '0' ? currentParsed.selectedCourseOption?.value : null

    for (const option of optionsList) {
      const courseKey = `${scopeYear}|${scopeField}|${option.value}`
      if (!coursesMap.has(courseKey)) {
        coursesMap.set(courseKey, {
          courseId: option.value,
          courseCode: '',
          courseName: option.name,
          credits: option.credits,
          academicYear: scopeYear,
          field: scopeField,
          classes: [],
        })
      }
      const entry = coursesMap.get(courseKey)

      let classRows
      if (preloadedCourseValue && option.value === preloadedCourseValue && currentParsed.registrationClasses.length > 0) {
        classRows = currentParsed.registrationClasses
      } else {
        if (Date.now() - startedAt > totalBudgetMs) {
          partial = true
          break
        }
        const postForCourse = async (sourcePage) => {
          const postUrl = resolveFormPostUrl(sourcePage.html, sourcePage.url)
          const $src = cheerio.load(sourcePage.html)
          const btnEl = $src('input[name="btnViewCourseClass"], #btnViewCourseClass').first()
          const btnVal = btnEl.attr('value') || 'Hiển thị lớp'
          const form = formFields(sourcePage.html, false)
          form.set('__EVENTTARGET', '')
          form.set('__EVENTARGUMENT', '')
          form.set('__LASTFOCUS', '')
          form.set('drpCourse', option.value)
          if ($src('select[name="drpWeekDay"] option[value="0"]').length > 0) {
            form.set('drpWeekDay', '0')
          }
          form.set('btnViewCourseClass', btnVal)

          const res = await qldtRequest(
            fetchWithCookies,
            postUrl,
            {
              method: 'POST',
              headers: buildPostHeaders(postUrl),
              body: form,
            },
            limits
          )
          ensureStudyRegisterSession(res)
          return res
        }

        try {
          const nextPage = await postForCourse(currentPage)
          currentPage = nextPage
          currentParsed = parseStudyRegisterPage(nextPage.html)
          classRows = currentParsed.registrationClasses
        } catch (err) {
          lastCourseError = err?.message || String(err || '')
          // If one postback returned ErrorPage.html, try recovering from initialPage
          try {
            const recoveredPage = currentPage !== initialPage
              ? await postForCourse(initialPage)
              : null
            if (recoveredPage) {
              currentPage = recoveredPage
              currentParsed = parseStudyRegisterPage(recoveredPage.html)
              classRows = currentParsed.registrationClasses
            } else {
              partial = true
              classRows = []
            }
          } catch (retryErr) {
            lastCourseError = retryErr?.message || lastCourseError
            partial = true
            classRows = []
          }
        }
      }

      if (classRows.length > 0) {
        entry.courseCode = classRows[0].courseCode || entry.courseCode
        const seenClasses = new Set(entry.classes.map((item) => item.id))
        for (const cls of classRows) {
          const enriched = {
            ...cls,
            courseId: entry.courseId,
            courseName: entry.courseName,
            credits: entry.credits,
          }
          if (!seenClasses.has(enriched.id)) {
            seenClasses.add(enriched.id)
            entry.classes.push(enriched)
          }
        }
      }
    }
  }

  // First collect the initial active cohort/field immediately
  await collectCoursesInCurrentScope()

  // If multiple academic years or fields exist (e.g. multi-field registration), crawl up to 6 extra scopes
  const extraTargets = []
  for (const year of academicYears.slice(0, 4)) {
    for (const field of fields.slice(0, 4)) {
      if (year.value === (academicYears.find((y) => y.selected)?.value || academicYears[0]?.value)
        && field.value === (fields.find((f) => f.selected)?.value || fields[0]?.value)) {
        continue
      }
      extraTargets.push({ year, field })
    }
  }

  for (const target of extraTargets.slice(0, 6)) {
    if (Date.now() - startedAt > totalBudgetMs) {
      partial = true
      break
    }
    if (target.year.value && selectedOptionValue(currentPage.html, 'drpAcademicYear') !== target.year.value) {
      const postUrl = resolveFormPostUrl(currentPage.html, currentPage.url)
      const nextPage = await qldtRequest(
        fetchWithCookies,
        postUrl,
        {
          method: 'POST',
          headers: buildPostHeaders(postUrl),
          body: configurePostbackForm(currentPage.html, 'drpAcademicYear', 'drpAcademicYear', target.year.value),
        },
        limits
      )
      ensureStudyRegisterSession(nextPage)
      currentPage = nextPage
      currentParsed = parseStudyRegisterPage(nextPage.html)
    }

    if (target.field.value && selectedOptionValue(currentPage.html, 'drpField') !== target.field.value) {
      const postUrl = resolveFormPostUrl(currentPage.html, currentPage.url)
      const nextPage = await qldtRequest(
        fetchWithCookies,
        postUrl,
        {
          method: 'POST',
          headers: buildPostHeaders(postUrl),
          body: configurePostbackForm(currentPage.html, 'drpField', 'drpField', target.field.value),
        },
        limits
      )
      ensureStudyRegisterSession(nextPage)
      currentPage = nextPage
      currentParsed = parseStudyRegisterPage(nextPage.html)
    }

    await collectCoursesInCurrentScope()
  }

  const courses = [...coursesMap.values()]
  logger.info(
    '[qldt] StudyRegister fetched',
    JSON.stringify({
      semester: initialParsed.semester,
      term: initialParsed.term,
      courseCount: courses.length,
      classCount: courses.reduce((sum, item) => sum + item.classes.length, 0),
      partial,
    })
  )

  return {
    mode: 'qldt',
    user: username,
    student: initialParsed.student,
    title: initialParsed.title,
    semester: initialParsed.semester,
    term: initialParsed.term,
    minCredit: initialParsed.minCredit,
    maxCredit: initialParsed.maxCredit,
    registrationWindow: initialParsed.registrationWindow,
    academicYears: [...allAcademicYears],
    fields: [...allFields],
    courses,
    registeredClasses: initialParsed.registeredClasses,
    partial,
    warning: partial && lastCourseError ? lastCourseError : '',
  }
}
