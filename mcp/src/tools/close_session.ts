import { nanoid } from 'nanoid'
import {
  getActiveBifocalSession, closeBifocalSession,
  insertOverlookSnapshot, getSessionFirstSnapshot, getSessionLastSnapshot,
  storeSeeds, getTreeStats,
  type DimensionValue, type SessionSeed, type OverlookSnapshot,
} from '../db.js'
import { CloseSessionSchema } from '../schema.js'
import { endShodhSession, consolidateMemory, rememberBoundary, isShodhConfigured } from '../shodh-client.js'

export async function close_session(args: unknown) {
  const input = CloseSessionSchema.parse(args)
  const userId = process.env.SHODH_USER_ID || 'claude-code'

  // Find active session
  const session = getActiveBifocalSession(userId)
  if (!session) throw new Error('No active session. Use open_session first.')
  if (input.session_id && session.id !== input.session_id) {
    throw new Error(`Active session is ${session.id}, not ${input.session_id}`)
  }

  // 1. Store final overlook snapshot if provided
  if (input.overlook_vector && input.overlook_names) {
    if (input.overlook_vector.length !== input.overlook_names.length) {
      throw new Error('overlook_vector and overlook_names must have equal length')
    }
    const dims: DimensionValue[] = input.overlook_vector.map((v, i) => ({
      id: input.overlook_names![i],
      name: input.overlook_names![i],
      cluster: '',
      raw: v,
      ema: v,
    }))
    insertOverlookSnapshot({
      id: nanoid(),
      session_id: session.id,
      user_id: userId,
      timestamp: new Date().toISOString(),
      dimensions_json: JSON.stringify(dims),
      spikes_json: '[]',
      paradigm: null,
    })
  }

  // 2. Compute overlook delta
  const first = getSessionFirstSnapshot(session.id)
  const last = getSessionLastSnapshot(session.id)
  const delta = computeDelta(first, last)

  // 3. Compute seeds
  const seeds = computeSeeds(delta)
  if (seeds.length > 0) storeSeeds(session.id, seeds)

  // 4. Get task stats if plan linked
  let taskStats = { completed: 0, remaining: 0 }
  if (session.plan_id) {
    try {
      const stats = getTreeStats(session.plan_id)
      taskStats = { completed: stats.completed, remaining: stats.active + stats.pending }
    } catch { /* ok */ }
  }

  // 5. Consolidate shodh memory
  if (isShodhConfigured()) {
    await endShodhSession(input.reason)
    await consolidateMemory()
    await rememberBoundary(
      `Session boundary: ${session.label || '(unlabeled)'}. ` +
      `Tasks: ${taskStats.completed} done, ${taskStats.remaining} remaining. ` +
      `Seeds: ${seeds.map(s => s.dimension).join(', ') || 'none'}`
    )
  }

  // 6. Build receipt
  const receipt = {
    session_id: session.id,
    plan_id: session.plan_id,
    duration_secs: Math.round((Date.now() - new Date(session.started_at).getTime()) / 1000),
    tasks_completed: taskStats.completed,
    tasks_remaining: taskStats.remaining,
    overlook_delta: delta,
    next_session_seeds: seeds,
    shodh_consolidated: isShodhConfigured(),
  }

  closeBifocalSession(session.id, JSON.stringify(receipt))

  return receipt
}

interface OverlookDelta {
  top_movers: Array<{ dimension: string; start: number; end: number; delta: number }>
  top_phi: Array<{ dimension: string; current: number; achievable: number; phi: number }>
}

function computeDelta(first?: OverlookSnapshot, last?: OverlookSnapshot): OverlookDelta | null {
  if (!first || !last || first.id === last.id) return null

  const movers: OverlookDelta['top_movers'] = []
  for (let i = 0; i < first.dimensions.length && i < last.dimensions.length; i++) {
    const d = last.dimensions[i].raw - first.dimensions[i].raw
    if (Math.abs(d) > 0.01) {
      movers.push({ dimension: first.dimensions[i].name, start: first.dimensions[i].raw, end: last.dimensions[i].raw, delta: d })
    }
  }
  movers.sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))

  const phis: OverlookDelta['top_phi'] = last.dimensions.map(d => {
    const achievable = d.raw < 0.5 ? 0.7 : d.raw < 0.7 ? 0.85 : 0.95
    return { dimension: d.name, current: d.raw, achievable, phi: Math.max(0, achievable - d.raw) }
  })
  phis.sort((a, b) => b.phi - a.phi)

  return { top_movers: movers.slice(0, 5), top_phi: phis.slice(0, 5) }
}

function computeSeeds(delta: OverlookDelta | null): SessionSeed[] {
  if (!delta) return []
  return delta.top_phi
    .filter(p => p.phi > 0.05)
    .slice(0, 5)
    .map(p => ({
      dimension: p.dimension,
      phi: p.phi,
      hint: p.current < 0.3 ? `${p.dimension} critically low — foundational work needed`
        : p.current < 0.5 ? `${p.dimension} high potential — structural improvement`
        : `${p.dimension} refinable from ${Math.round(p.current * 100)}% toward ${Math.round(p.achievable * 100)}%`,
    }))
}
