import { parseTimeRange } from './timeUtils.js'

const COLORS = ['violet', 'amber', 'cyan', 'green', 'rose', 'blue']
const SHORT_WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']

export const VIRTUAL_CATALOG_STORAGE_KEY = 'campus-planner.virtual-catalog.v1'
export const VIRTUAL_PLANS_STORAGE_KEY = 'campus-planner.virtual-plans.v1'

function toMinutes(timeValue) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(timeValue || '').trim())
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

function sessionInterval(session) {
  const parsed = parseTimeRange(session?.time)
  const start = toMinutes(session?.startTime || parsed.startTime)
  if (start === null) return null
  const parsedEnd = toMinutes(session?.endTime || parsed.endTime)
  const end = parsedEnd !== null && parsedEnd > start ? parsedEnd : start + 45
  return { start, end }
}

export function sameCourse(classA, classB) {
  if (!classA || !classB) return false
  if (classA.courseId && classB.courseId && classA.courseId === classB.courseId) return true
  if (classA.courseCode && classB.courseCode && classA.courseCode === classB.courseCode) return true
  if (classA.courseName && classB.courseName && classA.courseName.toLowerCase() === classB.courseName.toLowerCase()) return true
  return false
}

export function findPairwiseClassConflicts(classA, classB) {
  if (!classA || !classB || classA.id === classB.id) return []
  const sessionsA = Array.isArray(classA.sessions) ? classA.sessions : []
  const sessionsB = Array.isArray(classB.sessions) ? classB.sessions : []
  if (!sessionsA.length || !sessionsB.length) return []

  const byDateB = new Map()
  for (const sB of sessionsB) {
    if (!sB?.date) continue
    if (!byDateB.has(sB.date)) byDateB.set(sB.date, [])
    byDateB.get(sB.date).push(sB)
  }

  const overlaps = []
  const seen = new Set()
  for (const sA of sessionsA) {
    const candidates = byDateB.get(sA?.date)
    if (!candidates) continue
    const intA = sessionInterval(sA)
    if (!intA) continue
    for (const sB of candidates) {
      const intB = sessionInterval(sB)
      if (!intB) continue
      if (intA.start < intB.end && intB.start < intA.end) {
        const key = `${sA.date}|${sA.time || ''}|${sB.time || ''}`
        if (!seen.has(key)) {
          seen.add(key)
          overlaps.push({
            date: sA.date,
            timeA: sA.time || '',
            timeB: sB.time || '',
          })
        }
      }
    }
  }
  return overlaps
}

export function findVirtualClassConflicts(selectedClasses) {
  const list = Array.isArray(selectedClasses) ? selectedClasses.filter(Boolean) : []
  const conflicts = []
  const conflictingClassIds = new Set()
  const conflictingSessionKeys = new Set()

  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      const a = list[i]
      const b = list[j]
      const overlaps = findPairwiseClassConflicts(a, b)
      if (!overlaps.length) continue
      conflictingClassIds.add(a.id)
      conflictingClassIds.add(b.id)
      for (const ov of overlaps) {
        conflictingSessionKeys.add(`${a.id}|${ov.date}|${ov.timeA}`)
        conflictingSessionKeys.add(`${b.id}|${ov.date}|${ov.timeB}`)
      }
      conflicts.push({
        classAId: a.id,
        classBId: b.id,
        classAName: a.className,
        classBName: b.className,
        courseCodeA: a.courseCode,
        courseCodeB: b.courseCode,
        dates: overlaps.map((item) => item.date),
        sample: overlaps[0],
        count: overlaps.length,
      })
    }
  }

  return {
    conflicts,
    conflictingClassIds,
    conflictingSessionKeys,
  }
}

export function wouldClassConflict(candidateClass, selectedClasses) {
  if (!candidateClass || !Array.isArray(selectedClasses)) return []
  const others = selectedClasses.filter((item) => item && item.id !== candidateClass.id && !sameCourse(item, candidateClass))
  const results = []
  for (const other of others) {
    const overlaps = findPairwiseClassConflicts(candidateClass, other)
    if (overlaps.length > 0) {
      results.push({
        withClassId: other.id,
        withClassName: other.className,
        courseCode: other.courseCode,
        count: overlaps.length,
        sample: overlaps[0],
      })
    }
  }
  return results
}

