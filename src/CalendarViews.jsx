import { addDays, dateKey, isLunarHighlight, lunarLabel, sameDay, startOfWeek, vietnameseLunarDate } from './calendarUtils.js'

export const DAY_NAMES = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']
export const MONTH_NAMES = ['Tháng 1', 'Tháng 2', 'Tháng 3', 'Tháng 4', 'Tháng 5', 'Tháng 6', 'Tháng 7', 'Tháng 8', 'Tháng 9', 'Tháng 10', 'Tháng 11', 'Tháng 12']

export function LunarStamp({ day, showLunar }) {
  const lunar = vietnameseLunarDate(day)
  const label = lunarLabel(day, { showLunar })
  return label ? <span className="lunar-date" title={`Âm lịch: ${lunar.day}/${lunar.month}/${lunar.year}`}>{label}</span> : null
}

export function MonthView({ cursor, events, selected, onSelect, showLunar }) {
  const start = new Date(cursor.getFullYear(), cursor.getMonth(), 1)
  const gridStart = addDays(start, -((start.getDay() + 6) % 7))
  const days = Array.from({ length: 42 }, (_, index) => addDays(gridStart, index))
  return (
    <div className="calendar-wrap">
      <div className="weekday-row">{DAY_NAMES.map((day) => <div key={day}>{day}</div>)}</div>
      <div className="month-grid">
        {days.map((day) => {
          const dayEvents = events.filter((event) => event.date === dateKey(day))
          const lunar = vietnameseLunarDate(day)
          return (
            <button
              aria-label={`${dateKey(day)}, âm lịch ${lunar.day}/${lunar.month}`}
              className={`day-cell ${day.getMonth() !== cursor.getMonth() ? 'outside' : ''} ${isLunarHighlight(day) ? 'lunar-highlight' : ''} ${sameDay(day, selected) ? 'selected' : ''}`}
              key={dateKey(day)}
              onClick={() => onSelect(day)}
            >
              <span className="date-heading">
                <span className={`day-number ${sameDay(day, new Date()) ? 'today' : ''}`}>{day.getDate()}</span>
                <LunarStamp day={day} showLunar={showLunar} />
              </span>
              <span className="events-stack">
                {dayEvents.slice(0, 2).map((event) => (
                  <span className={`event-pill ${event.color}`} key={event.id}>
                    <i />
                    {event.time ? `${event.time.split(' ')[0]} ` : ''}
                    {event.title}
                  </span>
                ))}
                {dayEvents.length > 2 && <span className="more-events">+{dayEvents.length - 2} lịch khác</span>}
              </span>
              {dayEvents.length > 0 && (
                <span className="mobile-dots">
                  {dayEvents.map((event) => <i className={event.color} key={event.id} />)}
                </span>
              )}
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function WeekView({ cursor, events, selected, onSelect, showLunar }) {
  const start = startOfWeek(cursor)
  return (
    <div className="week-view">
      {Array.from({ length: 7 }, (_, index) => addDays(start, index)).map((day) => {
        const dayEvents = events.filter((event) => event.date === dateKey(day))
        const selectedDay = sameDay(day, selected)
        return (
          <button
            aria-label={`${dateKey(day)}, ${dayEvents.length} sự kiện`}
            aria-current={selectedDay ? 'date' : undefined}
            className={`week-day ${isLunarHighlight(day) ? 'lunar-highlight' : ''} ${selectedDay ? 'selected' : ''}`}
            data-date={dateKey(day)}
            key={dateKey(day)}
            onClick={() => onSelect(day)}
          >
            <header>
              <span>{DAY_NAMES[(day.getDay() + 6) % 7]}</span>
              <strong className={sameDay(day, new Date()) ? 'today' : ''}>{day.getDate()}</strong>
              <LunarStamp day={day} showLunar={showLunar} />
            </header>
            <div className="week-events">
              {dayEvents.length
                ? dayEvents.map((event) => (
                    <span className={`week-event ${event.color}`} key={event.id}>
                      {event.time && <b>{event.time.split(' ')[0]}</b>}
                      <span className="week-event-title">{event.title}</span>
                      {event.room && <small>{event.room}</small>}
                    </span>
                  ))
                : <span className="empty-slot">Trống</span>}
            </div>
          </button>
        )
      })}
    </div>
  )
}
