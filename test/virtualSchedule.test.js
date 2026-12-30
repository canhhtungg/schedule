import assert from 'node:assert/strict'
import test from 'node:test'
import { createVirtualAiScheduleHandler } from '../server/aiHandlers.js'
import { buildVirtualAiSystemPrompt, parseVirtualAiResponse } from '../server/virtualAiSchedule.js'
import {
  calculateTotalCredits,
  classifyCoursesIntoTerms,
  findVirtualClassConflicts,
  mergeVirtualCatalog,
  parseImportedVirtualPlan,
  toggleSelectedClass,
  virtualClassesToCalendarEvents,
  wouldClassConflict,
} from '../src/virtualScheduleUtils.js'

const sampleCatalog = {
  title: 'Học kỳ 2 năm học 2026_2027 đợt học 1',
  semester: '2026_2027_2',
  minCredit: 0,
  maxCredit: 25,
  courses: [
    {
      courseId: 'c1',
      courseCode: 'AT.TM6',
      courseName: 'An toàn điện toán đám mây',
      credits: 3,
      classes: [
        {
          id: 'cls-a1',
          courseId: 'c1',
          courseCode: 'AT.TM6',
          courseName: 'An toàn điện toán đám mây',
          credits: 3,
          className: 'Đám mây (A2101)',
          room: '502-TA1',
          teacher: '',
          timeSummary: '07:00 – 09:25',
          blocks: [{ startDate: '2027-04-19', endDate: '2027-04-25', weekday: 1, time: '07:00 – 09:25' }],
          sessions: [{ date: '2027-04-19', weekday: 1, startTime: '07:00', endTime: '09:25', time: '07:00 – 09:25', room: '502-TA1', studyType: 'LT' }],
        },
        {
          id: 'cls-a2',
          courseId: 'c1',
          courseCode: 'AT.TM6',
          courseName: 'An toàn điện toán đám mây',
          credits: 3,
          className: 'Đám mây (A2102)',
          room: '503-TA1',
          teacher: '',
          timeSummary: '09:35 – 12:00',
          blocks: [{ startDate: '2027-04-19', endDate: '2027-04-25', weekday: 1, time: '09:35 – 12:00' }],
          sessions: [{ date: '2027-04-19', weekday: 1, startTime: '09:35', endTime: '12:00', time: '09:35 – 12:00', room: '503-TA1', studyType: 'LT' }],
        },
      ],
    },
    {
      courseId: 'c2',
      courseCode: 'AT.AM2',
      courseName: 'Giao thức an toàn mạng',
      credits: 3,
      classes: [
        {
          id: 'cls-b1',
          courseId: 'c2',
          courseCode: 'AT.AM2',
          courseName: 'Giao thức an toàn mạng',
          credits: 3,
          className: 'Giao thức (A2101)',
          room: '301-TA1',
          teacher: 'TS. Nam',
          timeSummary: '07:00 – 09:25',
          blocks: [{ startDate: '2027-04-19', endDate: '2027-04-25', weekday: 1, time: '07:00 – 09:25' }],
          sessions: [{ date: '2027-04-19', weekday: 1, startTime: '07:00', endTime: '09:25', time: '07:00 – 09:25', room: '301-TA1', studyType: 'LT' }],
        },
        {
          id: 'cls-b2',
          courseId: 'c2',
          courseCode: 'AT.AM2',
          courseName: 'Giao thức an toàn mạng',
          credits: 3,
          className: 'Giao thức (A2102)',
          room: '302-TA1',
          teacher: 'TS. Nam',
          timeSummary: '15:05 – 17:30',
          blocks: [{ startDate: '2027-04-20', endDate: '2027-04-25', weekday: 2, time: '15:05 – 17:30' }],
          sessions: [{ date: '2027-04-20', weekday: 2, startTime: '15:05', endTime: '17:30', time: '15:05 – 17:30', room: '302-TA1', studyType: 'LT' }],
        },
      ],
    },
  ],
}

test('toggleSelectedClass replaces class of the same course and toggles off', () => {
  const a1 = sampleCatalog.courses[0].classes[0]
  const a2 = sampleCatalog.courses[0].classes[1]
  const b2 = sampleCatalog.courses[1].classes[1]

  let selected = toggleSelectedClass([], a1)
  selected = toggleSelectedClass(selected, b2)
  assert.deepEqual(selected.map((c) => c.id), ['cls-a1', 'cls-b2'])
  assert.equal(calculateTotalCredits(selected), 6)

  // Selecting a2 replaces a1 automatically
  selected = toggleSelectedClass(selected, a2)
  assert.deepEqual(selected.map((c) => c.id), ['cls-b2', 'cls-a2'])

  // Clicking a2 again removes it
  selected = toggleSelectedClass(selected, a2)
  assert.deepEqual(selected.map((c) => c.id), ['cls-b2'])
})