export function toggleSelectedClass(selectedClasses, targetClass) {
  const current = Array.isArray(selectedClasses) ? selectedClasses : []
  if (!targetClass) return current
  const alreadySelected = current.some((item) => item.id === targetClass.id)
  if (alreadySelected) {
    return current.filter((item) => item.id !== targetClass.id)
  }
  const withoutSameCourse = current.filter((item) => !sameCourse(item, targetClass))
  return [...withoutSameCourse, targetClass]
}

export function calculateTotalCredits(selectedClasses) {
  if (!Array.isArray(selectedClasses)) return 0
  return selectedClasses.reduce((sum, item) => sum + (Number(item?.credits) || 0), 0)
}

export function buildScheduleSummaryLabel(cls) {
  if (!cls) return ''
  const blocks = Array.isArray(cls.blocks) ? cls.blocks : []
  const sessions = Array.isArray(cls.sessions) ? cls.sessions : []

  const weekdays = new Set()
  const times = new Set()

  if (blocks.length > 0) {
    for (const block of blocks) {
      if (Number.isInteger(block.weekday)) weekdays.add(SHORT_WEEKDAYS[block.weekday])
      if (block.time) times.add(block.time)
    }
  } else {
    for (const session of sessions) {
      if (Number.isInteger(session.weekday)) weekdays.add(SHORT_WEEKDAYS[session.weekday])
      if (session.time) times.add(session.time)
    }
  }

  const dayOrder = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']
  const sortedDays = [...weekdays].sort((a, b) => dayOrder.indexOf(a) - dayOrder.indexOf(b))
  const timePart = [...times].join(', ') || cls.timeSummary || ''
  if (sortedDays.length && timePart) return `${sortedDays.join(', ')} · ${timePart}`
  return timePart || sortedDays.join(', ') || cls.rawSchedule || ''
}

export function virtualClassesToCalendarEvents(selectedClasses) {
  const list = Array.isArray(selectedClasses) ? selectedClasses.filter(Boolean) : []
  const { conflictingSessionKeys } = findVirtualClassConflicts(list)
  const events = []

  list.forEach((cls, courseIndex) => {
    const color = COLORS[courseIndex % COLORS.length]
    const sessions = Array.isArray(cls.sessions) ? cls.sessions : []
    sessions.forEach((session, sessionIdx) => {
      if (!session?.date) return
      const conflictKey = `${cls.id}|${session.date}|${session.time || ''}`
      const isConflict = conflictingSessionKeys.has(conflictKey)
      const suffix = session.studyType ? ` (${session.studyType})` : ''
      events.push({
        id: `virt-${cls.id}-${session.date}-${sessionIdx}`,
        date: session.date,
        title: cls.className || cls.courseName || 'Học phần',
        code: `${cls.courseCode || cls.courseName || ''}${suffix}`.trim(),
        time: session.time || '',
        room: session.room || cls.room || '',
        teacher: cls.teacher || '',
        color: isConflict ? 'rose' : color,
        classId: cls.id,
        isConflict,
      })
    })
  })

  return events.sort((a, b) => a.date.localeCompare(b.date) || (a.time || '').localeCompare(b.time || '') || a.title.localeCompare(b.title))
}

export function flattenCatalogClasses(catalog) {
  if (!catalog || !Array.isArray(catalog.courses)) return []
  const byId = new Map()
  for (const course of catalog.courses) {
    if (!course || !Array.isArray(course.classes)) continue
    for (const cls of course.classes) {
      if (!cls?.id) continue
      if (!byId.has(cls.id)) {
        byId.set(cls.id, {
          ...cls,
          courseId: cls.courseId || course.courseId,
          courseCode: cls.courseCode || course.courseCode,
          courseName: cls.courseName || course.courseName,
          credits: Number.isFinite(Number(cls.credits)) && Number(cls.credits) > 0 ? Number(cls.credits) : (Number(course.credits) || 0),
          academicYear: cls.academicYear || course.academicYear || '',
          field: cls.field || course.field || '',
        })
      }
    }
  }
  return [...byId.values()]
}

