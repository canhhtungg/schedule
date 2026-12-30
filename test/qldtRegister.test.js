import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createStudyRegisterHandler } from '../server/apiHandlers.js'
import {
  fetchQldtStudyRegister,
  parseStudyRegisterHtml,
  parseStudyRegisterSchedule,
  periodsToTimeRange,
} from '../server/qldtRegister.js'
import { QldtError } from '../server/qldt.js'

const FIXTURE_HTML = readFileSync(new URL('./fixtures/study-register.anonymized.html', import.meta.url), 'utf8')

const hidden = (state) => `<input type="hidden" name="__VIEWSTATE" value="${state}">
  <input type="hidden" name="__VIEWSTATEGENERATOR" value="GEN-${state}">
  <input type="hidden" name="__EVENTVALIDATION" value="VALID-${state}">
  <input type="hidden" name="__EVENTTARGET" value="">
  <input type="hidden" name="__EVENTARGUMENT" value="">
  <input type="hidden" name="__LASTFOCUS" value="">`

test('periodsToTimeRange computes exact KMA period times', () => {
  assert.deepEqual(periodsToTimeRange('1,2,3'), { startTime: '07:00', endTime: '09:25', time: '07:00 – 09:25' })
  assert.deepEqual(periodsToTimeRange('4,5,6'), { startTime: '09:35', endTime: '12:00', time: '09:35 – 12:00' })
  assert.deepEqual(periodsToTimeRange('7,8,9'), { startTime: '12:30', endTime: '14:55', time: '12:30 – 14:55' })
  assert.deepEqual(periodsToTimeRange('10,11,12'), { startTime: '15:05', endTime: '17:30', time: '15:05 – 17:30' })
  assert.deepEqual(periodsToTimeRange('13,14,15,16'), { startTime: '18:00', endTime: '21:15', time: '18:00 – 21:15' })
})

test('parseStudyRegisterSchedule expands numbered StudyRegister blocks into concrete dates', () => {
  const schedule = parseStudyRegisterSchedule(
    'Từ 19/04/2027 đến 25/04/2027: (1)\n   Thứ 2 tiết 1,2,3 (LT)\nTừ 10/05/2027 đến 16/05/2027: (2)\n   Thứ 2 tiết 1,2,3 (LT)\n   Thứ 4 tiết 1,2,3 (LT)',
    '502-TA1 TA1- 8T-HN'
  )
  assert.equal(schedule.timeSummary, '07:00 – 09:25')
  assert.deepEqual(schedule.dates, ['2027-04-19', '2027-05-10', '2027-05-12'])
  assert.equal(schedule.sessions[0].studyType, 'LT')
  assert.equal(schedule.sessions[0].room, '502-TA1 TA1- 8T-HN')
})

test('parseStudyRegisterHtml extracts metadata, all 7 courses, and class schedule details from anonymized fixture', () => {
  const parsed = parseStudyRegisterHtml(FIXTURE_HTML)
  assert.equal(parsed.semester, '2026_2027_2')
  assert.equal(parsed.term, '1')
  assert.equal(parsed.minCredit, 0)
  assert.equal(parsed.maxCredit, 25)
  assert.equal(parsed.courses.length, 7)

  const cloudCourse = parsed.courses[0]
  assert.equal(cloudCourse.courseName, 'An toàn điện toán đám mây')
  assert.equal(cloudCourse.courseCode, 'AT.TM6')
  assert.equal(cloudCourse.credits, 3)
  assert.equal(cloudCourse.classes.length, 4)

  const a2101 = cloudCourse.classes[0]
  assert.equal(a2101.className, 'An toàn điện toán đám mây-2-26 (A2101)')
  assert.equal(a2101.cohort, 'AT21')
  assert.equal(a2101.timeSummary, '07:00 – 09:25')
  assert.equal(a2101.room, '502-TA1 TA1- 8T-HN')
  assert.equal(a2101.maxStudents, 80)
  assert.equal(a2101.registeredStudents, 0)
  assert.ok(a2101.dates.includes('2027-04-19'))
  assert.ok(a2101.dates.includes('2027-05-10'))
  assert.equal(cloudCourse.classes[2].timeSummary, '15:05 – 17:30')
  assert.equal(cloudCourse.classes[3].timeSummary, '09:35 – 12:00')
})

