import { test } from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'

const IDX = 'C:/dsh-ecosystem/plugins/kanye-pet/lib/index.mjs'
const PET = 'C:/dsh-ecosystem/plugins/kanye-pet/lib/assets/pet/pet.js'
const idx = fs.readFileSync(IDX, 'utf8')
const pet = fs.readFileSync(PET, 'utf8')

test('pet 窗口原生通知可点击跳转会话', () => {
  assert.ok(pet.includes('showDesktopToast'), 'has showDesktopToast')
  assert.ok(pet.includes('new Notification('), 'uses native Notification')
  assert.ok(pet.includes('silent: true'), 'silent')
  assert.ok(pet.includes('openSession(n.sessionId)'), 'click -> openSession')
  assert.ok(pet.includes('handleNotification(n);'), 'pollState -> handleNotification')
})

test('通知门控 + host 回退开关', () => {
  assert.ok(idx.includes('notificationsEnabled'), 'has notificationsEnabled')
  assert.ok(idx.includes('HOST_TOAST_FALLBACK'), 'has host fallback flag')
  assert.match(idx, /desktopPetEnabled !== false \|\| cfg\(\)\.desktopNotificationEnabled !== false/, 'either switch enables')
  assert.ok(idx.includes('if (notificationsEnabled()) {'), 'turn/end gate uses notificationsEnabled')
})
