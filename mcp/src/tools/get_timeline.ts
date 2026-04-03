import { getOverlookTimeline } from '../db.js'
import { GetTimelineSchema } from '../schema.js'

export async function get_timeline(args: unknown) {
  const input = GetTimelineSchema.parse(args)
  const userId = process.env.SHODH_USER_ID || 'claude-code'

  const snapshots = getOverlookTimeline(userId, input.limit, input.session_id)

  if (snapshots.length === 0) {
    return {
      count: 0,
      message: 'No overlook snapshots yet. Run /overwatch then snapshot_overlook to start tracking.',
    }
  }

  return {
    count: snapshots.length,
    snapshots: snapshots.map(s => ({
      id: s.id,
      session_id: s.session_id,
      timestamp: s.timestamp,
      paradigm: s.paradigm,
      dimensions: s.dimensions.map(d => ({
        name: d.name,
        cluster: d.cluster || undefined,
        raw: d.raw,
        ema: d.ema,
      })),
      spikes: s.spikes.length > 0 ? s.spikes : undefined,
    })),
  }
}