test('fetchQldtStudyRegister logs in and crawls all courses via btnViewCourseClass postbacks', async () => {
  const postCalls = []
  const registerPage = ({ state, selectedCourseId, classRows }) => `<html><form method="post" action="./StudyRegister.aspx">
    ${hidden(state)}
    <span id="PageHeader1_lblUserFullName">Sinh viên(AT210000)</span>
    <span id="lblStudent">AT210000 - Sinh viên</span>
    <span id="lblTitle">Danh sách lớp học phần học kỳ 2 năm học 2026_2027 đợt học 1</span>
    <input type="hidden" name="hidSemester" id="hidSemester" value="2026_2027_2" />
    <input type="hidden" name="hidTerm" id="hidTerm" value="1" />
    <select name="drpAcademicYear"><option selected="selected" value="Y1">AT21</option></select>
    <select name="drpField"><option selected="selected" value="F1">AT21 - ATTT</option></select>
    <select name="drpCourse">
      <option value="">-- Chọn --</option>
      <option value="C1"${selectedCourseId === 'C1' ? ' selected="selected"' : ''}>Môn Một (3 TC)</option>
      <option value="C2"${selectedCourseId === 'C2' ? ' selected="selected"' : ''}>Môn Hai (2 TC)</option>
    </select>
    <select name="drpWeekDay"><option selected="selected" value="0">Cả tuần</option></select>
    <input type="submit" name="btnViewCourseClass" value="Hiển thị lớp" />
    <table id="gridRegistration">
      <tr class="DataGridFixedHeader"><td>STT</td><td>Chọn</td><td>Lớp</td><td>HP</td><td>TG</td><td>ĐĐ</td><td>GV</td><td>Sĩ số</td><td>ĐK</td></tr>
      ${classRows}
    </table>
    <span id="lblErrorInfo"></span>
  </form></html>`

  const rowHtml = (code, name, sched, room, gv = 'TS. A') => `<tr class="cssListItem">
    <td>1</td><td><input type="radio" name="r1" /></td>
    <td><span id="gridRegistration_lblCourseClass_0">${name}</span></td>
    <td><span id="gridRegistration_lblCourseName_0">${code}</span></td>
    <td>${sched}</td><td>${room}</td><td>${gv}</td>
    <td><span id="gridRegistration_lblExpectationStudent_0">70</span></td>
    <td><span id="gridRegistration_lblCurrentStudent_0">10</span></td>
  </tr>`

  const fetchImpl = async (url, init = {}) => {
    const method = init.method || 'GET'
    if (String(url).endsWith('/Login.aspx') && method === 'GET') {
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    if (String(url).endsWith('/Login.aspx')) {
      return new Response('<span id="PageHeader1_lblUserFullName">Sinh viên</span>', { headers: { 'content-type': 'text/html' } })
    }
    if (method === 'GET') {
      return new Response(
        registerPage({
          state: 'sr-init',
          selectedCourseId: 'C1',
          classRows: rowHtml('MON1', 'Môn Một-2-26 (A2101)', 'Từ 19/04/2027 đến 25/04/2027: (1)<br>Thứ 2 tiết 1,2,3 (LT)', '502-TA1'),
        }),
        { headers: { 'content-type': 'text/html' } }
      )
    }

    const fields = new URLSearchParams(init.body)
    postCalls.push(Object.fromEntries(fields.entries()))
    assert.equal(fields.get('__VIEWSTATE'), 'sr-init')
    assert.equal(fields.get('drpCourse'), 'C2')
    assert.equal(fields.get('btnViewCourseClass'), 'Hiển thị lớp')
    return new Response(
      registerPage({
        state: 'sr-c2',
        selectedCourseId: 'C2',
        classRows: rowHtml('MON2', 'Môn Hai-2-26 (A2102)', 'Từ 19/04/2027 đến 25/04/2027: (1)<br>Thứ 3 tiết 4,5,6 (LT)', '301-TA1', 'ThS. B'),
      }),
      { headers: { 'content-type': 'text/html' } }
    )
  }

  const result = await fetchQldtStudyRegister('AT210000', 'secret', {
    fetchImpl,
    logger: { info: () => {} },
  })

  // Only 1 POST needed because C1 was preloaded on initial GET
  assert.equal(postCalls.length, 1)
  assert.equal(result.courses.length, 2)
  assert.equal(result.courses[0].classes[0].courseCode, 'MON1')
  assert.equal(result.courses[1].classes[0].courseCode, 'MON2')
  assert.equal(result.courses[1].classes[0].teacher, 'ThS. B')
  assert.equal(result.courses[1].classes[0].timeSummary, '09:35 – 12:00')
})

test('createStudyRegisterHandler validates credentials, scrubs password, and supports HTML import', async () => {
  const response = () => {
    const headers = {}
    return {
      statusCode: 0,
      setHeader(name, value) { headers[name.toLowerCase()] = value },
      end(payload) { this.payload = JSON.parse(payload) },
      headers,
    }
  }

  const handler = createStudyRegisterHandler({
    fetchStudyRegister: async (username, password) => ({ mode: 'qldt', user: username, courses: [], passwordSaw: Boolean(password) }),
  })

  const missingRes = response()
  await handler({ method: 'POST', body: { mode: 'qldt', username: 'AT21', password: '' }, headers: { 'content-type': 'application/json' } }, missingRes)
  assert.equal(missingRes.statusCode, 400)
  assert.equal(missingRes.payload.code, 'MISSING_CREDENTIALS')

  const body = { mode: 'qldt', username: 'AT210000', password: 'my-secret-password' }
  const okRes = response()
  await handler({ method: 'POST', body, headers: { 'content-type': 'application/json' } }, okRes)
  assert.equal(okRes.statusCode, 200)
  assert.equal(body.password, '')

  const htmlRes = response()
  await handler({ method: 'POST', body: { mode: 'html', content: FIXTURE_HTML }, headers: { 'content-type': 'application/json' } }, htmlRes)
  assert.equal(htmlRes.statusCode, 200)
  assert.equal(htmlRes.payload.courses.length, 7)

  const invalidHtmlRes = response()
  await handler({ method: 'POST', body: { mode: 'html', content: '<html><input name="txtPassword"></html>' }, headers: { 'content-type': 'application/json' } }, invalidHtmlRes)
  assert.equal(invalidHtmlRes.statusCode, 422)
  assert.ok(QldtError)
})

test('fetchQldtStudyRegister discovers StudyRegister link from Home.aspx and reports portal alert when unavailable', async () => {
  const visitedUrls = []
  const discoveryFetch = async (url, init = {}) => {
    visitedUrls.push(String(url))
    if (String(url).endsWith('/Login.aspx') && (init.method || 'GET') === 'GET') {
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    if (String(url).endsWith('/Login.aspx')) {
      return new Response('<span id="PageHeader1_lblUserFullName">Sinh viên</span><a href="/CMCSoft.IU.Web.info/StudyRegister/StudyRegister.aspx?id=custom">Đăng ký</a>', { headers: { 'content-type': 'text/html' } })
    }
    if (String(url).includes('?id=custom') || ((init.method || 'GET') === 'POST' && String(url).includes('StudyRegister.aspx'))) {
      return new Response(FIXTURE_HTML, { headers: { 'content-type': 'text/html' } })
    }
    return new Response('<html><title>Home</title></html>', { headers: { 'content-type': 'text/html' } })
  }

  const res = await fetchQldtStudyRegister('AT210000', 'secret', {
    fetchImpl: discoveryFetch,
    logger: { info: () => {} },
  })
  assert.equal(res.courses.length, 7)
  assert.ok(visitedUrls.some((u) => u.includes('/StudyRegister/StudyRegister.aspx?id=custom')))

  const alertFetch = async (url, init = {}) => {
    if (String(url).endsWith('/Login.aspx') && (init.method || 'GET') === 'GET') {
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    if (String(url).endsWith('/Login.aspx')) {
      return new Response('<span id="PageHeader1_lblUserFullName">Sinh viên</span>', { headers: { 'content-type': 'text/html' } })
    }
    return new Response('<html><script>alert("Chưa đến thời gian đăng ký!");</script></html>', { headers: { 'content-type': 'text/html' } })
  }

  await assert.rejects(
    fetchQldtStudyRegister('AT210000', 'secret', { fetchImpl: alertFetch, logger: { info: () => {} } }),
    (error) => {
      assert.ok(error instanceof QldtError)
      assert.equal(error.code, 'STUDY_REGISTER_UNAVAILABLE')
      assert.match(error.message, /Chưa đến thời gian đăng ký!/)
      return true
    }
  )
})

test('parseStudyRegisterHtml merges multi-page snapshots separated by KMA_PAGE_SPLIT', () => {
  const makePage = (selectedCourseId, rowName, rowCode, sched) => `<html><form method="post" action="./StudyRegister.aspx">
    <span id="lblStudent">AT210000 - Sinh viên</span>
    <span id="lblTitle">Danh sách lớp học phần học kỳ 2 năm học 2026_2027</span>
    <input type="hidden" name="hidSemester" id="hidSemester" value="2026_2027_2" />
    <input type="hidden" name="hidTerm" id="hidTerm" value="1" />
    <select name="drpAcademicYear"><option selected="selected" value="Y1">AT21</option></select>
    <select name="drpField"><option selected="selected" value="F1">AT21 - ATTT</option></select>
    <select name="drpCourse">
      <option value="C1"${selectedCourseId === 'C1' ? ' selected="selected"' : ''}>Môn Một (3 TC)</option>
      <option value="C2"${selectedCourseId === 'C2' ? ' selected="selected"' : ''}>Môn Hai (2 TC)</option>
    </select>
    <select name="drpWeekDay"><option selected="selected" value="0">Cả tuần</option></select>
    <input type="submit" name="btnViewCourseClass" value="Hiển thị lớp" />
    <table id="gridRegistration">
      <tr class="DataGridFixedHeader"><td>STT</td><td>Chọn</td><td>Lớp</td><td>HP</td><td>TG</td><td>ĐĐ</td><td>GV</td><td>Sĩ số</td><td>ĐK</td></tr>
      <tr class="cssListItem">
        <td>1</td><td><input type="radio" name="r1" /></td>
        <td><span id="gridRegistration_lblCourseClass_0">${rowName}</span></td>
        <td><span id="gridRegistration_lblCourseName_0">${rowCode}</span></td>
        <td>${sched}</td><td>502-TA1</td><td>TS. A</td>
        <td><span id="gridRegistration_lblExpectationStudent_0">70</span></td>
        <td><span id="gridRegistration_lblCurrentStudent_0">10</span></td>
      </tr>
    </table>
  </form></html>`

  const combinedHtml = [
    makePage('C1', 'Môn Một-2-26 (A2101)', 'MON1', 'Từ 19/04/2027 đến 25/04/2027: (1)<br>Thứ 2 tiết 1,2,3 (LT)'),
    makePage('C2', 'Môn Hai-2-26 (A2101)', 'MON2', 'Từ 20/04/2027 đến 26/04/2027: (1)<br>Thứ 3 tiết 4,5,6 (LT)'),
  ].join('\n<!-- KMA_PAGE_SPLIT -->\n')

  const parsed = parseStudyRegisterHtml(combinedHtml)
  assert.equal(parsed.mode, 'html')
  assert.equal(parsed.courses.length, 2)
  assert.equal(parsed.courses[0].classes.length, 1)
  assert.equal(parsed.courses[1].classes.length, 1)
  assert.equal(parsed.courses[0].classes[0].courseCode, 'MON1')
  assert.equal(parsed.courses[1].classes[0].courseCode, 'MON2')
  assert.equal(parsed.partial, false)
})

test('fetchQldtStudyRegister falls back to lowercase /CMCSoft.IU.Web.info/Login.aspx when .Info fails', async () => {
  const loginUrls = []
  let activeVariant = ''
  const fetchImpl = async (url, init = {}) => {
    const urlStr = String(url)
    const method = init.method || 'GET'
    if (urlStr.includes('/Login.aspx') && method === 'GET') {
      loginUrls.push(urlStr)
      activeVariant = urlStr.includes('.info/') ? 'lower' : 'upper'
      return new Response(`<form>${hidden('login')}<input name="txtUserName"><input name="txtPassword"></form>`, { headers: { 'content-type': 'text/html' } })
    }
    if (urlStr.includes('/Login.aspx')) {
      return new Response('<span id="PageHeader1_lblUserFullName">Sinh viên</span>', { headers: { 'content-type': 'text/html' } })
    }
    if (activeVariant === 'upper') {
      const errRes = new Response('<html><title>Error</title></html>', { headers: { 'content-type': 'text/html' } })
      Object.defineProperty(errRes, 'url', { value: 'https://qldt.actvn.edu.vn/cmcsoft.iu.web.info/ErrorPage.html' })
      return errRes
    }
    return new Response(FIXTURE_HTML, { headers: { 'content-type': 'text/html' } })
  }

  const res = await fetchQldtStudyRegister('AT210000', 'secret', {
    fetchImpl,
    baseUrl: 'https://qldt.actvn.edu.vn',
    totalBudgetMs: 5000,
    logger: { info: () => {} },
  })
  assert.ok(loginUrls.some((u) => u.includes('/CMCSoft.IU.Web.Info/Login.aspx')))
  assert.ok(loginUrls.some((u) => u.includes('/CMCSoft.IU.Web.info/Login.aspx')))
  assert.equal(res.courses.length, 7)
})

test('fetchQldtStudyRegister fails fast on QLĐT HTTP 403 IP/VPN block without retrying all variants', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    return new Response(
      '<html><title>403 - Access Denied</title><body><p>Please turn off your VPN or proxy to continue.</p></body></html>',
      { status: 403, headers: { 'content-type': 'text/html' } }
    )
  }

  await assert.rejects(fetchQldtStudyRegister('AT210153', 'secret', { fetchImpl }), (error) => {
    assert.equal(error.code, 'UPSTREAM_IP_BLOCKED')
    assert.match(error.message, /403/)
    return true
  })
  assert.equal(calls, 1)
})