test('detects schedule conflicts between classes on the same date and time', () => {
  const a1 = sampleCatalog.courses[0].classes[0]
  const b1 = sampleCatalog.courses[1].classes[0]
  const b2 = sampleCatalog.courses[1].classes[1]

  const conflictWithA1 = wouldClassConflict(b1, [a1])
  assert.equal(conflictWithA1.length, 1)
  assert.equal(conflictWithA1[0].withClassId, 'cls-a1')

  assert.equal(wouldClassConflict(b2, [a1]).length, 0)

  const summary = findVirtualClassConflicts([a1, b1])
  assert.equal(summary.conflicts.length, 1)
  assert.ok(summary.conflictingClassIds.has('cls-a1'))
  assert.ok(summary.conflictingClassIds.has('cls-b1'))

  const events = virtualClassesToCalendarEvents([a1, b1])
  assert.equal(events.length, 2)
  assert.ok(events.every((ev) => ev.isConflict))
  assert.notEqual(events[0].color, events[1].color)
})

test('mergeVirtualCatalog combines classes across HTML imports and parseImportedVirtualPlan handles JSON', () => {
  const part1 = { ...sampleCatalog, courses: [{ ...sampleCatalog.courses[0] }, { ...sampleCatalog.courses[1], classes: [] }] }
  const part2 = { ...sampleCatalog, courses: [{ ...sampleCatalog.courses[0], classes: [] }, { ...sampleCatalog.courses[1] }] }
  const merged = mergeVirtualCatalog(part1, part2)
  assert.equal(merged.courses[0].classes.length, 2)
  assert.equal(merged.courses[1].classes.length, 2)
  assert.equal(merged.partial, false)

  const parsedPlan = parseImportedVirtualPlan(JSON.stringify({ name: 'PA1', selectedClassIds: ['cls-a1', 'cls-b2'] }))
  assert.equal(parsedPlan.type, 'plan')
  assert.deepEqual(parsedPlan.selectedClassIds, ['cls-a1', 'cls-b2'])
})

test('virtual AI prompt annotates pairwise conflicts and parser validates real class IDs', async () => {
  const prompt = buildVirtualAiSystemPrompt(sampleCatalog, ['cls-a1'])
  assert.match(prompt, /TRÙNG: cls-b1/)
  assert.match(prompt, /\[ĐỢT 1\]/)
  assert.match(prompt, /\[ĐANG CHỌN\]/)

  const parsed = parseVirtualAiResponse(
    JSON.stringify({
      reply: 'Đã chọn 2 lớp không trùng lịch.',
      planTitle: 'Phương án tối ưu',
      selectedClassIds: ['cls-a1', 'cls-a2', 'cls-b2', 'fake-id-999'],
    }),
    sampleCatalog
  )
  // cls-a2 is dropped because cls-a1 of the same course was already picked; fake-id-999 is dropped
  assert.deepEqual(parsed.selectedClassIds, ['cls-a1', 'cls-b2'])
  assert.equal(parsed.totalCredits, 6)
  assert.equal(parsed.conflicts.length, 0)

  const handler = createVirtualAiScheduleHandler({
    env: { GROQ_API_KEY: 'gsk_test' },
    callGroq: async () => JSON.stringify({
      reply: 'Gợi ý 6 TC',
      planTitle: 'PA AI',
      selectedClassIds: ['cls-a1', 'cls-b2'],
    }),
  })
  const res = {
    statusCode: 0,
    headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v },
    end(p) { this.payload = JSON.parse(p) },
  }
  await handler(
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: {
        messages: [{ role: 'user', content: 'Xếp giúp mình 2 môn không trùng lịch' }],
        catalog: sampleCatalog,
        selectedClassIds: [],
      },
    },
    res
  )
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.payload.selectedClassIds, ['cls-a1', 'cls-b2'])
  assert.equal(res.payload.totalCredits, 6)
})

test('classifyCoursesIntoTerms splits courses into term 1 and term 2 based on first session dates', () => {
  const courses = [
    {
      courseId: 't2-1',
      courseName: 'Môn Đợt 2A',
      credits: 3,
      classes: [{ id: '1', dates: ['2027-04-19', '2027-06-20'] }],
    },
    {
      courseId: 't1-1',
      courseName: 'Môn Đợt 1A',
      credits: 3,
      classes: [{ id: '2', dates: ['2027-02-15', '2027-04-10'] }],
    },
    {
      courseId: 't1-2',
      courseName: 'Môn Đợt 1B',
      credits: 2,
      classes: [{ id: '3', dates: ['2027-02-17', '2027-04-12'] }],
    },
    {
      courseId: 't2-2',
      courseName: 'Môn Đợt 2B',
      credits: 3,
      classes: [{ id: '4', dates: ['2027-04-21', '2027-06-25'] }],
    },
    {
      courseId: 'nodate',
      courseName: 'Môn chưa có lớp',
      credits: 2,
      classes: [],
    },
  ]

  const grouped = classifyCoursesIntoTerms(courses)
  assert.deepEqual(grouped.term1.courses.map((c) => c.courseId), ['t1-1', 't1-2'])
  assert.deepEqual(grouped.term2.courses.map((c) => c.courseId), ['t2-1', 't2-2'])
  assert.deepEqual(grouped.unknown.courses.map((c) => c.courseId), ['nodate'])
  assert.equal(grouped.term1.startDate, '2027-02-15')
  assert.equal(grouped.term2.startDate, '2027-04-19')
})

