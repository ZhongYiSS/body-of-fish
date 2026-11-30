import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decideLookHold } from './look-hold.ts'

const base = { elapsed: 8_000, busy: false, sawVoice: false, quietFor: 0, maxMs: 60_000, graceMs: 1_500 }

test('没开过麦：到点就投，不白等宽限', () => {
  assert.equal(decideLookHold({ ...base }), 'flush')
})

test('他正在录音：续命，等到点也先别投', () => {
  assert.equal(decideLookHold({ ...base, elapsed: 12_000, busy: true, sawVoice: true }), 'wait')
})

test('录音超过硬上限：不再等，投', () => {
  assert.equal(decideLookHold({ ...base, elapsed: 60_000, busy: true, sawVoice: true }), 'flush')
})

test('刚静下来：再宽限一下等 ASR 出字', () => {
  assert.equal(decideLookHold({ ...base, elapsed: 12_000, sawVoice: true, quietFor: 400 }), 'wait')
})

test('静够宽限：投', () => {
  assert.equal(decideLookHold({ ...base, elapsed: 12_000, sawVoice: true, quietFor: 1_600 }), 'flush')
})

test('开过麦但已经到硬上限：投', () => {
  assert.equal(decideLookHold({ ...base, elapsed: 60_000, sawVoice: true, quietFor: 100 }), 'flush')
})
