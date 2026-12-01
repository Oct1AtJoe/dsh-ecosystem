import { test } from 'node:test'
import assert from 'node:assert'
import fs from 'node:fs'

const SRC = 'C:/dsh-ecosystem/plugins/kanye-pet/src/client/index.ts'
const src = fs.readFileSync(SRC, 'utf8')

test('Electron 分支同步返回真实 Notification（不再异步吞并返回假实例）', () => {
  assert.match(src, /return new \(RawNotification/, 'must synchronously return a real Notification instance')
  assert.ok(!src.includes('if (cfg.desktopPetEnabled === true) return'), 'old async swallow-and-return-fake branch must be gone')
  assert.match(src, /let petOn = false/, 'uses a synchronous config snapshot')
  assert.match(src, /refreshPetOn/, 'refreshes the petOn snapshot')
})

test('保留单一决策点 desktopPetEnabled 与 Tauri 桥分支', () => {
  assert.match(src, /__dshNotifyBridge/, 'Tauri bridge branch retained')
  assert.match(src, /desktopNotificationEnabled/, 'Tauri branch gates on desktopNotificationEnabled')
  assert.ok(src.includes('return { close(): void {} }'), 'suppress path returns a close-stub when pet is on')
})

test('shim effect 标签存在', () => {
  assert.ok(src.includes("'ui-kanye-pet: desktop notification shim'"))
})
