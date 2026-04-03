import { nanoid } from 'nanoid'
import { getActiveBifocalSession, insertOverlookSnapshot, type DimensionValue } from '../db.js'
import { SnapshotOverlookSchema } from '../schema.js'

export async function snapshot_overlook(args: unknown) {
  const input = SnapshotOverlookSchema.parse(args)
  const userId = process.env.SHODH_USER_ID || 'claude-code'

  if (input.dimensions.length !== input.names.length) {
    throw new Error('dimensions and names must have equal length')
  }

  const session = getActiveBifocalSession(userId)
  const sessionId = session?.id ?? 'no-session'

  const clusters = input.clusters ?? []
  const emaVals = input.ema ?? []

  const dims: DimensionValue[] = input.dimensions.map((raw, i) => ({
    id: input.names[i],
    name: input.names[i],
    cluster: clusters[i] ?? '',
    raw,
    ema: emaVals[i] ?? raw,
  }))

  const snapId = nanoid()

  insertOverlookSnapshot({
    id: snapId,
    session_id: sessionId,
    user_id: userId,
    timestamp: new Date().toISOString(),
    dimensions_json: JSON.stringify(dims),
    spikes_json: JSON.stringify(input.spikes ?? []),
    paradigm: input.paradigm ?? null,
  })

  return {
    snapshot_id: snapId,
    session_id: sessionId,
    dimension_count: input.dimensions.length,
    spikes: input.spikes?.length ?? 0,
    paradigm: input.paradigm ?? null,
  }
}
