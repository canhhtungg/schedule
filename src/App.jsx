import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import { addDays, dateKey, pad, parseDateKey, shiftMonth, startOfWeek } from './calendarUtils.js'
import { MONTH_NAMES, MonthView, WeekView } from './CalendarViews.jsx'
import { applyScheduleUpdate, deleteEvent, deleteEventsBatch, eventsToIcs, saveEvent, saveEventsBatch, updateEventsBatch } from './scheduleUtils.js'
import { applyThemeSetting, readShowLunarSetting, readThemeSetting, saveShowLunarSetting, saveThemeSetting } from './settingsUtils.js'
import { clearStoredSession, readStoredSession, writeStoredSession } from './sessionStore.js'
import { NOTIFICATION_LEADS } from './notificationSettings.js'
import { useScheduleNotifications } from './useScheduleNotifications.js'
import { formatTimeRange, parseTimeRange } from './timeUtils.js'
import { readSelectedVirtualSchedule } from './virtualScheduleUtils.js'

const AiSchedulePanel = lazy(() => import('./AiSchedulePanel.jsx').then((module) => ({ default: module.AiSchedulePanel })))
const VirtualSchedulePanel = lazy(() => import('./VirtualSchedulePanel.jsx').then((module) => ({ default: module.VirtualSchedulePanel })))

const EMPTY_DRAFT = { date: '', title: '', code: '', startTime: '', endTime: '', room: '', teacher: '' }

const TIMETABLE_EXTRACTOR_SCRIPT = `(() => {
  const findDoc = () => {
    if (document.querySelector('#gridRegistered, #studentTimeTable, select[name="drpSemester"]')) return document;
    for (let i = 0; i < window.frames.length; i++) {
      try {
        const d = window.frames[i].document;
        if (d && d.querySelector('#gridRegistered, #studentTimeTable, select[name="drpSemester"]')) return d;
      } catch {}
    }
    return document;
  };
  const doc = findDoc();
  const clone = doc.documentElement.cloneNode(true);
  clone.querySelectorAll('input[name^="__VIEWSTATE"], input[name="__EVENTVALIDATION"], script, style').forEach((el) => el.remove());
  const out = '<!doctype html>' + clone.outerHTML;
  let copied = false;
  try { if (typeof copy === 'function') { copy(out); copied = true; } } catch {}
  if (!copied) { try { navigator.clipboard.writeText(out); copied = true; } catch {} }
  if (!copied) {
    const ta = document.createElement('textarea');
    ta.value = out;
    ta.style.cssText = 'position:fixed;top:12px;right:12px;width:360px;height:130px;z-index:999999;border:3px solid #4f46e5;border-radius:8px;padding:8px;background:#fff;color:#111;font-size:12px;';
    document.body.appendChild(ta);
    ta.focus(); ta.select();
    try { copied = document.execCommand('copy'); } catch {}
  }
  alert(copied ? 'Đã copy HTML thời khóa biểu! Quay lại KMA Planner nhấn Ctrl+V.' : 'HTML đã được bôi đen ở góc phải màn hình, nhấn Ctrl+C rồi dán vào KMA Planner.');
})();`

const Icon = ({ name, size = 20 }) => {
  const paths = {
    calendar: <><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/></>,
    grid: <><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></>,
    chevronLeft: <path d="m15 18-6-6 6-6"/>, chevronRight: <path d="m9 18 6 6-6 6" transform="translate(0 -12)"/>,
    clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
    pin: <><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z"/><circle cx="12" cy="10" r="2"/></>,
    user: <><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></>,
    logout: <><path d="M10 17l5-5-5-5M15 12H3"/><path d="M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5"/></>,
    menu: <path d="M4 6h16M4 12h16M4 18h16"/>, close: <path d="m6 6 12 12M18 6 6 18"/>,
    arrow: <path d="M5 12h14M13 6l6 6-6 6"/>,
    book: <><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/></>,
    plus: <path d="M12 5v14M5 12h14"/>, edit: <><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/></>, trash: <><path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6M10 11v6M14 11v6"/></>,
    sparkles: <><path d="m12 3 1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9L12 3Z"/><path d="m19 15 .9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9.9-2.1Z"/><path d="m6 16 .6 1.4L8 18l-1.4.6L6 20l-.6-1.4L4 18l1.4-.6L6 16Z"/></>,
    send: <><path d="m22 2-7 20-4-9-9-4 20-7Z"/><path d="M22 2 11 13"/></>,
    check: <path d="m5 12 5 5L20 7"/>,
    refresh: <><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></>,
    settings: <><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-2.8 2.8-.1-.1a1.7 1.7 0 0 0-1.9-.3 1.7 1.7 0 0 0-1 1.6v.2h-4V21a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.9.3l-.1.1L4.2 17l.1-.1a1.7 1.7 0 0 0 .3-1.9A1.7 1.7 0 0 0 3 14H2.8v-4H3a1.7 1.7 0 0 0 1.6-1 1.7 1.7 0 0 0-.3-1.9L4.2 7 7 4.2l.1.1A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-1.6v-.2h4V3a1.7 1.7 0 0 0 1 1.6 1.7 1.7 0 0 0 1.9-.3l.1-.1L19.8 7l-.1.1a1.7 1.7 0 0 0-.3 1.9 1.7 1.7 0 0 0 1.6 1h.2v4H21a1.7 1.7 0 0 0-1.6 1Z"/></>,
  }
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}

function bytesToBase64(bytes) {
  let binary = ''
  const chunkSize = 0x8000
  for (let offset = 0; offset < bytes.length; offset += chunkSize) binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  return btoa(binary)
}

async function copyTextSafe(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const ta = document.createElement('textarea')
      ta.value = text
      ta.setAttribute('readonly', '')
      ta.style.position = 'fixed'
      ta.style.opacity = '0'
      document.body.appendChild(ta)
      ta.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(ta)
      return ok
    } catch {
      return false
    }
  }
}

async function requestScheduleApi(endpoint, body) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body),
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok) {
    const err = new Error(payload?.message || 'Không thể tải lịch học. Vui lòng thử lại.')
    err.code = payload?.code || ''
    throw err
  }
  return payload
}

