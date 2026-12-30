import assert from 'node:assert/strict'
import test from 'node:test'
import { clearStoredSession, readStoredSession, SESSION_STORAGE_KEY, writeStoredSession } from '../src/sessionStore.js'

function storage() {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  }
}

const session = {
  mode: 'qldt',
  user: 'AT000001',
  events: [{ id: 'one', date: '2026-09-30', title: 'Mật mã', code: 'AT101', time: '', room: '', teacher: '', color: 'blue' }],
}

test('persists and restores schedule session without credentials', () => {
  const store = storage()
  const saved = writeStoredSession(store, { ...session, password: 'must-not-be-stored' })
  assert.equal(saved.version, 1)
  assert.deepEqual(readStoredSession(store), saved)
  assert.equal(store.getItem(SESSION_STORAGE_KEY).includes('must-not-be-stored'), false)
  assert.equal(Object.hasOwn(readStoredSession(store), 'password'), false)
})

test('keeps edited events across reload and clears them on logout', () => {
  const store = storage()
  writeStoredSession(store, session)
  const restored = readStoredSession(store)
  restored.events.push({ id: 'two', date: '2026-10-01', title: 'Tự học', code: '', time: '', room: '', teacher: '', color: 'violet' })
  writeStoredSession(store, restored)
  assert.equal(readStoredSession(store).events.length, 2)
  clearStoredSession(store)
  assert.equal(readStoredSession(store), null)
})

test('rejects corrupt or structurally invalid stored sessions', () => {
  const store = storage()
  store.setItem(SESSION_STORAGE_KEY, '{bad json')
  assert.equal(readStoredSession(store), null)
  store.setItem(SESSION_STORAGE_KEY, JSON.stringify({ version: 1, mode: 'qldt', user: 'A', events: [{ date: 'bad', title: 'X' }] }))
  assert.equal(readStoredSession(store), null)
})

test('preserves extended palette colors imported from virtual schedule', () => {
  const store = storage()
  const saved = writeStoredSession(store, {
    mode: 'import',
    user: 'AT210153',
    events: [
      { id: 'v1', date: '2027-04-19', title: 'Đám mây', code: 'AT.TM6', time: '07:00 – 09:25', room: '502-TA1', teacher: '', color: 'emerald' },
      { id: 'v2', date: '2027-04-20', title: 'Giao thức', code: 'AT.AM2', time: '15:05 – 17:30', room: '302-TA1', teacher: '', color: 'orange' },
    ],
  })
  assert.equal(saved.events[0].color, 'emerald')
  assert.equal(saved.events[1].color, 'orange')
  assert.equal(readStoredSession(store).events[0].color, 'emerald')
})
