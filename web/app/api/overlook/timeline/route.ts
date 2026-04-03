import { NextRequest } from 'next/server'
import { getDb } from '@/lib/db'

interface SnapshotRow {
  id: string
  session_id: string
  user_id: string
  timestamp: string
  dimensions_json: string
  spikes_json: string | null
  paradigm: string | null
}

export function GET(request: NextRequest) {
  const url = new URL(request.url)
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') ?? '20')))
  const sessionId = url.searchParams.get('session_id')

  const db = getDb()

  // Ensure table exists (MCP server creates it, but web may start first)
  db.exec(`
    CREATE TABLE IF NOT EXISTS overlook_snapshots (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      user_id TEXT NOT NULL DEFAULT 'claude-code',
      timestamp TEXT NOT NULL,
      dimensions_json TEXT NOT NULL,
      spikes_json TEXT,
      paradigm TEXT
    )
  `)

  let rows: SnapshotRow[]
  if (sessionId) {
    rows = db.prepare(
      'SELECT * FROM overlook_snapshots WHERE session_id = ? ORDER BY timestamp DESC LIMIT ?'
    ).all(sessionId, limit) as SnapshotRow[]
  } else {
    rows = db.prepare(
      'SELECT * FROM overlook_snapshots ORDER BY timestamp DESC LIMIT ?'
    ).all(limit) as SnapshotRow[]
  }

  const snapshots = rows.map(r => ({
    id: r.id,
    session_id: r.session_id,
    timestamp: r.timestamp,
    paradigm: r.paradigm,
    dimensions: JSON.parse(r.dimensions_json),
    spikes: r.spikes_json ? JSON.parse(r.spikes_json) : [],
  }))

  return Response.json({ count: snapshots.length, snapshots })
}