function Login({ onLogin }) {
  const [mode, setMode] = useState('qldt')
  const [importType, setImportType] = useState('excel')
  const [studentId, setStudentId] = useState('')
  const [password, setPassword] = useState('')
  const [html, setHtml] = useState('')
  const [file, setFile] = useState(null)
  const [error, setError] = useState('')
  const [errorCode, setErrorCode] = useState('')
  const [scriptCopied, setScriptCopied] = useState(false)
  const [loading, setLoading] = useState(false)

  const chooseMode = (next) => { setMode(next); setError(''); setErrorCode('') }
  const copyTimetableScript = async () => {
    const ok = await copyTextSafe(TIMETABLE_EXTRACTOR_SCRIPT)
    if (ok) {
      setScriptCopied(true)
      window.setTimeout(() => setScriptCopied(false), 2600)
    } else {
      setError('Trình duyệt chặn copy tự động. Bạn vui lòng cấp quyền Clipboard hoặc dùng file Excel.')
    }
  }
  const submit = async (event) => {
    event.preventDefault()
    setError('')
    setErrorCode('')
    if (mode === 'qldt' && (!studentId.trim() || !password)) return setError('Vui lòng nhập đủ tài khoản và mật khẩu.')
    if (mode === 'import' && importType === 'html' && !html.trim()) return setError('Vui lòng dán HTML của trang thời khóa biểu.')
    if (mode === 'import' && importType === 'excel' && !file) return setError('Vui lòng chọn file Excel .xls hoặc .xlsx.')
    if (mode === 'import' && importType === 'excel' && file.size > 3 * 1024 * 1024) return setError('File Excel không được vượt quá 3 MB.')
    if (mode === 'import' && importType === 'html' && new TextEncoder().encode(html).byteLength > 1024 * 1024) return setError('Nội dung HTML không được vượt quá 1 MB.')

    setLoading(true)
    try {
      if (mode === 'qldt') await onLogin('/api/login/schedule', { username: studentId.trim(), password })
      else if (importType === 'html') await onLogin('/api/import/schedule', { sourceType: 'html', content: html })
      else {
        const contentBase64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()))
        await onLogin('/api/import/schedule', { sourceType: 'excel', contentBase64, filename: file.name })
      }
    } catch (loginError) {
      setError(loginError.message)
      setErrorCode(loginError.code || '')
    } finally {
      setPassword('')
      setLoading(false)
    }
  }

  const isIpBlocked = mode === 'qldt' && (errorCode === 'UPSTREAM_IP_BLOCKED' || errorCode === 'RELAY_OFFLINE' || /403|chặn kết nối|VPN|đang tắt/i.test(error))

  return <main className="login-page">
    <section className="login-story" aria-label="Giới thiệu">
      <div className="brand brand-light"><span className="brand-mark"><img src="/system-logo.png" alt="" /></span><span>KMA Planner</span></div>
      <div className="story-copy"><p className="eyebrow">LỊCH HỌC, GỌN GÀNG HƠN</p><h1>Một tuần rõ ràng.<br/>Một ngày chủ động.</h1><p>Theo dõi môn học, phòng học và thời gian trong một không gian tập trung.</p><div className="mini-calendar" aria-hidden="true"><span className="mini-label">TUẦN NÀY</span>{[12, 13, 14, 15, 16].map((day, index) => <span className={index === 0 ? 'active' : ''} key={day}>{day}</span>)}</div></div>
    </section>
    <section className="login-panel"><div className="login-box">
      <div className="brand brand-dark mobile-brand"><span className="brand-mark"><img src="/system-logo.png" alt="" /></span><span>KMA Planner</span></div>
      <p className="eyebrow">CHÀO MỪNG TRỞ LẠI</p><h2>Mở lịch học</h2>
      <form onSubmit={submit}>
        <div className="mode-toggle" aria-label="Nguồn dữ liệu"><button type="button" className={mode === 'qldt' ? 'active' : ''} onClick={() => chooseMode('qldt')}>Dùng tài khoản QLĐT</button><button type="button" className={mode === 'import' ? 'active' : ''} onClick={() => chooseMode('import')}>Dùng file/HTML</button></div>
        {mode === 'qldt' ? <>
          <label htmlFor="student-id">Mã sinh viên</label><input id="student-id" autoComplete="username" value={studentId} onChange={(e) => setStudentId(e.target.value)} placeholder="Mã sinh viên QLĐT" disabled={loading} />
          <label htmlFor="password">Mật khẩu</label><input id="password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Nhập mật khẩu QLĐT" disabled={loading} />
        </> : <>
          <fieldset className="import-choice"><legend>Chọn một nguồn</legend><label><input type="radio" name="import-type" checked={importType === 'excel'} onChange={() => setImportType('excel')} /> File Excel</label><label><input type="radio" name="import-type" checked={importType === 'html'} onChange={() => setImportType('html')} /> Dán HTML</label></fieldset>
          {importType === 'excel' ? <>
            <label htmlFor="schedule-file">File thời khóa biểu (.xls, .xlsx)</label>
            <input className="file-input" id="schedule-file" type="file" accept=".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] || null)} disabled={loading} />
            <p className="field-help">Mở QLĐT trên trình duyệt của bạn → Thời khóa biểu → chọn học kỳ mới nhất → bấm <strong>Xuất file Excel</strong> rồi tải lên đây.</p>
          </> : <>
            <div className="login-script-helper">
              <p className="field-help">Mở <code>StudentTimeTable.aspx</code> trên QLĐT, bấm F12 → Console → dán lệnh sau để copy HTML gọn:</p>
              <button type="button" className="login-fallback-btn" onClick={copyTimetableScript}>
                {scriptCopied ? '✓ Đã copy lệnh F12' : 'Copy lệnh F12 (StudentTimeTable.aspx)'}
              </button>
            </div>
            <label htmlFor="schedule-html">HTML trang StudentTimeTable.aspx</label>
            <textarea id="schedule-html" value={html} onChange={(e) => setHtml(e.target.value)} placeholder="Dán mã HTML tại đây…" rows="7" disabled={loading} />
          </>}
        </>}
        {error && (
          <div className="login-error-box" role="alert">
            <p className="form-error">{error}</p>
            {isIpBlocked && (
              <div className="login-fallback-actions">
                <button type="button" className="login-fallback-btn primary" onClick={() => { chooseMode('import'); setImportType('excel') }}>
                  Chuyển sang nhập File Excel / HTML →
                </button>
              </div>
            )}
          </div>
        )}
        <button className="primary-button" type="submit" disabled={loading}>{loading ? (mode === 'qldt' ? 'Đang tải từ QLĐT…' : 'Đang phân tích dữ liệu…') : 'Mở lịch học'} {!loading && <Icon name="arrow" />}</button>
      </form>
    </div></section>
  </main>
}

