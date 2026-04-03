import { NextRequest } from 'next/server'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import {
  closeBifocalSession,
  getActiveBifocalSession,
  getSessionFirstSnapshot,
  getSessionLastSnapshot,
  getTreeStats,
  insertOverlookSnapshot,
  storeSeeds,
  type OverlookSnapshot,
  type SessionSeed,
} from '@/lib/db'
import { err, ok, serverError } from '@/lib/api-utils'
import {
  consolidateMemory,
  endShodhSession,
  getDefaultShodhUserId,
  isShodhConfigured,
  rememberBoundary,
} from '@/lib/shodh-client'

const CloseSessionSchema = z.object({
  session_id: z.string().optional(),
  reason: z.string().default('completed'),
  overlook_vector: z.array(z.number()).optional(),
  overlook_names: z.array(z.string()).optional(),
  user_id: z.string().optional(),
})

interface OverlookDelta {
  top_movers: Array<{ dimension: string; start: number; end: number; delta: number }>
  top_phi: Array<{ dimension: string; current: number; achievable: number; phi: number }>
}

function computeDelta(first?: OverlookSnapshot, last?: OverlookSnapshot): OverlookDelta | null {
  if (!first || !last || first.id === last.id) return null

  const movers: OverlookDelta['top_movers'] = []
  for (let index = 0; index < first.dimensions.length && index < last.dimensions.length; index += 1) {
    const delta = last.dimensions[index].raw - first.dimensions[index].raw
    if (Math.abs(delta) > 0.01) {
      movers.push({
        dimension: first.dimensions[index].name,
        start: first.dimensions[index].raw,
        end: last.dimensions[index].raw,
        delta,
      })
    }
  }
  movers.sort((left, right) => Math.abs(right.delta) - Math.abs(left.delta))

  const phis = last.dimensions.map((dimension) => {
    const achievable = dimension.raw < 0.5 ? 0.7 : dimension.raw < 0.7 ? 0.85 : 0.95
    return {
      dimension: dimension.name,
      current: dimension.raw,
      achievable,
      phi: Math.max(0, achievable - dimension.raw),
    }
  })
  phis.sort((left, right) => right.phi - left.phi)

  return { top_movers: movers.slice(0, 5), top_phi: phis.slice(0, 5) }
}

function computeSeeds(delta: OverlookDelta | null): SessionSeed[] {
  if (!delta) return []
  return delta.top_phi
    .filter((item) => item.phi > 0.05)
    .slice(0, 5)
    .map((item) => ({
      dimension: item.dimension,
      phi: item.phi,
      hint: item.current < 0.3
        ? `${item.dimension} critically low — foundational work needed`
        : item.current < 0.5
          ? `${item.dimension} high potential — structural improvement`
          : `${item.dimension} refinable from ${Math.round(item.current * 100)}% toward ${Math.round(item.achievable * 100)}%`,
    }))
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const parsed = CloseSessionSchema.safeParse(body)
    if (!parsed.success) return err(parsed.error.message)

    const userId = parsed.data.user_id || getDefaultShodhUserId()
    const session = getActiveBifocalSession(userId)
    if (!session) {
      return err('No active session. Use open_session first.', 404)
    }
    if (parsed.data.session_id && session.id !== parsed.data.session_id) {
      return err(`Active session is ${session.id}, not ${parsed.data.session_id}`, 409)
    }

    const names = parsed.data.overlook_names
    const vector = parsed.data.overlook_vector
    if ((names && !vector) || (!names && vector)) {
      return err('overlook_vector and overlook_names must be provided together')
    }
    if (names && vector && names.length !== vector.length) {
      return err('overlook_vector and overlook_names must have equal length')
    }

    if (names && vector) {
      insertOverlookSnapshot({
        id: nanoid(),
        session_id: session.id,
        user_id: userId,
        timestamp: new Date().toISOString(),
        dimensions_json: JSON.stringify(
          vector.map((value, index) => ({
            id: names[index],
            name: names[index],
            cluster: '',
            raw: value,
            ema: value,
          }))
        ),
        spikes_json: '[]',
        paradigm: null,
      })
    }

    const delta = computeDelta(getSessionFirstSnapshot(session.id), getSessionLastSnapshot(session.id))
    const seeds = computeSeeds(delta)
    if (seeds.length > 0) {
      storeSeeds(session.id, seeds)
    }

    let taskStats = { completed: 0, remaining: 0 }
    if (session.plan_id) {
      try {
        const stats = getTreeStats(session.plan_id)
        taskStats = { completed: stats.completed, remaining: stats.active + stats.pending }
      } catch {
      }
    }

    if (isShodhConfigured()) {
      await endShodhSession(parsed.data.reason, userId)
      await consolidateMemory(userId)
      await rememberBoundary(
        `Session boundary: ${session.label || '(unlabeled)'}. ` +
          `Tasks: ${taskStats.completed} done, ${taskStats.remaining} remaining. ` +
          `Seeds: ${seeds.map((seed) => seed.dimension).join(', ') || 'none'}`,
        userId,
      )
    }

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
    return ok(receipt)
  } catch (e) {
    return serverError(e)
  }
}