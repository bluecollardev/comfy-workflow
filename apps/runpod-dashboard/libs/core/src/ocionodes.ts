/**
 * The two nodes of the OCIO pack the Manager reads by type: OCIORead (a frame window) and OCIOWrite (a DPX/EXR sequence or a video).
 * A versioned pack carries its own copies under a prefixed class name (CanalV2_v051_OCIORead, CanalV2_v051_OCIOWrite; a re-cut adds a letter,
 * CanalV2_v051a_...). Checked against the v050a graphs on the volume (2026-12-12): the widgets are the same and in the same order up to the ones the
 * Manager touches (reader: source 0, frame_mode 1, start_frame 5, end_frame 6; writer: container 3, auto_range 8, first_frame 9, last_frame 10,
 * start_number 11, source_start 12, output_folder 15, filename 16), so one test serves both names. A prefix other than CanalV2_vNNN is NOT accepted:
 * an unknown pack's node with the same tail could have another layout.
 */
export type OcioKind = 'OCIORead' | 'OCIOWrite'

const VERSIONED = /^CanalV2_v\d+[a-z]?_(OCIORead|OCIOWrite)$/

/** 'OCIORead' or 'OCIOWrite' for the plain class and for a CanalV2_vNNN[a]_ copy of it; null for any other type. */
export function ocioKind(type: unknown): OcioKind | null {
  if (type === 'OCIORead' || type === 'OCIOWrite') return type
  const m = typeof type === 'string' ? VERSIONED.exec(type) : null
  return m ? (m[1] as OcioKind) : null
}

/** True when `type` is the given OCIO node, plain or versioned. */
export const isOcio = (type: unknown, kind: OcioKind): boolean => ocioKind(type) === kind