function EventModal({ event, selected, onClose, onSave }) {
  const eventTimes = parseTimeRange(event?.time)
  const [draft, setDraft] = useState(event ? { ...EMPTY_DRAFT, ...event, ...eventTimes } : { ...EMPTY_DRAFT, date: dateKey(selected) })
  const [error, setError] = useState('')
  const titleRef = useRef(null)
  useEffect(() => {
    titleRef.current?.focus()
    const closeOnEscape = (keyEvent) => { if (keyEvent.key === 'Escape') onClose() }
    document.addEventListener('keydown', closeOnEscape)
    return () => document.removeEventListener('keydown', closeOnEscape)
  }, [onClose])
  const update = (name) => (e) => setDraft((value) => ({ ...value, [name]: e.target.value }))
  const submit = (e) => { e.preventDefault(); try { onSave({ ...draft, time: formatTimeRange(draft.startTime, draft.endTime) }, event?.id); onClose() } catch (saveError) { setError(saveError.message) } }
  return <div className="modal-backdrop"><section className="event-modal" role="dialog" aria-modal="true" aria-labelledby="event-modal-title">
    <div className="modal-heading"><div><p className="eyebrow">SỰ KIỆN TRONG NGÀY</p><h2 id="event-modal-title">{event ? 'Sửa sự kiện' : 'Thêm sự kiện'}</h2></div><button className="icon-button" type="button" aria-label="Đóng" onClick={onClose}><Icon name="close"/></button></div>
    <form onSubmit={submit}><div className="form-grid"><label>Ngày *<input type="date" value={draft.date} onChange={update('date')} required /></label><label>Tên sự kiện *<input ref={titleRef} value={draft.title} onChange={update('title')} maxLength="200" required /></label><label>Mã môn<input value={draft.code} onChange={update('code')} maxLength="50" /></label><label>Giờ bắt đầu<input type="time" step="60" value={draft.startTime} onChange={update('startTime')} /></label><label>Giờ kết thúc<input type="time" step="60" value={draft.endTime} min={draft.startTime || undefined} onChange={update('endTime')} /></label><label>Phòng<input value={draft.room} onChange={update('room')} maxLength="100" /></label><label>Giảng viên<input value={draft.teacher} onChange={update('teacher')} maxLength="150" /></label></div>{error && <p className="form-error" role="alert">{error}</p>}<div className="modal-actions"><button type="button" onClick={onClose}>Hủy</button><button className="save-button" type="submit">{event ? 'Lưu thay đổi' : 'Thêm sự kiện'}</button></div></form>
  </section></div>
}

function EventDetails({ selected, events, onAdd, onEdit, onDelete }) {
  const dayEvents = events.filter((event) => event.date === dateKey(selected))
  const formatter = new Intl.DateTimeFormat('vi-VN', { weekday: 'long', day: 'numeric', month: 'long' })
  return <aside className={`details-panel event-count-${Math.min(dayEvents.length, 2)}`}><div className="details-heading"><div><p className="eyebrow">LỊCH TRONG NGÀY</p><h3>{formatter.format(selected)}</h3></div><div className="details-heading-actions"><span className="count-badge">{dayEvents.length}</span><button className="add-event" onClick={onAdd}><Icon name="plus" size={16}/>Thêm</button></div></div>
    <div className="details-list">{dayEvents.length ? dayEvents.map((event) => <article className="lesson-card" key={event.id}><span className={`lesson-accent ${event.color}`} /><div className="lesson-content">{event.code && <span className="subject-code">{event.code}</span>}<h4>{event.title}</h4>{event.time && <p><Icon name="clock" size={16}/>{event.time}</p>}{event.room && <p><Icon name="pin" size={16}/>{event.room}</p>}{event.teacher && <p><Icon name="user" size={16}/>{event.teacher}</p>}</div><div className="lesson-actions"><button aria-label={`Sửa ${event.title}`} onClick={() => onEdit(event)}><Icon name="edit" size={15}/></button><button aria-label={`Xóa ${event.title}`} onClick={() => onDelete(event)}><Icon name="trash" size={15}/></button></div></article>) : <div className="empty-state"><span><Icon name="book" size={24}/></span><h4>Không có lịch học</h4><p>Bạn có thể thêm một sự kiện cho ngày này.</p></div>}</div>
  </aside>
}

