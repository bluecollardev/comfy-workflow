import { test } from 'node:test'
import assert from 'node:assert/strict'
import { rollLayers } from './rolllayers.js'

const l = (text, pod_id = 'a') => ({ text, pod_id, ts: '2026-12-05T10:56:38Z' })
const roll = (items) => rollLayers(items, (e) => e.text, (e) => e.pod_id)

test('rollLayers: a pull is one row per pod, other pods in between do not split it', () => {
  const out = roll([l('create container x'), l('310e13f6f623 Downloading'), l('[system] 1b3ef43c9944 Extracting'), l('hello', 'b'), l('310e13f6f623 Pull complete'), l('create container: still fetching image y'), l('start container')])
  assert.deepEqual(out.map((e) => (e.roll ? 'roll' : e.text)), ['create container x', 'roll', 'hello', 'start container'])
  assert.deepEqual([out[1].layers, out[1].done, out[1].items.length, out[1].step], [2, 1, 4, 'Pull complete'])
})

test('rollLayers: one lone line, and lines that only mention a step, are left as they are', () => {
  const items = [l('310e13f6f623 Downloading'), l('Downloading model rife.safetensors'), l('Extracting frames')]
  assert.deepEqual(roll(items), items)
})

test('rollLayers: a saved log line with its time and source', () => {
  assert.equal(roll([l('2026-12-05T10:56:38Z system 310e13f6f623 Downloading'), l('2026-12-05T10:56:39Z system 310e13f6f623 Extracting')])[0].layers, 1)
})
