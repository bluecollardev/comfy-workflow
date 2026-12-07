// Stack pod runs (Lucas, 2026-12-07: "stack the cards and group them so i don't have queue-canalv2-v020-1 - 20"): pods whose names differ only by a trailing -N are one stack. A name on its own stays a card.
export const runNameOf = (name) => String(name || '').replace(/-\d+$/, '')
export const isRun = (name) => /-\d+$/.test(String(name || ''))
/** [{ key, pod } | { key, stack: name, pods }] in the list's order, a stack where its first pod sat. Pods in a stack are ordered by their number. */
export function stackPods(list) {
  const by = new Map()
  for (const p of list) { const k = isRun(p.name) ? runNameOf(p.name) : `\0${p.id}`; if (!by.has(k)) by.set(k, []); by.get(k).push(p) }
  return [...by].map(([name, pods]) => (pods.length > 1 ? { key: `stack:${name}`, stack: name, pods: [...pods].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })) } : { key: pods[0].id, pod: pods[0] }))
}