function SettingsPanel({
  user,
  mode,
  theme,
  showLunar,
  onThemeChange,
  onShowLunarChange,
  notifications,
  events,
  onApplyScheduleUpdate,
  onOpenVirtual,
  onOpenCalendarDate,
  onBack,
}) {
  const [virtualSnapshot, setVirtualSnapshot] = useState(() => readSelectedVirtualSchedule())
  const [updateOpen, setUpdateOpen] = useState(false)
  const [updateSource, setUpdateSource] = useState(() => (readSelectedVirtualSchedule().events.length > 0 ? 'virtual' : 'import'))
  const [updateStrategy, setUpdateStrategy] = useState('merge')
  const [importType, setImportType] = useState('excel')
  const [studentId, setStudentId] = useState(mode === 'qldt' ? user : '')
  const [password, setPassword] = useState('')
  const [file, setFile] = useState(null)
  const [html, setHtml] = useState('')
  const [scriptCopied, setScriptCopied] = useState(false)
  const [updating, setUpdating] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const [updateErrorCode, setUpdateErrorCode] = useState('')
  const [updateNotice, setUpdateNotice] = useState(null)

  const themes = [
    { value: 'light', label: 'Sáng', description: 'Giao diện sáng, rõ nét' },
    { value: 'dark', label: 'Tối', description: 'Dịu mắt trong môi trường tối' },
    { value: 'system', label: 'Hệ thống', description: 'Tự động theo thiết bị' },
  ]

  const toggleUpdateDrawer = () => {
    setUpdateOpen((prev) => {
      const next = !prev
      if (next) {
        const fresh = readSelectedVirtualSchedule()
        setVirtualSnapshot(fresh)
        setUpdateError('')
        setUpdateErrorCode('')
      }
      return next
    })
  }

  const copyTimetableScript = async () => {
    const ok = await copyTextSafe(TIMETABLE_EXTRACTOR_SCRIPT)
    if (ok) {
      setScriptCopied(true)
      window.setTimeout(() => setScriptCopied(false), 2600)
    } else {
      setUpdateError('Trình duyệt chặn copy tự động. Bạn vui lòng cấp quyền Clipboard.')
    }
  }

  const commitUpdatedEvents = (incomingEvents, sourceLabel) => {
    if (!Array.isArray(incomingEvents) || incomingEvents.length === 0) {
      throw new Error('Không có buổi học nào trong dữ liệu cập nhật.')
    }
    if (updateStrategy === 'replace' && events.length > 0) {
      if (!window.confirm(`Thay thế toàn bộ ${events.length} sự kiện hiện có bằng ${incomingEvents.length} buổi học mới? Các lịch cá nhân trước đó sẽ bị xóa.`)) {
        return
      }
    }
    const result = onApplyScheduleUpdate(incomingEvents, updateStrategy)
    const firstDate = [...incomingEvents].map((item) => item?.date).filter(Boolean).sort()[0] || ''
    const message = result.strategy === 'replace'
      ? `Đã thay thế toàn bộ lịch cũ bằng ${result.addedCount} buổi học mới từ ${sourceLabel}.`
      : result.addedCount > 0
        ? `Đã gộp thêm ${result.addedCount} buổi học mới từ ${sourceLabel}${result.skippedCount > 0 ? ` (bỏ qua ${result.skippedCount} buổi trùng)` : ''}.`
        : `Tất cả ${incomingEvents.length} buổi học từ ${sourceLabel} đã có sẵn trong lịch của bạn.`
    setUpdateNotice({ message, firstDate })
  }

  const handleVirtualSync = () => {
    setUpdateError('')
    setUpdateErrorCode('')
    setUpdateNotice(null)
    const fresh = readSelectedVirtualSchedule()
    setVirtualSnapshot(fresh)
    if (!fresh.events.length) {
      setUpdateError('Bạn chưa chọn lớp học phần nào trong mục Xếp lịch học ảo.')
      return
    }
    try {
      commitUpdatedEvents(fresh.events, `Xếp lịch ảo (${fresh.selectedClasses.length} lớp)`)
    } catch (err) {
      setUpdateError(err.message || 'Không thể đồng bộ từ Xếp lịch ảo.')
    }
  }

  const handleUpdateSubmit = async (event) => {
    event.preventDefault()
    setUpdateError('')
    setUpdateErrorCode('')
    setUpdateNotice(null)

    if (updateSource === 'virtual') {
      handleVirtualSync()
      return
    }

    if (updateSource === 'qldt' && (!studentId.trim() || !password)) {
      setUpdateError('Vui lòng nhập đủ mã sinh viên và mật khẩu QLĐT.')
      return
    }
    if (updateSource === 'import' && importType === 'excel' && !file) {
      setUpdateError('Vui lòng chọn file Excel .xls hoặc .xlsx mới nhất.')
      return
    }
    if (updateSource === 'import' && importType === 'excel' && file.size > 3 * 1024 * 1024) {
      setUpdateError('File Excel không được vượt quá 3 MB.')
      return
    }
    if (updateSource === 'import' && importType === 'html' && !html.trim()) {
      setUpdateError('Vui lòng dán HTML của trang StudentTimeTable.aspx.')
      return
    }
    if (updateSource === 'import' && importType === 'html' && new TextEncoder().encode(html).byteLength > 1024 * 1024) {
      setUpdateError('Nội dung HTML không được vượt quá 1 MB.')
      return
    }

    setUpdating(true)
    try {
      let payload
      let sourceLabel
      if (updateSource === 'qldt') {
        payload = await requestScheduleApi('/api/login/schedule', { username: studentId.trim(), password })
        sourceLabel = 'QLĐT'
      } else if (importType === 'html') {
        payload = await requestScheduleApi('/api/import/schedule', { sourceType: 'html', content: html })
        sourceLabel = 'HTML thời khóa biểu'
      } else {
        const contentBase64 = bytesToBase64(new Uint8Array(await file.arrayBuffer()))
        payload = await requestScheduleApi('/api/import/schedule', { sourceType: 'excel', contentBase64, filename: file.name })
        sourceLabel = file.name
      }
      commitUpdatedEvents(payload.events || [], sourceLabel)
      setHtml('')
      setFile(null)
    } catch (err) {
      setUpdateError(err.message || 'Không thể cập nhật lịch học lúc này.')
      setUpdateErrorCode(err.code || '')
    } finally {
      setPassword('')
      setUpdating(false)
    }
  }

  const exportIcs = () => {
    const icsContent = eventsToIcs(events)
    const blob = new Blob([icsContent], { type: 'text/calendar;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `kma-schedule-${dateKey(new Date())}.ics`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  }

  const isUpdateIpBlocked = updateSource === 'qldt' && (updateErrorCode === 'UPSTREAM_IP_BLOCKED' || updateErrorCode === 'RELAY_OFFLINE' || /403|chặn kết nối|VPN|đang tắt/i.test(updateError))

  return <section className="settings-panel" aria-labelledby="settings-title">
    <div className="settings-heading">
      <button className="back-button" type="button" onClick={onBack}><Icon name="chevronLeft" size={17}/>Quay lại Lịch học</button>
      <p className="eyebrow">TÙY CHỈNH TRẢI NGHIỆM</p>
      <h2 id="settings-title">Cài đặt</h2>
    </div>
    <div className="settings-group">
      <div className="setting-copy"><h3>Giao diện</h3></div>
      <fieldset className="theme-options"><legend className="sr-only">Chọn giao diện</legend>{themes.map((option) => <label className={theme === option.value ? 'selected' : ''} key={option.value}>
        <input type="radio" name="theme" value={option.value} checked={theme === option.value} onChange={() => onThemeChange(option.value)} />
        <span className={`theme-preview ${option.value}`} aria-hidden="true"><i/><i/><i/></span>
        <span><strong>{option.label}</strong><small>{option.description}</small></span>
      </label>)}</fieldset>
    </div>
    <div className="settings-group setting-row">
      <div className="setting-copy"><h3>Hiển thị lịch âm</h3></div>
      <label className="switch"><input type="checkbox" checked={showLunar} onChange={(event) => onShowLunarChange(event.target.checked)} /><span aria-hidden="true"/><span className="sr-only">Hiển thị lịch âm</span></label>
    </div>
    <div className="settings-group notification-settings">
      <div className="setting-row">
        <div className="setting-copy"><h3>Nhắc lịch khi đã đóng tab</h3></div>
        <div className="notification-actions"><button className="test-notification-button" type="button" disabled={!notifications.settings.enabled || notifications.state.phase === 'testing'} onClick={notifications.testNotification}>{notifications.state.phase === 'testing' ? 'Đang gửi…' : 'Gửi thử'}</button><label className="switch"><input type="checkbox" checked={notifications.settings.enabled} disabled={!notifications.supported || !notifications.server.available} onChange={(event) => notifications.toggle(event.target.checked)} /><span aria-hidden="true"/><span className="sr-only">Bật Web Push</span></label></div>
      </div>
      <label className="lead-setting">Nhắc trước
        <select value={notifications.settings.leadMinutes} disabled={!notifications.settings.enabled} onChange={(event) => notifications.changeLead(Number(event.target.value))}>
          {NOTIFICATION_LEADS.map((minutes) => <option value={minutes} key={minutes}>{minutes} phút</option>)}
        </select>
      </label>
      <p className="field-help">Các lịch có phòng học sẽ tự động được nhắc lại thêm 1 lần trước 15 phút.</p>
      <p className={`notification-status ${notifications.state.phase === 'error' || notifications.state.phase === 'needs-action' ? 'warning' : ''}`} role="status">{notifications.availability}</p>
    </div>
    <div className="settings-group schedule-update-settings">
      <div className="setting-row">
        <div className="setting-copy">
          <h3>Cập nhật lịch học mới nhất</h3>
          <p className="field-help">Cập nhật thời khóa biểu kỳ mới từ Xếp lịch ảo, file Excel/HTML hoặc tải trực tiếp từ QLĐT mà không cần đăng xuất.</p>
        </div>
        <button className="test-notification-button update-schedule-trigger" type="button" aria-expanded={updateOpen} onClick={toggleUpdateDrawer}>
          <Icon name="refresh" size={14} />
          {updateOpen ? 'Đóng' : 'Cập nhật lịch mới nhất'}
        </button>
      </div>

      {updateOpen && (
        <form className="schedule-update-drawer" onSubmit={handleUpdateSubmit}>
          <fieldset className="update-strategy-group">
            <legend>Cách xử lý lịch hiện có</legend>
            <label className={updateStrategy === 'merge' ? 'selected' : ''}>
              <input type="radio" name="update-strategy" value="merge" checked={updateStrategy === 'merge'} onChange={() => setUpdateStrategy('merge')} />
              <span>
                <strong>Gộp thêm (Khuyên dùng)</strong>
                <small>Giữ nguyên lịch cũ &amp; sự kiện cá nhân/AI, chỉ thêm các buổi mới không trùng.</small>
              </span>
            </label>
            <label className={updateStrategy === 'replace' ? 'selected' : ''}>
              <input type="radio" name="update-strategy" value="replace" checked={updateStrategy === 'replace'} onChange={() => setUpdateStrategy('replace')} />
              <span>
                <strong>Thay thế toàn bộ</strong>
                <small>Xóa lịch kỳ cũ và thay bằng thời khóa biểu mới nhất.</small>
              </span>
            </label>
          </fieldset>

          <div className="mode-toggle update-source-tabs" aria-label="Nguồn cập nhật lịch">
            <button type="button" className={updateSource === 'virtual' ? 'active' : ''} onClick={() => { setUpdateSource('virtual'); setUpdateError(''); setUpdateErrorCode(''); setVirtualSnapshot(readSelectedVirtualSchedule()) }}>
              Xếp lịch ảo {virtualSnapshot.selectedClasses.length > 0 ? `(${virtualSnapshot.selectedClasses.length})` : ''}
            </button>
            <button type="button" className={updateSource === 'import' ? 'active' : ''} onClick={() => { setUpdateSource('import'); setUpdateError(''); setUpdateErrorCode('') }}>
              File Excel / HTML
            </button>
            <button type="button" className={updateSource === 'qldt' ? 'active' : ''} onClick={() => { setUpdateSource('qldt'); setUpdateError(''); setUpdateErrorCode('') }}>
              Tài khoản QLĐT
            </button>
          </div>

          {updateSource === 'virtual' && (
            <div className="update-virtual-box">
              {virtualSnapshot.selectedClasses.length > 0 ? <>
                <div className="update-virtual-summary">
                  <strong>{virtualSnapshot.selectedClasses.length} lớp học phần đã chọn</strong>
                  <span>{virtualSnapshot.totalCredits} TC · {virtualSnapshot.events.length} buổi học</span>
                </div>
                <ul className="update-virtual-list">
                  {virtualSnapshot.selectedClasses.map((cls) => (
                    <li key={cls.id}>
                      <span>{cls.className || cls.courseName}</span>
                      <small>{cls.sessions?.length || 0} buổi</small>
                    </li>
                  ))}
                </ul>
                <div className="update-drawer-actions">
                  <button type="button" className="virt-btn virt-btn-outline" onClick={onOpenVirtual}>Chỉnh sửa ở Xếp lịch ảo</button>
                  <button type="submit" className="virt-btn virt-btn-primary">
                    <Icon name="refresh" size={14} />
                    {updateStrategy === 'replace' ? `Thay thế bằng ${virtualSnapshot.events.length} buổi` : `Gộp thêm ${virtualSnapshot.events.length} buổi`}
                  </button>
                </div>
              </> : (
                <div className="update-virtual-empty">
                  <p className="field-help">Chưa có lớp học phần nào được chọn trong mục <strong>Xếp lịch học ảo</strong>.</p>
                  <button type="button" className="virt-btn virt-btn-outline" onClick={onOpenVirtual}>Mở Xếp lịch học ảo</button>
                </div>
              )}
            </div>
          )}

          {updateSource === 'import' && (
            <div className="update-form-body">
              <fieldset className="import-choice">
                <legend>Chọn định dạng</legend>
                <label><input type="radio" name="settings-import-type" checked={importType === 'excel'} onChange={() => setImportType('excel')} /> File Excel (.xls, .xlsx)</label>
                <label><input type="radio" name="settings-import-type" checked={importType === 'html'} onChange={() => setImportType('html')} /> Dán HTML</label>
              </fieldset>
              {importType === 'excel' ? <>
                <label className="update-field">
                  File thời khóa biểu kỳ mới (.xls, .xlsx)
                  <input className="file-input" type="file" accept=".xls,.xlsx,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange={(e) => setFile(e.target.files?.[0] || null)} disabled={updating} />
                </label>
                <p className="field-help">Trên QLĐT → Thời khóa biểu → chọn học kỳ mới nhất → bấm <strong>Xuất file Excel</strong> rồi chọn file tại đây.</p>
              </> : <>
                <div className="login-script-helper">
                  <p className="field-help">Mở <code>StudentTimeTable.aspx</code> trên QLĐT, nhấn F12 → Console → dán lệnh sau để copy HTML:</p>
                  <button type="button" className="login-fallback-btn" onClick={copyTimetableScript}>
                    {scriptCopied ? '✓ Đã copy lệnh F12' : 'Copy lệnh F12 (StudentTimeTable.aspx)'}
                  </button>
                </div>
                <label className="update-field">
                  HTML trang StudentTimeTable.aspx
                  <textarea rows="5" value={html} onChange={(e) => setHtml(e.target.value)} placeholder="Dán mã HTML thời khóa biểu tại đây…" disabled={updating} />
                </label>
              </>}
              <div className="update-drawer-actions">
                <button type="submit" className="virt-btn virt-btn-primary" disabled={updating}>
                  <Icon name="refresh" size={14} />
                  {updating ? 'Đang phân tích…' : 'Cập nhật từ File/HTML'}
                </button>
              </div>
            </div>
          )}

          {updateSource === 'qldt' && (
            <div className="update-form-body">
              <div className="virtual-sync-grid">
                <label>
                  Mã sinh viên
                  <input autoComplete="username" value={studentId} onChange={(e) => setStudentId(e.target.value)} placeholder="VD: AT210153" disabled={updating} />
                </label>
                <label>
                  Mật khẩu QLĐT
                  <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Nhập lại mật khẩu QLĐT" disabled={updating} />
                </label>
              </div>
              <p className="field-help">Ứng dụng không lưu mật khẩu nên cần nhập lại cho lượt tải này. Tự động chọn học kỳ &amp; đợt mới nhất.</p>
              <div className="update-drawer-actions">
                <button type="submit" className="virt-btn virt-btn-primary" disabled={updating}>
                  <Icon name="refresh" size={14} />
                  {updating ? 'Đang tải từ QLĐT…' : 'Tải lịch mới nhất từ QLĐT'}
                </button>
              </div>
            </div>
          )}

          {updateError && (
            <div className="login-error-box" role="alert">
              <p className="form-error">{updateError}</p>
              {isUpdateIpBlocked && (
                <div className="login-fallback-actions">
                  <button type="button" className="login-fallback-btn primary" onClick={() => { setUpdateSource('import'); setImportType('excel'); setUpdateError(''); setUpdateErrorCode('') }}>
                    Dùng File Excel / HTML
                  </button>
                  <button type="button" className="login-fallback-btn" onClick={() => { setUpdateSource('virtual'); setUpdateError(''); setUpdateErrorCode(''); setVirtualSnapshot(readSelectedVirtualSchedule()) }}>
                    Dùng Xếp lịch ảo
                  </button>
                </div>
              )}
            </div>
          )}

          {updateNotice && (
            <div className="virtual-notice" role="status">
              <span>{updateNotice.message}</span>
              {updateNotice.firstDate && (
                <button type="button" className="update-jump-btn" onClick={() => onOpenCalendarDate(updateNotice.firstDate)}>
                  Xem trên Lịch học →
                </button>
              )}
            </div>
          )}
        </form>
      )}
    </div>
    <div className="settings-group setting-row">
      <div className="setting-copy">
        <h3>Đồng bộ lịch (.ics)</h3>
        <p className="field-help">Xuất toàn bộ lịch học sang Apple Calendar, Google Calendar hoặc Outlook.</p>
      </div>
      <button className="test-notification-button" type="button" disabled={!Array.isArray(events) || events.length === 0} onClick={exportIcs}>Xuất file .ics</button>
    </div>
  </section>
}

function Schedule({ user, events: initialEvents, mode, onLogout, onEventsChange, theme, onThemeChange, showLunar, onShowLunarChange }) {
  const requestedDate = parseDateKey(new URLSearchParams(window.location.search).get('date'))
  const today = requestedDate || new Date()
  const [cursor, setCursor] = useState(today)
  const [selected, setSelected] = useState(today)
  const [events, setEvents] = useState(initialEvents)
  const [view, setView] = useState('month')
  const [page, setPage] = useState('calendar')
  const [menuOpen, setMenuOpen] = useState(false)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [modalEvent, setModalEvent] = useState(undefined)
  const [swipeState, setSwipeState] = useState({ offset: 0, dragging: false, completing: false })
  const workspaceRef = useRef(null)
  const swipeStartRef = useRef(null)
  const swipeTimerRef = useRef(null)
  const notifications = useScheduleNotifications(events)

  useEffect(() => () => { if (swipeTimerRef.current) window.clearTimeout(swipeTimerRef.current) }, [])

  const selectDate = (date) => { setSelected(date); setCursor(date) }
  const move = (direction) => selectDate(view === 'month' ? shiftMonth(selected, direction) : addDays(selected, direction * 7))
  const goToday = () => selectDate(new Date())
  const updateEvents = (updater) => setEvents((current) => {
    const next = updater(current)
    onEventsChange(next)
    return next
  })
  const save = (draft, editingId) => { updateEvents((current) => saveEvent(current, draft, editingId)); const date = parseDateKey(draft.date); if (date) selectDate(date) }
  const saveBatch = (drafts) => {
    updateEvents((current) => saveEventsBatch(current, drafts))
    if (Array.isArray(drafts) && drafts.length > 0) {
      const sortedDates = drafts.map((item) => item?.date).filter(Boolean).sort()
      const firstParsed = parseDateKey(sortedDates[0])
      if (firstParsed) selectDate(firstParsed)
    }
  }
  const updateBatch = (drafts) => {
    updateEvents((current) => updateEventsBatch(current, drafts))
    if (Array.isArray(drafts) && drafts.length > 0) {
      const sortedDates = drafts.map((item) => item?.date).filter(Boolean).sort()
      const firstParsed = parseDateKey(sortedDates[0])
      if (firstParsed) selectDate(firstParsed)
    }
  }
  const deleteBatch = (targets) => {
    updateEvents((current) => deleteEventsBatch(current, targets))
  }
  const applyUpdate = (incomingEvents, strategy = 'merge') => {
    const result = applyScheduleUpdate(events, incomingEvents, strategy)
    setEvents(result.events)
    onEventsChange(result.events)
    return result
  }
  const openCalendarAtDate = (dateStr) => {
    const parsed = parseDateKey(dateStr)
    if (parsed) selectDate(parsed)
    setPage('calendar')
    setMenuOpen(false)
  }
  const remove = (event) => { if (window.confirm(`Xóa “${event.title}”?`)) updateEvents((current) => deleteEvent(current, event.id)) }
  const weekEnd = addDays(startOfWeek(cursor), 6)
  const periodLabel = view === 'month' ? `${MONTH_NAMES[cursor.getMonth()]} / ${cursor.getFullYear()}` : `${pad(startOfWeek(cursor).getDate())}/${pad(startOfWeek(cursor).getMonth()+1)} – ${pad(weekEnd.getDate())}/${pad(weekEnd.getMonth()+1)}`
  const openPage = (nextPage) => {
    if (swipeTimerRef.current) window.clearTimeout(swipeTimerRef.current)
    setSwipeState({ offset: 0, dragging: false, completing: false })
    setPage(nextPage)
    setMenuOpen(false)
  }
  const logout = async () => { await notifications.shutdown(); onLogout() }
  const topbarEyebrow = page === 'calendar' ? 'THỜI KHOÁ BIỂU' : (page === 'virtual' ? 'ĐĂNG KÝ TÍN CHỈ ẢO' : (page === 'ai' ? 'TRỢ LÝ GROQ AI' : 'KMA PLANNER'))
  const topbarTitle = page === 'calendar' ? 'Lịch học của bạn' : (page === 'virtual' ? 'Xếp lịch học ảo' : (page === 'ai' ? 'Thêm lịch với AI' : 'Tùy chỉnh ứng dụng'))

  useEffect(() => {
    const element = workspaceRef.current
    if (!element) return undefined

    const onTouchStart = (event) => {
      if (page === 'calendar' || menuOpen || event.touches.length !== 1) {
        swipeStartRef.current = null
        return
      }
      const touch = event.touches[0]
      if (touch.clientX <= 44) {
        swipeStartRef.current = {
          x: touch.clientX,
          y: touch.clientY,
          scrollY: window.scrollY,
          locked: null,
          offset: 0,
        }
      } else {
        swipeStartRef.current = null
      }
    }

    const onTouchMove = (event) => {
      const start = swipeStartRef.current
      if (!start || page === 'calendar' || menuOpen || event.touches.length !== 1) return
      const touch = event.touches[0]
      const deltaX = touch.clientX - start.x
      const deltaY = Math.abs(touch.clientY - start.y)

      if (start.locked === null) {
        if (Math.abs(deltaX) < 7 && deltaY < 7) return
        if (deltaX > 0 && deltaX > deltaY * 1.15) {
          start.locked = 'horizontal'
        } else {
          start.locked = 'vertical'
          swipeStartRef.current = null
          return
        }
      }

      if (start.locked === 'horizontal') {
        if (event.cancelable) event.preventDefault()
        const viewportWidth = window.innerWidth || 360
        const clampedOffset = Math.max(0, Math.min(deltaX, viewportWidth))
        start.offset = clampedOffset
        setSwipeState({ offset: clampedOffset, dragging: true, completing: false, scrollY: start.scrollY })
      }
    }

    const onTouchEnd = () => {
      const start = swipeStartRef.current
      swipeStartRef.current = null
      if (!start || start.locked !== 'horizontal') return

      const currentOffset = start.offset || 0
      const viewportWidth = window.innerWidth || 360
      const threshold = Math.min(110, Math.max(68, viewportWidth * 0.24))

      if (currentOffset >= threshold) {
        setSwipeState({ offset: viewportWidth, dragging: false, completing: true, scrollY: start.scrollY })
        swipeTimerRef.current = window.setTimeout(() => {
          window.scrollTo(0, 0)
          setPage('calendar')
          setSwipeState({ offset: 0, dragging: false, completing: false, scrollY: 0 })
        }, 220)
      } else {
        setSwipeState({ offset: 0, dragging: false, completing: false, scrollY: 0 })
      }
    }

    element.addEventListener('touchstart', onTouchStart, { passive: true })
    element.addEventListener('touchmove', onTouchMove, { passive: false })
    element.addEventListener('touchend', onTouchEnd)
    element.addEventListener('touchcancel', onTouchEnd)
    return () => {
      element.removeEventListener('touchstart', onTouchStart)
      element.removeEventListener('touchmove', onTouchMove)
      element.removeEventListener('touchend', onTouchEnd)
      element.removeEventListener('touchcancel', onTouchEnd)
    }
  }, [menuOpen, page])

  const swipeActive = page !== 'calendar' && (swipeState.offset > 0 || swipeState.completing)
  const viewportWidth = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 360
  const swipeRatio = Math.min(1, swipeState.offset / viewportWidth)
  const underlayParallaxX = Math.round((swipeRatio - 1) * viewportWidth * 0.28)

  const workspaceStyle = swipeActive ? {
    position: 'fixed',
    top: `-${swipeState.scrollY || 0}px`,
    left: 0,
    right: 0,
    width: '100%',
    transform: `translate3d(${swipeState.offset}px, 0, 0)`,
    transition: swipeState.dragging ? 'none' : 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)',
    boxShadow: '-16px 0 40px rgba(0, 0, 0, 0.35)',
  } : undefined

  const underlayStyle = swipeActive ? {
    transform: `translate3d(${underlayParallaxX}px, 0, 0)`,
    transition: swipeState.dragging ? 'none' : 'transform 0.22s cubic-bezier(0.22, 1, 0.36, 1)',
    filter: `brightness(${0.72 + swipeRatio * 0.28})`,
  } : undefined

  const renderCalendarContent = () => <>
    <section className="toolbar"><div className="period-nav"><button className="today-button" onClick={goToday}>Hôm nay</button><button aria-label="Kỳ trước" onClick={() => move(-1)}><Icon name="chevronLeft"/></button><button aria-label="Kỳ sau" onClick={() => move(1)}><Icon name="chevronRight"/></button><h2>{periodLabel}</h2></div><div className="view-toggle" aria-label="Kiểu hiển thị"><button className={view === 'month' ? 'active' : ''} onClick={() => setView('month')}>Tháng</button><button className={view === 'week' ? 'active' : ''} onClick={() => setView('week')}>Tuần</button></div></section>
    <div className="schedule-layout"><section className="calendar-panel">{view === 'month' ? <MonthView cursor={cursor} events={events} selected={selected} onSelect={selectDate} showLunar={showLunar}/> : <WeekView cursor={cursor} events={events} selected={selected} onSelect={selectDate} showLunar={showLunar}/>}</section><EventDetails selected={selected} events={events} onAdd={() => setModalEvent(null)} onEdit={setModalEvent} onDelete={remove}/></div>
  </>

  return <div className={`app-shell ${sidebarCollapsed ? 'sidebar-collapsed' : ''} ${swipeActive ? 'swiping-back' : ''}`}>
    <aside className={`sidebar ${menuOpen ? 'open' : ''}`} aria-label="Điều hướng chính"><div className="brand brand-light"><span className="brand-mark"><img src="/system-logo.png" alt="" /></span><span className="brand-name">KMA Planner</span><button className="mobile-close" aria-label="Đóng menu" onClick={() => setMenuOpen(false)}><Icon name="close" /></button></div><button className="sidebar-collapse" type="button" aria-label={sidebarCollapsed ? 'Mở rộng thanh bên' : 'Thu gọn thanh bên'} aria-expanded={!sidebarCollapsed} onClick={() => setSidebarCollapsed((value) => !value)}><Icon name={sidebarCollapsed ? 'chevronRight' : 'chevronLeft'} size={16}/></button><nav><button aria-label="Lịch học" className={`nav-item ${page === 'calendar' ? 'active' : ''}`} aria-current={page === 'calendar' ? 'page' : undefined} onClick={() => openPage('calendar')}><Icon name="calendar"/><span className="nav-label">Lịch học</span></button><button aria-label="Xếp lịch học ảo" className={`nav-item ${page === 'virtual' ? 'active' : ''}`} aria-current={page === 'virtual' ? 'page' : undefined} onClick={() => openPage('virtual')}><Icon name="grid"/><span className="nav-label">Xếp lịch học ảo</span></button><button aria-label="Thêm lịch với AI" className={`nav-item ${page === 'ai' ? 'active' : ''}`} aria-current={page === 'ai' ? 'page' : undefined} onClick={() => openPage('ai')}><Icon name="sparkles"/><span className="nav-label">Thêm lịch với AI</span></button><button aria-label="Cài đặt" className={`nav-item ${page === 'settings' ? 'active' : ''}`} aria-current={page === 'settings' ? 'page' : undefined} onClick={() => openPage('settings')}><Icon name="settings"/><span className="nav-label">Cài đặt</span></button></nav><button className="profile" onClick={logout} aria-label={`Đăng xuất tài khoản ${user}`}> <span className="avatar">{user.slice(0, 2)}</span><span className="profile-copy"><strong>{user}</strong><small>{mode === 'qldt' ? 'Dữ liệu QLĐT' : 'Dữ liệu đã nhập'}</small></span><Icon name="logout"/></button></aside>
    {menuOpen && <button className="scrim" aria-label="Đóng menu" onClick={() => setMenuOpen(false)} />}
    {swipeActive && (
      <div className="workspace swipe-underlay" style={underlayStyle} aria-hidden="true">
        <header className="topbar">
          <button className="menu-button" tabIndex={-1}><Icon name="menu"/></button>
          <div><p className="eyebrow">THỜI KHOÁ BIỂU</p><h1>Lịch học của bạn</h1></div>
          <button className="ai-quick-button" type="button" tabIndex={-1}><Icon name="sparkles" size={19}/></button>
        </header>
        {renderCalendarContent()}
      </div>
    )}
    <main ref={workspaceRef} className="workspace" style={workspaceStyle}><header className="topbar"><button className="menu-button" aria-label="Mở menu" onClick={() => setMenuOpen(true)}><Icon name="menu"/></button><div><p className="eyebrow">{topbarEyebrow}</p><h1>{topbarTitle}</h1></div>{page === 'calendar' && <button className="ai-quick-button" type="button" aria-label="Thêm lịch với AI" title="Thêm lịch với AI" onClick={() => openPage('ai')}><Icon name="sparkles" size={19}/></button>}</header>
      {page === 'calendar'
        ? renderCalendarContent()
        : page === 'virtual'
          ? <Suspense fallback={<section className="virtual-panel" aria-busy="true"><p className="field-help">Đang tải xếp lịch học ảo…</p></section>}><VirtualSchedulePanel user={user} mode={mode} showLunar={showLunar} Icon={Icon} /></Suspense>
          : page === 'ai'
            ? <Suspense fallback={<section className="ai-panel" aria-busy="true"><p className="field-help">Đang tải trợ lý AI…</p></section>}><AiSchedulePanel events={events} onCommitEvents={saveBatch} onApplyScheduleUpdate={applyUpdate} onUpdateEvents={updateBatch} onDeleteEvents={deleteBatch} onOpenCalendarDate={openCalendarAtDate} onOpenVirtual={() => openPage('virtual')} Icon={Icon} /></Suspense>
            : <SettingsPanel user={user} mode={mode} theme={theme} showLunar={showLunar} onThemeChange={onThemeChange} onShowLunarChange={onShowLunarChange} notifications={notifications} events={events} onApplyScheduleUpdate={applyUpdate} onOpenVirtual={() => openPage('virtual')} onOpenCalendarDate={openCalendarAtDate} onBack={() => openPage('calendar')}/>}
    </main>
    {modalEvent !== undefined && <EventModal event={modalEvent} selected={selected} onClose={() => setModalEvent(undefined)} onSave={save}/>}
  </div>
}

export default function App() {
  const storage = globalThis.localStorage
  const [session, setSession] = useState(() => readStoredSession(storage))
  const [theme, setTheme] = useState(() => readThemeSetting(globalThis.localStorage))
  const [showLunar, setShowLunar] = useState(() => readShowLunarSetting(globalThis.localStorage))
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const resolved = applyThemeSetting(document.documentElement, theme, media.matches)
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#11151f' : '#f4f5f7')
    }
    apply()
    if (theme === 'system') media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [theme])
  const changeTheme = (value) => setTheme(saveThemeSetting(globalThis.localStorage, value))
  const changeShowLunar = (value) => setShowLunar(saveShowLunarSetting(globalThis.localStorage, value))
  const login = async (endpoint, body) => {
    const payload = await requestScheduleApi(endpoint, body)
    const persisted = writeStoredSession(storage, payload)
    setSession(persisted || payload)
  }
  const updateSessionEvents = (events) => setSession((current) => {
    if (!current) return current
    const next = { ...current, events }
    writeStoredSession(storage, next)
    return next
  })
  const logout = () => { clearStoredSession(storage); setSession(null) }
  return session ? <Schedule {...session} theme={theme} onThemeChange={changeTheme} showLunar={showLunar} onShowLunarChange={changeShowLunar} onEventsChange={updateSessionEvents} onLogout={logout}/> : <Login onLogin={login}/>
}
