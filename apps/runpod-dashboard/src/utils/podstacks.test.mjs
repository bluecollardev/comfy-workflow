import test from 'node:test'
import assert from 'node:assert/strict'
import { runNameOf, stackPods } from './podstacks.js'

test('numbered runs of one name stack, ordered by number; a name on its own stays a card', () => {
  const p = (name) => ({ id: name, name })
  const r = stackPods([p('queue-canalv2-v020-10'), p('ComfyUI-Dev'), p('queue-canalv2-v020-2'), p('queue-canalv2-v020-archival-083-repair-v001-1')])
  assert.equal(runNameOf('queue-canalv2-v020-13'), 'queue-canalv2-v020')
  assert.deepEqual(r.map((x) => x.stack ?? x.pod.name), ['queue-canalv2-v020', 'ComfyUI-Dev', 'queue-canalv2-v020-archival-083-repair-v001-1'])
  assert.deepEqual(r[0].pods.map((x) => x.name), ['queue-canalv2-v020-2', 'queue-canalv2-v020-10'])
})

test('two pods with the same un-numbered name stay two cards', () => {
  assert.deepEqual(stackPods([{ id: 'a', name: 'ComfyUI-Dev' }, { id: 'b', name: 'ComfyUI-Dev' }]).map((x) => x.pod?.id), ['a', 'b'])
})
