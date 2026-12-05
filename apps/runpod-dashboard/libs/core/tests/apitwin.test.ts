import { describe, expect, it } from 'vitest'
import { isApiTwin } from '../src/runflows.js'

describe('isApiTwin', () => {
  it('api.json, x_api.json and x-api.json are API-format twins; a graph named like an api is not', () => {
    for (const p of ['r/archival-083/api.json', 'a/x_api.json', 'a/x-api.json', 'api.json']) expect(isApiTwin(p)).toBe(true)
    for (const p of ['r/archival-083/archival-083__qc72.json', 'a/capi.json', 'a/rapid.json', 'a/api.json.bak']) expect(isApiTwin(p)).toBe(false)
  })
})
