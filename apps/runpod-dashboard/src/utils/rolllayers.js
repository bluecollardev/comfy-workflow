/** The image pull fills a log with one line per layer per step ("<layer> Downloading", "<layer> Extracting", thousands of them). For the screen those of one pod become one row; nothing is removed from the logs themselves. */
const LAYER = /^(?:\[\w+\]\s*)?(?:\S+Z\s+)?(?:system\s+)?([0-9a-f]{12}):? (Pulling fs layer|Waiting|Downloading|Verifying Checksum|Download complete|Extracting|Pull complete|Already exists)\b/
const FETCHING = /^(?:\[\w+\]\s*)?(?:\S+Z\s+)?(?:system\s+)?create container: still fetching image\b/
const DONE = new Set(['Pull complete', 'Already exists'])

/**
 * `items` in order, with each pod's run of layer lines as one `{ roll: true, key, pod, items, layers, done, step }` where the first of them was.
 * A run ends at the same pod's next other line; other pods' lines in between do not end it. A single line is left as it is.
 */
export function rollLayers(items, textOf, podOf = () => '') {
  const out = [], open = new Map()
  for (const item of items) {
    const pod = podOf(item) || '', text = String(textOf(item) ?? ''), m = LAYER.exec(text)
    if (!m && !FETCHING.test(text)) { open.delete(pod); out.push(item); continue }
    let r = open.get(pod)
    if (!r) { r = { roll: true, key: `${pod}|${item.ts || ''}|${text}`, pod, items: [], state: new Map(), step: '' }; open.set(pod, r); out.push(r) }
    r.items.push(item)
    if (m) { r.state.set(m[1], m[2]); r.step = m[2] }
  }
  return out.map((r) => {
    if (!r?.roll) return r
    if (r.items.length < 2) return r.items[0]
    const { state, ...rest } = r
    return { ...rest, layers: state.size, done: [...state.values()].filter((s) => DONE.has(s)).length }
  })
}
