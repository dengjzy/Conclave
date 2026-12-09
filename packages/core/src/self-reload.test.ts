import { expect, it } from 'vitest'
import { decideSelfReload, isPendingRestart, markPendingRestart, resetPendingRestart, selfReloadInterval, selfReloadSupervised } from './self-reload'

const idle = { runningCommit: 'abc1234', diskCommit: 'def5678', supervised: true, activeSessions: 0, activeTerminals: 0 }

it('reloads only a supervised idle core whose build on disk differs', () => {
  expect(decideSelfReload(idle)).toEqual({ pendingRestart: true, exit: true })
})

it('never exits with a running agent session', () => {
  expect(decideSelfReload({ ...idle, activeSessions: 1 })).toEqual({ pendingRestart: true, exit: false })
})

it('never exits with a live user terminal', () => {
  expect(decideSelfReload({ ...idle, activeTerminals: 1 })).toEqual({ pendingRestart: true, exit: false })
})

it('only marks a different build when no supervisor would restart it', () => {
  expect(decideSelfReload({ ...idle, supervised: false })).toEqual({ pendingRestart: true, exit: false })
})

it('leaves a core alone while the build on disk is the one it runs', () => {
  expect(decideSelfReload({ ...idle, diskCommit: 'abc1234' })).toEqual({ pendingRestart: false, exit: false })
  expect(decideSelfReload({ ...idle, diskCommit: undefined })).toEqual({ pendingRestart: false, exit: false })
})

it('recognises a supervisor and an interval that can be turned off', () => {
  expect(selfReloadSupervised({ INVOCATION_ID: 'unit-run' })).toBe(true)
  expect(selfReloadSupervised({ CONCLAVE_SELF_RELOAD: '1' })).toBe(true)
  expect(selfReloadSupervised({})).toBe(false)
  expect(selfReloadInterval({})).toBe(300_000)
  expect(selfReloadInterval({ CONCLAVE_SELF_RELOAD_MS: '1000' })).toBe(1000)
  expect(selfReloadInterval({ CONCLAVE_SELF_RELOAD_MS: '0' })).toBe(0)
})

it('keeps the pending marker until the core restarts', () => {
  resetPendingRestart()
  expect(isPendingRestart()).toBe(false)
  markPendingRestart()
  expect(isPendingRestart()).toBe(true)
  resetPendingRestart()
})