test('createVirtualAiScheduleHandler retries without json_object when Groq returns json_validate_failed', async () => {
  const calls = []
  const fetchImpl = async (_url, init) => {
    const parsedBody = JSON.parse(init.body)
    calls.push(parsedBody)
    if (parsedBody.response_format) {
      return new Response(
        JSON.stringify({
          error: {
            code: 'json_validate_failed',
            message: 'Failed to validate JSON. Please adjust your prompt.',
            failed_generation: 'not valid json',
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      )
    }
    return new Response(
      JSON.stringify({
        choices: [{
          message: {
            content: '```json\n{"reply":"Đã chọn lớp buổi sáng","planTitle":"Đợt 1 sáng","selectedClassIds":["cls-a1","cls-b2"]}\n```',
          },
        }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
  }

  const handler = createVirtualAiScheduleHandler({
    env: { GROQ_API_KEY: 'gsk_test', GROQ_MODEL: 'openai/gpt-oss-120b' },
    fetchImpl,
  })
  const res = {
    statusCode: 0,
    body: null,
    status(c) { this.statusCode = c; return this },
    setHeader() {},
    json(b) { this.body = b; return this },
    end(t) { this.body = JSON.parse(t); return this },
  }
  await handler(
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: {
        messages: [{ role: 'user', content: 'chọn đợt 1 ưu tiên sáng' }],
        catalog: sampleCatalog,
        selectedClassIds: [],
      },
    },
    res
  )
  assert.equal(res.statusCode, 200)
  assert.equal(calls.length, 2)
  assert.ok(calls[0].response_format)
  assert.equal(calls[1].response_format, undefined)
  assert.deepEqual(res.body.selectedClassIds, ['cls-a1', 'cls-b2'])
})

test('computeVirtualScheduleStats calculates weekday density, periods, and active months', async () => {
  const { buildCourseColorMap, computeVirtualScheduleStats, courseKey } = await import('../src/virtualScheduleUtils.js')
  const colorMap = buildCourseColorMap(sampleCatalog.courses)
  const color0 = colorMap.get(courseKey(sampleCatalog.courses[0]))
  const color1 = colorMap.get(courseKey(sampleCatalog.courses[1]))
  assert.ok(color0 && color1)
  assert.notEqual(color0, color1)
  const events = virtualClassesToCalendarEvents([sampleCatalog.courses[0].classes[0], sampleCatalog.courses[1].classes[1]], colorMap)
  const stats = computeVirtualScheduleStats(events)
  assert.equal(stats.totalSessions, 2)
  assert.equal(stats.periods.morning, 1)
  assert.equal(stats.periods.afternoon, 1)
  assert.equal(stats.activeMonths.length, 1)
  assert.equal(stats.activeMonths[0].label, 'Th4/2027')
})

test('readSelectedVirtualSchedule resolves selected classes and converts them to calendar events in course order', async () => {
  const { readSelectedVirtualSchedule, writeVirtualCatalog, writeVirtualPlans } = await import('../src/virtualScheduleUtils.js')
  const map = new Map()
  const store = {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, v),
    removeItem: (k) => map.delete(k),
  }

  assert.deepEqual(readSelectedVirtualSchedule(store).selectedClasses, [])
  assert.deepEqual(readSelectedVirtualSchedule(store).events, [])

  writeVirtualCatalog(store, sampleCatalog)
  // Store in reverse order to verify course-order sorting
  writeVirtualPlans(store, { selectedClassIds: ['cls-b2', 'cls-a1'], presets: [], activePresetId: '' })

  const snapshot = readSelectedVirtualSchedule(store)
  assert.equal(snapshot.selectedClasses.length, 2)
  assert.deepEqual(snapshot.selectedClasses.map((c) => c.id), ['cls-a1', 'cls-b2'])
  assert.equal(snapshot.totalCredits, 6)
  assert.equal(snapshot.events.length, 2)
  assert.equal(snapshot.events[0].date, '2027-04-19')
  assert.equal(snapshot.events[1].date, '2027-04-20')
})