export function mergeVirtualCatalog(existing, incoming) {
  if (!incoming || !Array.isArray(incoming.courses)) return existing || null
  if (!existing || !Array.isArray(existing.courses) || (existing.semester && incoming.semester && existing.semester !== incoming.semester)) {
    return { ...incoming, updatedAt: new Date().toISOString() }
  }

  const courseMap = new Map()
  const addCourse = (course) => {
    if (!course) return
    const key = `${course.academicYear || ''}|${course.field || ''}|${course.courseId || course.courseCode || course.courseName}`
    if (!courseMap.has(key)) {
      courseMap.set(key, {
        ...course,
        classes: Array.isArray(course.classes) ? [...course.classes] : [],
      })
      return
    }
    const current = courseMap.get(key)
    if (!current.courseCode && course.courseCode) current.courseCode = course.courseCode
    if (!current.credits && course.credits) current.credits = course.credits
    const classMap = new Map(current.classes.map((cls) => [cls.id, cls]))
    for (const cls of course.classes || []) {
      if (cls?.id) classMap.set(cls.id, cls)
    }
    current.classes = [...classMap.values()]
  }

  existing.courses.forEach(addCourse)
  incoming.courses.forEach(addCourse)

  const academicYears = [...new Set([...(existing.academicYears || []), ...(incoming.academicYears || [])].filter(Boolean))]
  const fields = [...new Set([...(existing.fields || []), ...(incoming.fields || [])].filter(Boolean))]

  return {
    ...existing,
    ...incoming,
    academicYears,
    fields,
    courses: [...courseMap.values()],
    partial: [...courseMap.values()].some((course) => !course.classes?.length),
    updatedAt: new Date().toISOString(),
  }
}

export function readVirtualCatalog(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(VIRTUAL_CATALOG_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.courses)) return null
    return parsed
  } catch {
    return null
  }
}

export function writeVirtualCatalog(storage, catalog) {
  try {
    if (!catalog) storage?.removeItem(VIRTUAL_CATALOG_STORAGE_KEY)
    else storage?.setItem(VIRTUAL_CATALOG_STORAGE_KEY, JSON.stringify(catalog))
  } catch {
    // ignore storage quota errors
  }
  return catalog
}

export function readVirtualPlans(storage = globalThis.localStorage) {
  try {
    const raw = storage?.getItem(VIRTUAL_PLANS_STORAGE_KEY)
    if (!raw) return { selectedClassIds: [], presets: [], activePresetId: '' }
    const parsed = JSON.parse(raw)
    return {
      selectedClassIds: Array.isArray(parsed?.selectedClassIds) ? parsed.selectedClassIds.filter((x) => typeof x === 'string') : [],
      presets: Array.isArray(parsed?.presets) ? parsed.presets.filter((p) => p && typeof p.id === 'string' && typeof p.name === 'string' && Array.isArray(p.selectedClassIds)) : [],
      activePresetId: typeof parsed?.activePresetId === 'string' ? parsed.activePresetId : '',
    }
  } catch {
    return { selectedClassIds: [], presets: [], activePresetId: '' }
  }
}

export function writeVirtualPlans(storage, plansState) {
  const safe = {
    selectedClassIds: Array.isArray(plansState?.selectedClassIds) ? plansState.selectedClassIds : [],
    presets: Array.isArray(plansState?.presets) ? plansState.presets : [],
    activePresetId: typeof plansState?.activePresetId === 'string' ? plansState.activePresetId : '',
  }
  try {
    storage?.setItem(VIRTUAL_PLANS_STORAGE_KEY, JSON.stringify(safe))
  } catch {
    // ignore unavailable storage
  }
  return safe
}

export function parseImportedVirtualPlan(rawText) {
  const parsed = JSON.parse(rawText)
  if (!parsed || typeof parsed !== 'object') throw new TypeError('File JSON không hợp lệ.')
  if (Array.isArray(parsed.courses)) {
    return { type: 'catalog', catalog: parsed }
  }
  if (Array.isArray(parsed.selectedClasses) || Array.isArray(parsed.selectedClassIds)) {
    const selectedClasses = Array.isArray(parsed.selectedClasses) ? parsed.selectedClasses : []
    const selectedClassIds = Array.isArray(parsed.selectedClassIds)
      ? parsed.selectedClassIds
      : selectedClasses.map((item) => item?.id).filter(Boolean)
    return {
      type: 'plan',
      name: typeof parsed.name === 'string' ? parsed.name.trim() : 'Phương án đã nhập',
      selectedClassIds,
      selectedClasses,
    }
  }
  throw new TypeError('Không nhận diện được định dạng phương án hoặc danh mục lịch ảo.')
}
