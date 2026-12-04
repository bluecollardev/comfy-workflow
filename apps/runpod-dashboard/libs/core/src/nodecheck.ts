/**
 * A graph checked against the pod before it is queued (ADR-080 follow-up): every node type the API graph names must exist on the pod's ComfyUI
 * (GET /object_info), and every literal input must fit the input it lands in. This is the pod-side mismatch that is otherwise found only when ComfyUI
 * refuses the prompt: a pack that is missing or older in the image (a widget added in the newer pack shifts the saved values by one place, so a text
 * value such as `bicubic_neighbour_limit` lands in an INT input). Pure: no I/O here, runflows fetches `/object_info` and calls `check`.
 */

export type Severity = 'error' | 'warning'
export interface NodeIssue {
  severity: Severity
  kind: 'missing_type' | 'bad_value' | 'missing_input' | 'not_in_list'
  node_id: string; class_type: string; input?: string; value?: unknown; expected?: string
  text: string
}
type Spec = [unknown, Record<string, unknown>?]
interface Info { input?: { required?: Record<string, Spec>; optional?: Record<string, Spec> } }
export type ObjectInfo = Record<string, Info>

const isLink = (v: unknown) => Array.isArray(v) && v.length === 2 && (typeof v[0] === 'string' || typeof v[0] === 'number') && typeof v[1] === 'number'
const show = (v: unknown) => { const s = typeof v === 'string' ? `'${v}'` : JSON.stringify(v); return s.length > 60 ? `${s.slice(0, 57)}…` : s }
/** The options of a combo input: a list, or the newer ["COMBO", { options: [...] }] form; null when this input is not a combo. */
function options(spec: Spec): unknown[] | null {
  const t = spec?.[0]
  if (Array.isArray(t)) return t
  if (t === 'COMBO' && Array.isArray((spec[1] as { options?: unknown })?.options)) return (spec[1] as { options: unknown[] }).options
  return null
}
const PLAIN = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN'])

/** Why an input value does not fit its declared type, or '' when it does (or when the type is not one we can judge). */
function misfit(type: unknown, v: unknown): string {
  if (type === 'INT') return typeof v === 'number' ? (Number.isInteger(v) ? '' : 'a whole number') : typeof v === 'string' && /^-?\d+$/.test(v.trim()) ? '' : 'a whole number'
  if (type === 'FLOAT') return typeof v === 'number' ? (Number.isFinite(v) ? '' : 'a number') : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? '' : 'a number'
  if (type === 'BOOLEAN') return typeof v === 'boolean' || v === 'true' || v === 'false' ? '' : 'true or false'
  return ''
}

/** The issues of an API graph (node id -> { class_type, inputs }) against the pod's object_info. Errors are certain refusals; warnings are worth a line (a combo value the pod does not list). */
export function check(api: Record<string, unknown>, info: ObjectInfo): NodeIssue[] {
  const out: NodeIssue[] = []
  for (const [id, raw] of Object.entries(api)) {
    const n = raw as { class_type?: string; inputs?: Record<string, unknown> }
    const ct = n?.class_type; if (!ct) continue
    const def = info[ct]
    if (!def) { out.push({ severity: 'error', kind: 'missing_type', node_id: id, class_type: ct, text: `node ${id} is a ${ct}, which this pod's ComfyUI does not have` }); continue }
    const req = def.input?.required ?? {}, opt = def.input?.optional ?? {}, have = n.inputs ?? {}
    for (const [name, spec] of Object.entries({ ...req, ...opt })) {
      if (!(name in have)) {
        // a required widget with no value is refused by ComfyUI; a required LINK input left out is too, but only widgets are judged here (a link may come from the graph's own wiring)
        if (name in req && (options(spec) !== null || PLAIN.has(String(spec?.[0])))) out.push({ severity: 'error', kind: 'missing_input', node_id: id, class_type: ct, input: name, text: `node ${id} (${ct}) has no value for the input ${name}` })
        continue
      }
      const v = have[name]; if (isLink(v)) continue
      const opts = options(spec)
      if (opts) { if (opts.length && !opts.some((o) => o === v)) out.push({ severity: 'warning', kind: 'not_in_list', node_id: id, class_type: ct, input: name, value: v, text: `node ${id} (${ct}) input ${name} is ${show(v)}, which the pod does not list` }); continue }
      const bad = misfit(spec?.[0], v)
      if (bad) out.push({ severity: 'error', kind: 'bad_value', node_id: id, class_type: ct, input: name, value: v, expected: bad, text: `node ${id} (${ct}) input ${name} is ${show(v)}, but it must be ${bad}` })
    }
  }
  return out
}

/** The failure in words, or '' when nothing stops a run (warnings alone never do). The first error's node is named as `(node ID, TYPE)` so the failure record points at it. */
export function describe(issues: NodeIssue[]): string {
  const errs = issues.filter((i) => i.severity === 'error'); if (!errs.length) return ''
  const first = errs[0]
  const missing = [...new Set(errs.filter((i) => i.kind === 'missing_type').map((i) => i.class_type))]
  const shifted = errs.filter((i) => i.kind === 'bad_value')
  const lines = errs.slice(0, 8).map((i) => `  - ${i.text}`)
  const cause = [
    missing.length ? `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not installed on this pod: the pack is missing from the image, or it is an older version without ${missing.length === 1 ? 'that node' : 'those nodes'}.` : '',
    shifted.length ? 'A text value where a number is expected usually means the graph was saved with a NEWER version of the node pack than the pod has (an added widget shifts the saved values by one place).' : '',
  ].filter(Boolean).join(' ')
  return `The graph does not fit this pod's nodes (node ${first.node_id}, ${first.class_type}): ${errs.length} problem${errs.length === 1 ? '' : 's'} found before queueing it.\n${lines.join('\n')}${errs.length > 8 ? `\n  - and ${errs.length - 8} more` : ''}\n${cause} Put the matching pack version in the image (or the volume's custom_nodes), then run again. Not retried: the same graph would fail the same way.`
}
