import { useEffect, useMemo, useRef, useState } from 'react'
import { addDays, dateKey, isLunarHighlight, lunarLabel, pad, parseDateKey, sameDay, shiftMonth, startOfWeek } from './calendarUtils.js'
import { DAY_NAMES, MONTH_NAMES, WeekView } from './CalendarViews.jsx'
import { eventsToIcs } from './scheduleUtils.js'
import {
  buildCourseColorMap,
  buildScheduleSummaryLabel,
  calculateTotalCredits,
  classifyCoursesIntoTerms,
  computeVirtualScheduleStats,
  courseKey,
  extractShortClassCode,
  findVirtualClassConflicts,
  flattenCatalogClasses,
  mergeVirtualCatalog,
  parseImportedVirtualPlan,
  readVirtualCatalog,
  readVirtualPlans,
  sameCourse,
  toggleSelectedClass,
  virtualClassesToCalendarEvents,
  wouldClassConflict,
  writeVirtualCatalog,
  writeVirtualPlans,
} from './virtualScheduleUtils.js'

const VIRTUAL_AI_CHAT_KEY = 'campus-planner.virtual-ai-chat.v1'

const CONSOLE_EXTRACTOR_SCRIPT = `(async () => {
  const findDoc = () => {
    if (document.querySelector('#drpCourse')) return document;
    for (let i = 0; i < window.frames.length; i++) {
      try {
        const d = window.frames[i].document;
        if (d && d.querySelector('#drpCourse')) return d;
      } catch {}
    }
    return null;
  };
  const doc0 = findDoc();
  if (!doc0) { alert('Hãy mở trang Đăng ký học (StudyRegister.aspx) trên QLĐT rồi chạy lại lệnh này!'); return; }
  const cleanHtml = (html) => {
    const d = new DOMParser().parseFromString(html, 'text/html');
    if (!d.querySelector('#drpCourse')) return '';
    d.querySelectorAll('input[name^="__VIEWSTATE"], input[name="__EVENTVALIDATION"], script, style').forEach((el) => el.remove());
    return '<title>' + (d.title || 'StudyRegister') + '</title>' + (d.querySelector('#Form1')?.outerHTML || d.body?.innerHTML || '');
  };
  const initHtml = doc0.documentElement ? doc0.documentElement.outerHTML : new XMLSerializer().serializeToString(doc0);
  let baseDoc = doc0;
  let curDoc = doc0;
  const form0 = doc0.querySelector('#Form1') || doc0.querySelector('form');
  const postUrl = new URL(form0?.getAttribute('action') || './StudyRegister.aspx', doc0.URL).href;
  const courseOpts = [...doc0.querySelectorAll('#drpCourse option')].filter((o) => o.value && o.value !== '0' && o.value !== '-1');
  const initialSelected = doc0.querySelector('#drpCourse')?.value || '';
  const pages = [];
  const initCleaned = cleanHtml(initHtml);
  if (initCleaned) pages.push(initCleaned);
  for (let i = 0; i < courseOpts.length; i++) {
    const opt = courseOpts[i];
    if (opt.value === initialSelected && doc0.querySelectorAll('#gridRegistration tr').length > 1) {
      console.log('[' + (i + 1) + '/' + courseOpts.length + '] Đã có sẵn trên trang:', opt.textContent.trim());
      continue;
    }
    let srcDoc = (curDoc && curDoc.querySelector('#drpCourse') && curDoc.querySelector('input[name="__VIEWSTATE"]')) ? curDoc : baseDoc;
    const form = srcDoc.querySelector('#Form1') || srcDoc.querySelector('form') || srcDoc;
    const fd = new URLSearchParams();
    form.querySelectorAll('input, select, textarea').forEach((el) => {
      if (!el.name || el.disabled) return;
      if (el.tagName === 'SELECT') {
        if (!el.options || el.options.length === 0 || el.selectedIndex < 0) return;
        fd.set(el.name, el.value || '');
        return;
      }
      const t = (el.type || '').toLowerCase();
      if (t === 'submit' || t === 'button' || t === 'image' || t === 'reset' || t === 'file') return;
      if ((t === 'checkbox' || t === 'radio') && !el.checked) return;
      fd.set(el.name, el.value || '');
    });
    fd.set('__EVENTTARGET', '');
    fd.set('__EVENTARGUMENT', '');
    fd.set('__LASTFOCUS', '');
    fd.set('drpCourse', opt.value);
    if (srcDoc.querySelector('select[name="drpWeekDay"] option[value="0"]')) fd.set('drpWeekDay', '0');
    const btnEl = srcDoc.querySelector('#btnViewCourseClass, input[name="btnViewCourseClass"]');
    fd.set('btnViewCourseClass', btnEl?.getAttribute('value') || btnEl?.value || 'Hiển thị lớp');
    console.log('[' + (i + 1) + '/' + courseOpts.length + '] Đang lấy:', opt.textContent.trim());
    try {
      const res = await fetch(postUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: fd.toString(),
        credentials: 'include',
      });
      const nextHtml = await res.text();
      const nextDoc = new DOMParser().parseFromString(nextHtml, 'text/html');
      if (nextDoc.querySelector('#drpCourse')) {
        curDoc = nextDoc;
        const cleaned = cleanHtml(nextHtml);
        if (cleaned) pages.push(cleaned);
      } else {
        console.warn('Bỏ qua phản hồi không hợp lệ ở môn:', opt.textContent.trim(), res.url);
      }
    } catch (err) {
      console.warn('Lỗi khi tải môn:', opt.textContent.trim(), err);
    }
  }
  const out = pages.join('\\n<!-- KMA_PAGE_SPLIT -->\\n');
  window.__kmaRegisterHtml = out;
  let copied = false;
  try {
    if (typeof copy === 'function') { copy(out); copied = true; }
  } catch {}
  if (!copied) {
    try { await navigator.clipboard.writeText(out); copied = true; } catch {}
  }
  const ta = document.createElement('textarea');
  ta.value = out;
  ta.style.cssText = 'position:fixed;top:12px;right:12px;width:360px;height:130px;z-index:999999;border:3px solid #4f46e5;border-radius:8px;padding:8px;background:#fff;color:#111;font-size:12px;box-shadow:0 10px 25px rgba(0,0,0,.35);';
  document.body.appendChild(ta);
  ta.focus();
  ta.select();
  try { if (!copied && document.execCommand('copy')) copied = true; } catch {}
  alert(copied
    ? ('Đã lấy xong ' + pages.length + ' trang môn học và copy vào clipboard! Quay lại KMA Planner nhấn Ctrl+V.')
    : ('Đã lấy xong ' + pages.length + ' trang môn học! Nội dung đã được bôi đen ở ô góc phải màn hình, bạn nhấn Ctrl+C rồi dán vào KMA Planner.'));
})();`

function formatDisplayDateVi(isoDate) {
  const parsed = parseDateKey(isoDate)
  if (!parsed) return isoDate
  return `${pad(parsed.getDate())}/${pad(parsed.getMonth() + 1)}/${parsed.getFullYear()}`
}

function formatDatesPreview(dates = []) {
  if (!Array.isArray(dates) || dates.length === 0) return 'Chưa có lịch cụ thể'
  const head = dates.slice(0, 2).map(formatDisplayDateVi).join(', ')
  return dates.length > 2 ? `${head}… (${dates.length} buổi)` : `${head} (${dates.length} buổi)`
}

function readStoredVirtualAiMessages(storage = globalThis.sessionStorage) {
  try {
    const raw = storage?.getItem(VIRTUAL_AI_CHAT_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.slice(-12) : []
  } catch {
    return []
  }
}

function writeStoredVirtualAiMessages(messages, storage = globalThis.sessionStorage) {
  try {
    if (!messages?.length) storage?.removeItem(VIRTUAL_AI_CHAT_KEY)
    else storage?.setItem(VIRTUAL_AI_CHAT_KEY, JSON.stringify(messages.slice(-12)))
  } catch {
    // ignore sessionStorage failures
  }
}

export function VirtualSchedulePanel({ user, mode, showLunar, Icon }) {
  const storage = globalThis.localStorage
  const [catalog, setCatalog] = useState(() => readVirtualCatalog(storage))
  const [plansState, setPlansState] = useState(() => readVirtualPlans(storage))

  const [selectedCohort, setSelectedCohort] = useState('ALL')
  const [selectedField, setSelectedField] = useState('ALL')
  const [selectedCourseKey, setSelectedCourseKey] = useState('')
  const [courseSearch, setCourseSearch] = useState('')
  const [hideConflictingClasses, setHideConflictingClasses] = useState(false)
  const [expandedDatesClassId, setExpandedDatesClassId] = useState('')

  // Sync / Import UI state
  const [syncOpen, setSyncOpen] = useState(false)
  const [syncTab, setSyncTab] = useState('qldt')
  const [syncUsername, setSyncUsername] = useState(mode === 'qldt' ? user : '')
  const [syncPassword, setSyncPassword] = useState('')
  const [htmlInput, setHtmlInput] = useState('')
  const [mergeHtml, setMergeHtml] = useState(true)
  const [scriptCopied, setScriptCopied] = useState(false)
  const [listCopied, setListCopied] = useState(false)
  const [syncLoading, setSyncLoading] = useState(false)
  const [syncError, setSyncError] = useState('')
  const [statusNotice, setStatusNotice] = useState('')

  // Presets & Import JSON
  const [presetNameInput, setPresetNameInput] = useState('')
  const jsonInputRef = useRef(null)

  // AI Planner state
  const [aiOpen, setAiOpen] = useState(false)
  const [aiStatus, setAiStatus] = useState({ loading: true, available: false, model: '' })
  const [aiMessages, setAiMessages] = useState(() => readStoredVirtualAiMessages())
  const [aiInput, setAiInput] = useState('')
  const [aiSending, setAiSending] = useState(false)
  const [aiError, setAiError] = useState('')

  // Calendar preview state
  const [calView, setCalView] = useState('month')
  const [calCursor, setCalCursor] = useState(() => new Date())
  const [calSelected, setCalSelected] = useState(() => new Date())

  // Persist catalog & plansState
  useEffect(() => {
    writeVirtualCatalog(storage, catalog)
  }, [catalog, storage])

  useEffect(() => {
    writeVirtualPlans(storage, plansState)
  }, [plansState, storage])

  useEffect(() => {
    writeStoredVirtualAiMessages(aiMessages)
  }, [aiMessages])

  useEffect(() => {
    if (!aiOpen) return undefined
    let active = true
    fetch('/api/ai/config', { cache: 'no-store' })
      .then((res) => res.json().then((data) => ({ ok: res.ok, data })))
      .then(({ ok, data }) => {
        if (!active) return
        setAiStatus({ loading: false, available: Boolean(ok && data?.available), model: data?.model || '' })
      })
      .catch(() => {
        if (!active) return
        setAiStatus({ loading: false, available: false, model: '' })
      })
    return () => { active = false }
  }, [aiOpen])

  const allClasses = useMemo(() => flattenCatalogClasses(catalog), [catalog])
  const classById = useMemo(() => new Map(allClasses.map((cls) => [cls.id, cls])), [allClasses])

  const courseOrderMap = useMemo(() => {
    const map = new Map()
    const courses = Array.isArray(catalog?.courses) ? catalog.courses : []
    courses.forEach((course, idx) => {
      const key = courseKey(course)
      if (!map.has(key)) map.set(key, idx)
    })
    return map
  }, [catalog])

  const selectedClasses = useMemo(() => {
    return plansState.selectedClassIds
      .map((id) => classById.get(id))
      .filter(Boolean)
      .sort((a, b) => {
        const orderA = courseOrderMap.has(courseKey(a)) ? courseOrderMap.get(courseKey(a)) : Number.MAX_SAFE_INTEGER
        const orderB = courseOrderMap.has(courseKey(b)) ? courseOrderMap.get(courseKey(b)) : Number.MAX_SAFE_INTEGER
        if (orderA !== orderB) return orderA - orderB
        return (a.className || '').localeCompare(b.className || '', 'vi')
      })
  }, [plansState.selectedClassIds, classById, courseOrderMap])

  const totalCredits = useMemo(() => calculateTotalCredits(selectedClasses), [selectedClasses])
  const conflictSummary = useMemo(() => findVirtualClassConflicts(selectedClasses), [selectedClasses])
  const courseColorMap = useMemo(() => buildCourseColorMap(catalog?.courses || []), [catalog])
  const virtualEvents = useMemo(
    () => virtualClassesToCalendarEvents(selectedClasses, courseColorMap),
    [selectedClasses, courseColorMap]
  )
  const scheduleStats = useMemo(() => computeVirtualScheduleStats(virtualEvents), [virtualEvents])
  const virtualEventsByDate = useMemo(() => {
    const map = new Map()
    for (const ev of virtualEvents) {
      if (!map.has(ev.date)) map.set(ev.date, [])
      map.get(ev.date).push(ev)
    }
    return map
  }, [virtualEvents])
  const virtualMonthCells = useMemo(() => {
    const firstOfMonth = new Date(calCursor.getFullYear(), calCursor.getMonth(), 1)
    const gridStart = startOfWeek(firstOfMonth)
    return Array.from({ length: 42 }, (_, idx) => addDays(gridStart, idx))
  }, [calCursor])

  // Auto-jump calendar preview to first upcoming session when catalog or selection changes and current cursor month has no virtual events
  useEffect(() => {
    if (!virtualEvents.length) return
    const firstDate = parseDateKey(virtualEvents[0].date)
    if (!firstDate) return
    const hasEventInCurrentMonth = virtualEvents.some((ev) => {
      const parsed = parseDateKey(ev.date)
      return parsed && parsed.getFullYear() === calCursor.getFullYear() && parsed.getMonth() === calCursor.getMonth()
    })
    if (!hasEventInCurrentMonth) {
      setCalCursor(firstDate)
      setCalSelected(firstDate)
    }
  }, [virtualEvents]) // eslint-disable-line react-hooks/exhaustive-deps

  const cohortOptions = useMemo(() => {
    const set = new Set()
    for (const year of catalog?.academicYears || []) {
      if (year) set.add(year)
    }
    for (const cls of allClasses) {
      if (cls.cohort) set.add(cls.cohort)
    }
    return [...set]
  }, [catalog, allClasses])

  const fieldOptions = useMemo(() => {
    const set = new Set(catalog?.fields || [])
    for (const course of catalog?.courses || []) {
      if (course.field) set.add(course.field)
    }
    return [...set].filter(Boolean)
  }, [catalog])

  const filteredCourses = useMemo(() => {
    const courses = Array.isArray(catalog?.courses) ? catalog.courses : []
    const needle = courseSearch.trim().toLowerCase()
    return courses.filter((course) => {
      if (selectedField !== 'ALL' && course.field && course.field !== selectedField) return false
      if (selectedCohort !== 'ALL') {
        const matchesCourseYear = course.academicYear === selectedCohort
        const matchesClassCohort = (course.classes || []).some((cls) => cls.cohort === selectedCohort)
        if (!matchesCourseYear && !matchesClassCohort) return false
      }
      if (needle) {
        const hay = `${course.courseName || ''} ${course.courseCode || ''}`.toLowerCase()
        if (!hay.includes(needle)) return false
      }
      return true
    })
  }, [catalog, selectedCohort, selectedField, courseSearch])

  const termClassification = useMemo(() => classifyCoursesIntoTerms(filteredCourses), [filteredCourses])

  const termCredits = useMemo(() => {
    let term1 = 0
    let term2 = 0
    for (const cls of selectedClasses) {
      const matchedCourse = filteredCourses.find((course) => sameCourse(cls, course))
      const tNum = matchedCourse ? termClassification.termMap.get(courseKey(matchedCourse)) : 0
      const credits = Number(cls?.credits) || 0
      if (tNum === 1) term1 += credits
      else if (tNum === 2) term2 += credits
    }
    return { term1, term2 }
  }, [selectedClasses, filteredCourses, termClassification])

  useEffect(() => {
    if (!filteredCourses.length) {
      setSelectedCourseKey('')
      return
    }
    const exists = filteredCourses.some((course) => courseKey(course) === selectedCourseKey)
    if (!exists) {
      const firstWithClasses = filteredCourses.find((course) => course.classes?.length > 0) || filteredCourses[0]
      setSelectedCourseKey(courseKey(firstWithClasses))
    }
  }, [filteredCourses, selectedCourseKey])

  const activeCourse = useMemo(
    () => filteredCourses.find((course) => courseKey(course) === selectedCourseKey) || null,
    [filteredCourses, selectedCourseKey]
  )

  const activeCourseClasses = useMemo(() => {
    if (!activeCourse) return []
    const base = Array.isArray(activeCourse.classes) ? activeCourse.classes : []
    const cohortFiltered = selectedCohort === 'ALL'
      ? base
      : base.filter((cls) => !cls.cohort || cls.cohort === selectedCohort || cls.academicYear === selectedCohort)
    return cohortFiltered
      .map((cls, idx) => {
        const isSelected = plansState.selectedClassIds.includes(cls.id)
        const conflicts = wouldClassConflict(cls, selectedClasses)
        const conflictSessions = conflicts.reduce((sum, item) => sum + (item.count || 0), 0)
        return {
          ...cls,
          isSelected,
          conflicts,
          _conflictSessions: conflictSessions,
          _origIdx: idx,
        }
      })
      .filter((cls) => !hideConflictingClasses || cls.isSelected || cls.conflicts.length === 0)
      .sort((a, b) => {
        const aHasConflict = a.conflicts.length > 0 ? 1 : 0
        const bHasConflict = b.conflicts.length > 0 ? 1 : 0
        if (aHasConflict !== bHasConflict) return aHasConflict - bHasConflict
        if (a._conflictSessions !== b._conflictSessions) return a._conflictSessions - b._conflictSessions
        return a._origIdx - b._origIdx
      })
  }, [activeCourse, selectedCohort, plansState.selectedClassIds, selectedClasses, hideConflictingClasses])

  const updateSelectedIds = (nextIds, presetId = plansState.activePresetId) => {
    setPlansState((current) => ({
      ...current,
      selectedClassIds: nextIds,
      activePresetId: presetId,
    }))
  }

  const handleToggleClass = (cls) => {
    const nextClasses = toggleSelectedClass(selectedClasses, cls)
    updateSelectedIds(nextClasses.map((item) => item.id))
  }

  const handleRemoveSelectedClass = (classId) => {
    updateSelectedIds(plansState.selectedClassIds.filter((id) => id !== classId))
  }

  const handleCopyExtractorScript = async () => {
    try {
      await navigator.clipboard.writeText(CONSOLE_EXTRACTOR_SCRIPT)
      setScriptCopied(true)
      setTimeout(() => setScriptCopied(false), 2600)
    } catch {
      setSyncError('Trình duyệt chặn copy tự động. Bạn vui lòng bấm nút mở/copy thủ công hoặc cấp quyền Clipboard.')
    }
  }

  const handleSyncSubmit = async (event) => {
    event.preventDefault()
    setSyncError('')
    setStatusNotice('')

    if (syncTab === 'qldt' && (!syncUsername.trim() || !syncPassword)) {
      setSyncError('Vui lòng nhập đủ mã sinh viên và mật khẩu QLĐT.')
      return
    }
    if (syncTab === 'html' && !htmlInput.trim()) {
      setSyncError('Vui lòng dán mã nguồn HTML của trang StudyRegister.aspx.')
      return
    }

    setSyncLoading(true)
    try {
      const payload = syncTab === 'qldt'
        ? { mode: 'qldt', username: syncUsername.trim(), password: syncPassword }
        : { mode: 'html', content: htmlInput }

      const response = await fetch('/api/qldt/study-register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify(payload),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new Error(data?.message || 'Không thể tải danh sách lớp học phần.')

      if (syncTab === 'html' && mergeHtml && catalog) {
        const merged = mergeVirtualCatalog(catalog, data)
        setCatalog(merged)
        setStatusNotice(`Đã gộp dữ liệu từ HTML (${merged.courses.length} môn học).`)
      } else {
        setCatalog({ ...data, updatedAt: new Date().toISOString() })
        const totalClassesCount = (data.courses || []).reduce((sum, item) => sum + (item.classes?.length || 0), 0)
        setStatusNotice(
          data.partial
            ? `Đã tải ${data.courses.length} môn (${totalClassesCount} lớp). Một số môn chưa kịp tải hết hoặc chưa mở lớp.${data.warning ? ` (${data.warning})` : ''}`
            : `Đã trích xuất đủ ${data.courses.length} môn với ${totalClassesCount} lớp học phần.`
        )
      }

      setSyncOpen(false)
      setHtmlInput('')
    } catch (err) {
      setSyncError(err.message || 'Không thể đồng bộ dữ liệu.')
    } finally {
      setSyncPassword('')
      setSyncLoading(false)
    }
  }

  const handleSavePreset = () => {
    if (!selectedClasses.length) {
      setStatusNotice('Hãy chọn ít nhất 1 lớp học phần trước khi lưu phương án.')
      return
    }
    const label = presetNameInput.trim() || `Phương án ${plansState.presets.length + 1} (${totalCredits} TC)`
    const existing = plansState.presets.find((item) => item.id === plansState.activePresetId && item.name === label)
    const nextId = existing?.id || `preset-${Date.now()}`
    const nextPreset = {
      id: nextId,
      name: label,
      updatedAt: new Date().toISOString(),
      selectedClassIds: [...plansState.selectedClassIds],
    }
    const nextPresets = existing
      ? plansState.presets.map((item) => (item.id === existing.id ? nextPreset : item))
      : [...plansState.presets, nextPreset]

    setPlansState((current) => ({
      ...current,
      presets: nextPresets,
      activePresetId: nextId,
    }))
    setPresetNameInput('')
    setStatusNotice(`Đã lưu "${label}".`)
  }

  const handleSelectPreset = (presetId) => {
    if (!presetId) {
      updateSelectedIds([], '')
      return
    }
    const preset = plansState.presets.find((item) => item.id === presetId)
    if (!preset) return
    updateSelectedIds([...preset.selectedClassIds], preset.id)
    setStatusNotice(`Đang xem phương án "${preset.name}".`)
  }

  const handleClearOrDelete = () => {
    if (plansState.activePresetId) {
      const target = plansState.presets.find((item) => item.id === plansState.activePresetId)
      if (!window.confirm(`Xóa phương án "${target?.name || 'đang chọn'}" và bỏ chọn các lớp?`)) return
      setPlansState((current) => ({
        selectedClassIds: [],
        presets: current.presets.filter((item) => item.id !== current.activePresetId),
        activePresetId: '',
      }))
      setStatusNotice('Đã xóa phương án đang chọn.')
      return
    }
    if (!selectedClasses.length) return
    if (window.confirm('Bỏ chọn tất cả các lớp học phần đang xếp?')) {
      updateSelectedIds([], '')
      setStatusNotice('Đã xóa danh sách lớp đã chọn.')
    }
  }

  const handleCopySelectedText = async () => {
    if (!selectedClasses.length) return
    const text = selectedClasses
      .map((cls) => (cls.className || cls.courseName || '').trim())
      .filter(Boolean)
      .join('\n')
    let copied = false
    try {
      await navigator.clipboard.writeText(text)
      copied = true
    } catch {
      try {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.setAttribute('readonly', '')
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        copied = document.execCommand('copy')
        document.body.removeChild(ta)
      } catch {
        copied = false
      }
    }
    if (copied) {
      setListCopied(true)
      setStatusNotice(`Đã copy danh sách ${selectedClasses.length} lớp theo đúng thứ tự QLĐT.`)
      setTimeout(() => setListCopied(false), 2400)
    } else {
      setSyncError('Trình duyệt không cho phép copy tự động. Bạn vui lòng cấp quyền Clipboard.')
    }
  }

  const handleExportIcs = () => {
    if (!virtualEvents.length) return
    const icsContent = eventsToIcs(virtualEvents)
    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `kma-lich-ao-${catalog?.semester || dateKey(new Date())}.ics`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const handleImportFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const text = await file.text()
      const imported = parseImportedVirtualPlan(text)
      if (imported.type === 'catalog') {
        setCatalog(imported.catalog)
        setStatusNotice(`Đã nhập danh mục môn học (${imported.catalog.courses?.length || 0} môn).`)
        return
      }
      if (imported.selectedClasses.length > 0 && !catalog) {
        // Build a synthetic catalog from imported classes so they display cleanly
        const byCourse = new Map()
        for (const cls of imported.selectedClasses) {
          const key = cls.courseCode || cls.courseName || cls.id
          if (!byCourse.has(key)) {
            byCourse.set(key, {
              courseId: cls.courseId || key,
              courseCode: cls.courseCode || '',
              courseName: cls.courseName || cls.className,
              credits: Number(cls.credits) || 0,
              academicYear: cls.academicYear || '',
              field: cls.field || '',
              classes: [],
            })
          }
          byCourse.get(key).classes.push(cls)
        }
        setCatalog({ mode: 'import', title: imported.name, courses: [...byCourse.values()] })
      }
      updateSelectedIds(imported.selectedClassIds, '')
      setStatusNotice(`Đã nhập phương án "${imported.name}" (${imported.selectedClassIds.length} lớp).`)
    } catch (err) {
      setSyncError(err.message || 'Không thể đọc file JSON đã chọn.')
    }
  }

  const sendAiRequest = async (event) => {
    event?.preventDefault()
    const prompt = aiInput.trim()
    if (!prompt || aiSending) return
    if (!catalog || !allClasses.length) {
      setAiError('Hãy tải danh sách môn/lớp từ QLĐT (hoặc nhập HTML) trước khi nhờ AI xếp lịch.')
      return
    }

    const userMsg = { id: `vai-u-${Date.now()}`, role: 'user', content: prompt }
    const nextHistory = [...aiMessages, userMsg].slice(-12)
    setAiMessages(nextHistory)
    setAiInput('')
    setAiError('')
    setAiSending(true)

    try {
      const response = await fetch('/api/ai/virtual-schedule', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        body: JSON.stringify({
          messages: nextHistory.map((m) => ({ role: m.role, content: m.content })),
          catalog,
          selectedClassIds: plansState.selectedClassIds,
        }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new Error(data?.message || 'Không thể nhận gợi ý từ AI.')

      setAiMessages((current) => [
        ...current,
        {
          id: `vai-a-${Date.now()}`,
          role: 'assistant',
          content: data.reply,
          planTitle: data.planTitle,
          selectedClassIds: data.selectedClassIds || [],
          totalCredits: data.totalCredits || 0,
          conflicts: data.conflicts || [],
        },
      ].slice(-12))
    } catch (err) {
      setAiError(err.message || 'Lỗi kết nối Groq AI.')
    } finally {
      setAiSending(false)
    }
  }

  const applyAiSelection = (ids, title) => {
    if (!Array.isArray(ids) || !ids.length) return
    updateSelectedIds(ids, '')
    setStatusNotice(`Đã áp dụng gợi ý AI: "${title || 'Phương án AI'}" (${ids.length} lớp).`)
  }

  const moveCalendar = (direction) => {
    const next = calView === 'month' ? shiftMonth(calSelected, direction) : addDays(calSelected, direction * 7)
    setCalSelected(next)
    setCalCursor(next)
  }

  const jumpToFirstSession = () => {
    if (!virtualEvents.length) return
    const first = parseDateKey(virtualEvents[0].date)
    if (first) {
      setCalCursor(first)
      setCalSelected(first)
    }
  }

  const weekEnd = addDays(startOfWeek(calCursor), 6)
  const calPeriodLabel = calView === 'month'
    ? `${MONTH_NAMES[calCursor.getMonth()]} / ${calCursor.getFullYear()}`
    : `${pad(startOfWeek(calCursor).getDate())}/${pad(startOfWeek(calCursor).getMonth() + 1)} – ${pad(weekEnd.getDate())}/${pad(weekEnd.getMonth() + 1)}`
  const selectedDayEvents = virtualEvents.filter((ev) => ev.date === dateKey(calSelected))
  const dayFormatter = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const maxCredit = Number(catalog?.maxCredit) || 25

  return (
    <section className="virtual-panel" aria-label="Xếp lịch học ảo">
      {/* Header & Sync Bar */}
      <div className="virtual-card virtual-header-card">
        <div className="virtual-header-main">
          <div>
            <p className="eyebrow">DỰ KIẾN HỌC KỲ SẮP TỚI</p>
            <h2>{catalog?.title || 'Chưa tải danh sách lớp học phần'}</h2>
            <p className="virtual-sub">
              {catalog
                ? [
                    catalog.student,
                    catalog.registrationWindow ? `Hạn ĐK: ${catalog.registrationWindow}` : '',
                    `${catalog.courses?.length || 0} môn · ${allClasses.length} lớp`,
                  ].filter(Boolean).join(' • ')
                : 'Đăng nhập bằng tài khoản QLĐT để trích xuất đầy đủ các môn và lớp học phần từ StudyRegister.aspx, hoặc dán HTML trang đăng ký học.'}
            </p>
          </div>
          <div className="virtual-header-actions">
            <button type="button" className="virt-btn virt-btn-primary" onClick={() => { setSyncOpen((v) => !v); setSyncError('') }}>
              <Icon name="plus" size={15} />
              <span>{catalog ? 'Đồng bộ lại QLĐT' : 'Tải lớp từ QLĐT'}</span>
            </button>
            <button type="button" className="virt-btn virt-btn-ai" onClick={() => setAiOpen((v) => !v)}>
              <Icon name="sparkles" size={15} />
              <span>{aiOpen ? 'Ẩn trợ lý AI' : 'Nhờ AI xếp lịch'}</span>
            </button>
          </div>
        </div>

        {syncOpen && (
          <form className="virtual-sync-drawer" onSubmit={handleSyncSubmit}>
            <div className="mode-toggle virtual-sync-tabs">
              <button type="button" className={syncTab === 'qldt' ? 'active' : ''} onClick={() => { setSyncTab('qldt'); setSyncError('') }}>
                Tài khoản QLĐT
              </button>
              <button type="button" className={syncTab === 'html' ? 'active' : ''} onClick={() => { setSyncTab('html'); setSyncError('') }}>
                Dán HTML StudyRegister.aspx
              </button>
            </div>

            {syncTab === 'qldt' ? (
              <div className="virtual-sync-grid">
                <label>
                  Mã sinh viên
                  <input
                    value={syncUsername}
                    onChange={(e) => setSyncUsername(e.target.value)}
                    placeholder="VD: AT210153"
                    disabled={syncLoading}
                  />
                </label>
                <label>
                  Mật khẩu QLĐT
                  <input
                    type="password"
                    value={syncPassword}
                    onChange={(e) => setSyncPassword(e.target.value)}
                    placeholder="Chỉ dùng 1 lần để lấy lớp, không lưu lại"
                    disabled={syncLoading}
                  />
                </label>
              </div>
            ) : (
              <div className="virtual-html-box">
                <div className="virtual-script-helper">
                  <div className="virtual-script-head">
                    <strong>Cách nhanh lấy đủ tất cả môn từ trình duyệt (~2 giây)</strong>
                    <button
                      type="button"
                      className="virt-btn virt-btn-ghost virtual-script-copy-btn"
                      onClick={handleCopyExtractorScript}
                      disabled={syncLoading}
                    >
                      {scriptCopied ? '✓ Đã copy script F12' : 'Copy script lấy đủ toàn bộ môn (F12 Console)'}
                    </button>
                  </div>
                  <ol className="virtual-script-steps">
                    <li>Đăng nhập QLĐT trên trình duyệt rồi mở trang <strong>Đăng ký học</strong> (<code>StudyRegister.aspx</code>).</li>
                    <li>Nhấn <strong>F12</strong> → chọn tab <strong>Console</strong> → dán script vừa copy (gõ <code>allow pasting</code> nếu trình duyệt hỏi) → <strong>Enter</strong>.</li>
                    <li>Đợi vài giây đến khi hiện thông báo <strong>Đã lấy xong…</strong>, quay lại đây nhấn <strong>Ctrl+V</strong> vào ô bên dưới rồi bấm <strong>Phân tích HTML</strong>.</li>
                  </ol>
                  <details className="virtual-script-preview">
                    <summary>Hoặc xem / copy thủ công đoạn script</summary>
                    <textarea readOnly rows="3" value={CONSOLE_EXTRACTOR_SCRIPT} onFocus={(e) => e.target.select()} />
                  </details>
                </div>
                <label>
                  Mã nguồn HTML trang <code>StudyRegister.aspx</code>
                  <textarea
                    rows="5"
                    value={htmlInput}
                    onChange={(e) => setHtmlInput(e.target.value)}
                    placeholder="Dán toàn bộ HTML hoặc kết quả từ script F12 tại đây…"
                    disabled={syncLoading}
                  />
                </label>
                {catalog && (
                  <label className="virtual-inline-check">
                    <input type="checkbox" checked={mergeHtml} onChange={(e) => setMergeHtml(e.target.checked)} />
                    <span>Gộp thêm lớp vào danh mục hiện có (bật nếu bạn dán từng môn riêng lẻ)</span>
                  </label>
                )}
              </div>
            )}

            {syncError && (
              <div className="virtual-sync-error" role="alert">
                <p className="form-error">{syncError}</p>
                {syncTab === 'qldt' && (
                  <button
                    type="button"
                    className="virt-link-btn"
                    onClick={() => { setSyncTab('html'); setSyncError('') }}
                  >
                    Chuyển sang Dán HTML StudyRegister.aspx để nhập trực tiếp →
                  </button>
                )}
              </div>
            )}

            <div className="virtual-sync-footer">
              <button type="button" className="virt-btn virt-btn-ghost" onClick={() => setSyncOpen(false)} disabled={syncLoading}>
                Đóng
              </button>
              <button type="submit" className="virt-btn virt-btn-primary" disabled={syncLoading}>
                {syncLoading ? 'Đang trích xuất các môn & lớp…' : (syncTab === 'qldt' ? 'Bắt đầu tải từ QLĐT' : 'Phân tích HTML')}
              </button>
            </div>
          </form>
        )}

        {statusNotice && (
          <div className="virtual-notice" role="status">
            <span>{statusNotice}</span>
            <button type="button" aria-label="Đóng thông báo" onClick={() => setStatusNotice('')}>
              <Icon name="close" size={14} />
            </button>
          </div>
        )}
      </div>

      {/* Optional AI Assistant Drawer */}
      {aiOpen && (
        <div className="virtual-card virtual-ai-card">
          <div className="virtual-ai-top">
            <div className="ai-status-pill">
              <span className={`ai-status-dot ${aiStatus.available ? 'online' : 'offline'}`} />
              <span>
                {aiStatus.loading
                  ? 'Đang kiểm tra Groq AI…'
                  : aiStatus.available
                    ? `Groq AI sẵn sàng (${aiStatus.model})`
                    : 'Chưa cấu hình GROQ_API_KEY trên máy chủ'}
              </span>
            </div>
            {aiMessages.length > 0 && (
              <button type="button" className="ai-reset-button" onClick={() => setAiMessages([])}>
                Xóa hội thoại AI
              </button>
            )}
          </div>

          <div className="virtual-ai-messages">
            {aiMessages.length === 0 ? (
              <p className="virtual-ai-empty">
                Mô tả mong muốn của bạn (VD: <em>&ldquo;Xếp giúp mình đủ các môn kỳ này, ưu tiên buổi sáng, nghỉ thứ 7, không trùng giờ&rdquo;</em> hoặc <em>&ldquo;Chọn khoảng 15 tín chỉ, tránh ca tối&rdquo;</em>). AI sẽ chọn đúng các lớp có trong danh sách đã tải.
              </p>
            ) : (
              aiMessages.map((msg) => (
                <div key={msg.id} className={`virtual-ai-msg ${msg.role}`}>
                  <div className="virtual-ai-bubble">
                    <p>{msg.content}</p>
                    {msg.role === 'assistant' && msg.selectedClassIds?.length > 0 && (
                      <div className="virtual-ai-proposal">
                        <div className="virtual-ai-proposal-head">
                          <strong>{msg.planTitle || 'Phương án AI đề xuất'}</strong>
                          <span>{msg.selectedClassIds.length} lớp · {msg.totalCredits} TC</span>
                        </div>
                        <ul>
                          {msg.selectedClassIds.map((id) => {
                            const cls = classById.get(id)
                            if (!cls) return null
                            return (
                              <li key={id}>
                                <strong>{cls.className}</strong> ({cls.credits} TC) — {buildScheduleSummaryLabel(cls)}
                              </li>
                            )
                          })}
                        </ul>
                        {msg.conflicts?.length > 0 && (
                          <p className="virtual-conflict-text">Lưu ý: Còn {msg.conflicts.length} cặp lớp trùng giờ.</p>
                        )}
                        <button
                          type="button"
                          className="virt-btn virt-btn-primary"
                          onClick={() => applyAiSelection(msg.selectedClassIds, msg.planTitle)}
                        >
                          <Icon name="check" size={14} />
                          <span>Áp dụng vào lịch ảo</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {aiError && <p className="form-error" role="alert">{aiError}</p>}

          <form className="virtual-ai-form" onSubmit={sendAiRequest}>
            <input
              value={aiInput}
              onChange={(e) => setAiInput(e.target.value)}
              placeholder="Nhập yêu cầu xếp lịch cho AI (VD: ưu tiên sáng, nghỉ thứ 7, tối đa 18 TC)…"
              disabled={aiSending || !aiStatus.available}
            />
            <button type="submit" className="virt-btn virt-btn-primary" disabled={aiSending || !aiInput.trim() || !aiStatus.available}>
              <Icon name="send" size={14} />
              <span>{aiSending ? 'Đang xếp…' : 'Gợi ý lớp'}</span>
            </button>
          </form>
        </div>
      )}

      {/* Course & Class Picker */}
      <div className="virtual-card">
        <div className="virtual-filters-bar">
          {cohortOptions.length > 1 && (
            <select aria-label="Chọn khóa/khối" value={selectedCohort} onChange={(e) => setSelectedCohort(e.target.value)}>
              <option value="ALL">Tất cả khóa</option>
              {cohortOptions.map((cohort) => (
                <option key={cohort} value={cohort}>{cohort}</option>
              ))}
            </select>
          )}

          {fieldOptions.length > 1 && (
            <select aria-label="Chọn ngành" value={selectedField} onChange={(e) => setSelectedField(e.target.value)}>
              <option value="ALL">Tất cả ngành</option>
              {fieldOptions.map((field) => (
                <option key={field} value={field}>{field}</option>
              ))}
            </select>
          )}

          <input
            aria-label="Tìm nhanh môn học"
            value={courseSearch}
            onChange={(e) => setCourseSearch(e.target.value)}
            placeholder="Tìm nhanh tên môn hoặc mã học phần…"
          />
        </div>

        {/* 2-Term Visual Course Board (Dimmed until a class is chosen) */}
        {filteredCourses.length > 0 && (
          <div className="virtual-terms-board" aria-label="Danh sách môn học theo 2 đợt">
            {[termClassification.term1, termClassification.term2, termClassification.unknown]
              .filter((group) => group.courses.length > 0)
              .map((group) => {
                const chosenCount = group.courses.filter((course) => selectedClasses.some((item) => sameCourse(item, course))).length
                const chosenCredits = group.courses.reduce((sum, course) => {
                  const picked = selectedClasses.find((item) => sameCourse(item, course))
                  return sum + (picked ? (Number(picked.credits) || Number(course.credits) || 0) : 0)
                }, 0)
                return (
                  <div key={group.termNumber} className="virtual-term-group">
                    <div className="virtual-term-head">
                      <div className="virtual-term-title">
                        <span className={`virtual-term-badge term-${group.termNumber}`}>{group.label}</span>
                        {group.startDate && (
                          <span className="virtual-term-dates">
                            {formatDisplayDateVi(group.startDate)}
                            {group.endDate && group.endDate !== group.startDate ? ` – ${formatDisplayDateVi(group.endDate)}` : ''}
                          </span>
                        )}
                      </div>
                      <span className="virtual-term-stats">
                        {chosenCount}/{group.courses.length} môn · {chosenCredits} TC
                      </span>
                    </div>

                    <div className="virtual-course-grid">
                      {group.courses.map((course) => {
                        const key = courseKey(course)
                        const chosenClass = selectedClasses.find((item) => sameCourse(item, course))
                        const isChosen = Boolean(chosenClass)
                        const isViewing = key === selectedCourseKey
                        const colorToken = courseColorMap.get(key) || 'blue'
                        const classCodeBadge = chosenClass ? extractShortClassCode(chosenClass.className) : ''
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`virtual-course-chip ${isChosen ? 'is-chosen' : 'is-dimmed'} ${isViewing ? 'is-viewing' : ''}`}
                            onClick={() => setSelectedCourseKey(key)}
                            aria-pressed={isViewing}
                          >
                            <div className="virtual-course-chip-top">
                              <span className="virtual-course-chip-title-wrap">
                                <i className={`virt-color-dot ${colorToken}`} aria-hidden="true" />
                                <strong className="virtual-course-chip-name" title={course.courseName}>{course.courseName}</strong>
                              </span>
                              <span className="virtual-course-chip-tc">{course.credits || 0} TC</span>
                            </div>
                            <div className="virtual-course-chip-meta">
                              <span>{course.courseCode || `${course.classes?.length || 0} lớp`}</span>
                              <span className={`virtual-course-chip-status ${isChosen ? 'chosen' : ''}`}>
                                {isChosen ? `✓ ${classCodeBadge}` : 'Chưa chọn'}
                              </span>
                            </div>
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )
              })}
          </div>
        )}

        <div className="virtual-section-head">
          <div>
            <h3>
              {activeCourse ? `${activeCourse.courseName} (${activeCourse.credits || 0} TC)` : 'Chọn lớp học phần'}
            </h3>
            {activeCourse?.courseCode && <span className="virtual-code-pill">{activeCourse.courseCode}</span>}
          </div>
          <label className="virtual-inline-check">
            <input
              type="checkbox"
              checked={hideConflictingClasses}
              onChange={(e) => setHideConflictingClasses(e.target.checked)}
            />
            <span>Ẩn lớp trùng giờ</span>
          </label>
        </div>

        <div className="virtual-table-wrap">
          {!activeCourseClasses.length ? (
            <div className="virtual-empty-table">
              {!catalog
                ? 'Chưa có dữ liệu. Hãy bấm "Tải lớp từ QLĐT" ở trên.'
                : activeCourse && !(activeCourse.classes || []).length
                  ? 'Môn này chưa có danh sách lớp.'
                  : 'Không có lớp học phần phù hợp bộ lọc hiện tại.'}
            </div>
          ) : (
            <table className="virtual-table">
              <thead>
                <tr>
                  <th>Lớp học phần</th>
                  <th className="virt-col-desktop">Giảng viên</th>
                  <th className="virt-col-desktop">Địa điểm</th>
                  <th className="virt-col-desktop">Thời gian</th>
                  <th className="virt-col-desktop">Các ngày học</th>
                  <th className="virt-col-desktop">Sĩ số</th>
                </tr>
              </thead>
              <tbody>
                {activeCourseClasses.map((cls) => {
                  const expanded = expandedDatesClassId === cls.id
                  const isFull = cls.maxStudents !== null && cls.registeredStudents !== null && cls.registeredStudents >= cls.maxStudents
                  return (
                    <tr
                      key={cls.id}
                      className={`${cls.isSelected ? 'is-selected' : ''} ${cls.conflicts.length ? 'has-conflict' : ''}`}
                      onClick={() => handleToggleClass(cls)}
                    >
                      <td className="virt-col-class">
                        <div className="virt-class-row-title">
                          <span className={`virt-radio ${cls.isSelected ? 'checked' : ''}`} aria-hidden="true" />
                          <div className="virt-class-name-wrap">
                            <strong>{cls.className}</strong>
                            {cls.conflicts.length > 0 && (
                              <span className="virt-badge-conflict">
                                Trùng {cls.conflicts[0].count} buổi ({extractShortClassCode(cls.conflicts[0].withClassName)})
                              </span>
                            )}
                            {isFull && <span className="virt-badge-full">Đã đầy</span>}
                          </div>
                        </div>
                      </td>
                      <td className="virt-col-desktop">{cls.teacher || '—'}</td>
                      <td className="virt-col-desktop">{cls.room || '—'}</td>
                      <td className="virt-col-desktop">
                        <div className="virt-time-cell">
                          <strong>{cls.timeSummary || '—'}</strong>
                          {cls.blocks?.length > 0 && (
                            <small>{buildScheduleSummaryLabel(cls)}</small>
                          )}
                        </div>
                      </td>
                      <td className="virt-col-desktop" onClick={(e) => e.stopPropagation()}>
                        <div className="virt-dates-cell">
                          <span>{formatDatesPreview(cls.dates)}</span>
                          {cls.dates?.length > 0 && (
                            <button
                              type="button"
                              className="virt-link-btn"
                              onClick={() => setExpandedDatesClassId(expanded ? '' : cls.id)}
                            >
                              {expanded ? 'Thu gọn' : 'Chi tiết'}
                            </button>
                          )}
                          {expanded && (
                            <div className="virt-dates-expanded">
                              {cls.rawSchedule && <pre>{cls.rawSchedule}</pre>}
                              <p>{cls.dates.map(formatDisplayDateVi).join(', ')}</p>
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="virt-col-cap virt-col-desktop">
                        {cls.maxStudents !== null ? `${cls.registeredStudents ?? 0}/${cls.maxStudents}` : '—'}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Selected Classes & Controls */}
      <div className="virtual-card">
        <div className="virtual-section-head">
          <div className="virtual-selected-summary">
            <h3>Các lớp đã chọn ({selectedClasses.length})</h3>
            <span className={`virt-credit-pill ${totalCredits > maxCredit ? 'over' : ''}`}>
              {totalCredits} / {maxCredit} TC
            </span>
            {termClassification.term2.courses.length > 0 && (
              <span className="virtual-code-pill">
                Đợt 1: {termCredits.term1} TC · Đợt 2: {termCredits.term2} TC
              </span>
            )}
            {conflictSummary.conflicts.length > 0 ? (
              <span className="virt-badge-conflict">
                {conflictSummary.conflicts.length} cặp trùng lịch
              </span>
            ) : selectedClasses.length > 1 ? (
              <span className="virt-badge-ok">Không trùng lịch</span>
            ) : null}
          </div>

          {plansState.presets.length > 0 && (
            <select
              className="virt-preset-select"
              aria-label="Chọn phương án đã lưu"
              value={plansState.activePresetId}
              onChange={(e) => handleSelectPreset(e.target.value)}
            >
              <option value="">-- Phương án đang xếp --</option>
              {plansState.presets.map((preset) => (
                <option key={preset.id} value={preset.id}>{preset.name}</option>
              ))}
            </select>
          )}
        </div>

        {conflictSummary.conflicts.length > 0 && (
          <div className="ai-conflict-banner" role="alert">
            <strong>Trùng lịch:</strong>{' '}
            {conflictSummary.conflicts
              .map((c) => `${extractShortClassCode(c.classAName)} ↔ ${extractShortClassCode(c.classBName)} (${c.count} buổi, VD ${formatDisplayDateVi(c.sample.date)} ${c.sample.timeA})`)
              .join(' • ')}
          </div>
        )}

        <div className="virtual-table-wrap">
          {!selectedClasses.length ? (
            <div className="virtual-empty-table">Chưa chọn lớp nào. Hãy click vào một lớp phía trên hoặc nhờ AI gợi ý.</div>
          ) : (
            <table className="virtual-table">
              <thead>
                <tr>
                  <th>Lớp đã chọn</th>
                  <th className="virt-col-desktop">TC</th>
                  <th className="virt-col-desktop">Địa điểm</th>
                  <th className="virt-col-desktop">Thời gian</th>
                  <th className="virt-col-desktop">Các ngày học</th>
                  <th className="virt-col-action"></th>
                </tr>
              </thead>
              <tbody>
                {selectedClasses.map((cls) => {
                  const colorToken = courseColorMap.get(courseKey(cls)) || 'blue'
                  return (
                    <tr key={cls.id} className={conflictSummary.conflictingClassIds.has(cls.id) ? 'has-conflict' : ''}>
                      <td className="virt-col-class">
                        <div className="virt-selected-name-row">
                          <i className={`virt-color-dot ${colorToken}`} aria-hidden="true" />
                          <div className="virt-class-name-wrap">
                            <strong>{cls.className}</strong>
                          </div>
                        </div>
                      </td>
                      <td className="virt-col-desktop">{cls.credits || 0}</td>
                      <td className="virt-col-desktop">{cls.room || '—'}</td>
                      <td className="virt-col-desktop">{cls.timeSummary || '—'}</td>
                      <td className="virt-col-desktop">{formatDatesPreview(cls.dates)}</td>
                      <td className="virt-col-action">
                        <button
                          type="button"
                          className="virt-delete-row-btn"
                          aria-label={`Bỏ chọn ${cls.className}`}
                          onClick={() => handleRemoveSelectedClass(cls.id)}
                        >
                          <Icon name="trash" size={14} />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Save / Delete / Export / Import toolbar (minimalist system style) */}
        <div className="virtual-actions-bar">
          <div className="virtual-save-group">
            <input
              value={presetNameInput}
              onChange={(e) => setPresetNameInput(e.target.value)}
              placeholder="Tên phương án…"
              maxLength={60}
            />
            <button type="button" className="virt-btn virt-btn-primary" onClick={handleSavePreset} disabled={!selectedClasses.length}>
              Lưu
            </button>
          </div>
          <div className="virtual-action-buttons">
            <button type="button" className="virt-btn virt-btn-outline" onClick={handleCopySelectedText} disabled={!selectedClasses.length}>
              {listCopied ? '✓ Đã copy' : 'Copy danh sách'}
            </button>
            <button type="button" className="virt-btn virt-btn-outline" onClick={handleExportIcs} disabled={!virtualEvents.length}>
              Xuất .ics
            </button>
            <button type="button" className="virt-btn virt-btn-outline" onClick={() => jsonInputRef.current?.click()}>
              Nhập
            </button>
            <button type="button" className="virt-btn virt-btn-danger-subtle" onClick={handleClearOrDelete} disabled={!selectedClasses.length && !plansState.activePresetId}>
              Xóa
            </button>
            <input
              ref={jsonInputRef}
              type="file"
              accept=".json,application/json"
              className="sr-only"
              onChange={handleImportFile}
            />
          </div>
        </div>
      </div>

      {/* Redesigned Full-Width Virtual Schedule Calendar & Distribution */}
      <div className="virtual-card virtual-calendar-card">
        <div className="virtual-cal-header">
          <div className="period-nav">
            <button type="button" className="today-button" onClick={jumpToFirstSession} disabled={!virtualEvents.length}>
              Buổi đầu
            </button>
            <button type="button" aria-label="Kỳ trước" onClick={() => moveCalendar(-1)}>
              <Icon name="chevronLeft" />
            </button>
            <button type="button" aria-label="Kỳ sau" onClick={() => moveCalendar(1)}>
              <Icon name="chevronRight" />
            </button>
            <h2>{calPeriodLabel}</h2>
          </div>

          <div className="view-toggle" aria-label="Kiểu hiển thị lịch ảo">
            <button type="button" className={calView === 'month' ? 'active' : ''} onClick={() => setCalView('month')}>
              Tháng
            </button>
            <button type="button" className={calView === 'week' ? 'active' : ''} onClick={() => setCalView('week')}>
              Tuần
            </button>
          </div>
        </div>

        {/* Active Months Quick-Jump + Weekly Time Distribution */}
        {virtualEvents.length > 0 && (
          <div className="virtual-overview-strip">
            <div className="virtual-month-pills" role="navigation" aria-label="Chuyển nhanh tháng có lịch">
              {scheduleStats.activeMonths.map((m) => {
                const isActiveMonth = calCursor.getFullYear() === m.year && calCursor.getMonth() === m.month
                return (
                  <button
                    key={m.key}
                    type="button"
                    className={`virt-month-pill ${isActiveMonth ? 'active' : ''}`}
                    onClick={() => {
                      const nextDate = new Date(m.year, m.month, 1)
                      setCalCursor(nextDate)
                      setCalSelected(nextDate)
                    }}
                  >
                    <span>{m.label}</span>
                    <small>{m.count}b</small>
                  </button>
                )
              })}
            </div>

            <div className="virtual-dist-bar" aria-label="Phân bổ số buổi theo thứ và ca học">
              <div className="virtual-dist-days">
                {['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'].map((label, idx) => {
                  const count = scheduleStats.weekdayCounts[idx]
                  return (
                    <span key={label} className={`virt-dist-day ${count > 0 ? 'has-load' : ''}`}>
                      <b>{label}</b> {count}
                    </span>
                  )
                })}
              </div>
              <div className="virtual-dist-periods">
                <span>Sáng: <b>{scheduleStats.periods.morning}</b></span>
                <span>Chiều: <b>{scheduleStats.periods.afternoon}</b></span>
                {scheduleStats.periods.evening > 0 && <span>Tối: <b>{scheduleStats.periods.evening}</b></span>}
              </div>
            </div>
          </div>
        )}

        {/* High-Contrast Course Color Legend */}
        {selectedClasses.length > 0 && (
          <div className="virtual-color-legend" aria-label="Chú thích màu các lớp đã chọn">
            {selectedClasses.map((cls) => {
              const key = courseKey(cls)
              const colorToken = courseColorMap.get(key) || 'blue'
              const shortCode = extractShortClassCode(cls.className)
              return (
                <span key={cls.id} className={`virt-legend-item ${colorToken}`}>
                  <i className={`virt-color-dot ${colorToken}`} aria-hidden="true" />
                  <strong>{shortCode}</strong>
                  <span className="virt-legend-name">{cls.courseName || cls.className}</span>
                </span>
              )
            })}
          </div>
        )}

        {/* Full-Width Calendar Grid */}
        <div className="virtual-calendar-frame">
          {calView === 'month' ? (
            <div className="virt-month-board">
              <div className="weekday-row">
                {DAY_NAMES.map((day) => <span key={day}>{day}</span>)}
              </div>
              <div className="virt-month-grid">
                {virtualMonthCells.map((day) => {
                  const key = dateKey(day)
                  const dayEvents = virtualEventsByDate.get(key) || []
                  const outside = day.getMonth() !== calCursor.getMonth()
                  const isToday = sameDay(day, new Date())
                  const isSelected = sameDay(day, calSelected)
                  const hasConflict = dayEvents.some((ev) => ev.isConflict)
                  const lunar = lunarLabel(day, { showLunar })
                  const lunarMark = isLunarHighlight(day)
                  return (
                    <button
                      key={key}
                      type="button"
                      aria-label={`${key}, ${dayEvents.length} buổi học`}
                      aria-current={isSelected ? 'date' : undefined}
                      className={`virt-day-cell ${outside ? 'outside' : ''} ${lunarMark ? 'lunar-highlight' : ''} ${isSelected ? 'selected' : ''} ${hasConflict ? 'has-conflict' : ''}`}
                      onClick={() => { setCalSelected(day); setCalCursor(day) }}
                    >
                      <span className="date-heading">
                        <span className={`day-number ${isToday ? 'today' : ''}`}>{day.getDate()}</span>
                        {lunar && <span className="lunar-date">{lunar}</span>}
                      </span>

                      {dayEvents.length > 0 && (
                        <>
                          <span className="virt-day-blocks">
                            {dayEvents.slice(0, 4).map((ev) => (
                              <span
                                key={ev.id}
                                className={`virt-day-block ${ev.color} ${ev.isConflict ? 'conflict' : ''}`}
                                title={`${ev.title} (${ev.time || ''}${ev.room ? ` · ${ev.room}` : ''})`}
                              >
                                <span className="virt-block-time">{ev.startTime || ev.time?.slice(0, 5) || ''}</span>
                                <span className="virt-block-label">{ev.shortCode || ev.shortTitle}</span>
                              </span>
                            ))}
                            {dayEvents.length > 4 && (
                              <span className="more-events">+{dayEvents.length - 4}</span>
                            )}
                          </span>
                          <span className="virt-mobile-dots" aria-hidden="true">
                            {dayEvents.slice(0, 6).map((ev) => (
                              <i key={ev.id} className={ev.color} />
                            ))}
                          </span>
                        </>
                      )}
                    </button>
                  )
                })}
              </div>
            </div>
          ) : (
            <WeekView cursor={calCursor} events={virtualEvents} selected={calSelected} onSelect={(d) => { setCalSelected(d); setCalCursor(d) }} showLunar={showLunar} />
          )}
        </div>

        {/* Compact Inline Day Details Strip */}
        <div className="virtual-day-strip">
          <div className="virtual-day-strip-head">
            <div>
              <p className="eyebrow">CHI TIẾT NGÀY ĐANG CHỌN</p>
              <h4>{dayFormatter.format(calSelected)}</h4>
            </div>
            <span className="count-badge">{selectedDayEvents.length}</span>
          </div>

          {selectedDayEvents.length > 0 ? (
            <div className="virtual-day-strip-cards">
              {selectedDayEvents.map((ev) => (
                <article className={`virt-day-detail-card ${ev.color}`} key={ev.id}>
                  <span className={`virt-detail-accent ${ev.color}`} aria-hidden="true" />
                  <div className="virt-detail-body">
                    <strong>{ev.title}</strong>
                    <div className="virt-detail-meta">
                      {ev.time && <span><Icon name="clock" size={13} /> {ev.time}</span>}
                      {ev.room && <span><Icon name="pin" size={13} /> {ev.room}</span>}
                    </div>
                    {ev.isConflict && <p className="virtual-conflict-text">Trùng giờ trong ngày này</p>}
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <p className="virtual-day-strip-empty">Không có buổi học ảo trong ngày này.</p>
          )}
        </div>
      </div>
    </section>
  )
}
