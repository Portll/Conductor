import { NextRequest } from 'next/server'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import {
  createBifocalSession,
  getActiveBifocalSession,
  getLastSeeds,
  getPlan,
  getTreeStats,
  type BifocalSession,
} from '@/lib/db'
import { err, ok, notFound, serverError } from '@/lib/api-utils'
import {
  getDefaultShodhUserId,
  isShodhConfigured,
  proactiveContext,
} from '@/lib/shodh-client'

const OpenSessionSchema = z.object({
  label: z.string().optional(),
  plan_id: z.string().optional(),
  user_id: z.string().optional(),
})

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const parsed = OpenSessionSchema.safeParse(body)
    if (!parsed.success) return err(parsed.error.message)

    const userId = parsed.data.user_id || getDefaultShodhUserId()
    const existing = getActiveBifocalSession(userId)
    if (existing) {
      return err(
        `Session already active: ${existing.id} (${existing.label || 'unlabeled'}). Close it first.`,
        409,
      )
    }

    const planId = parsed.data.plan_id ?? null
    if (planId && !getPlan(planId)) {
      return notFound('Plan')
    }

    const sessionId = nanoid()
    const now = new Date().toISOString()
    const session: BifocalSession = {
      id: sessionId,
      plan_id: planId,
      user_id: userId,
      status: 'active',
      label: parsed.data.label || null,
      started_at: now,
      ended_at: null,
      receipt_json: null,
    }
    createBifocalSession(session)

    const seeds = getLastSeeds(userId)

    let memorySummary = ''
    if (isShodhConfigured()) {
      const seedSummary = seeds.length > 0
        ? ` Focus areas: ${seeds.map((seed) => `${seed.dimension} (phi=${seed.phi.toFixed(1)})`).join(', ')}`
        : ''
      const context = await proactiveContext(
        `Starting session: ${parsed.data.label || '(unlabeled)'}.${seedSummary}`,
        userId,
      )
      const memoryCount = context.memories?.length ?? 0
      if (memoryCount > 0) {
        memorySummary = `Surfaced ${memoryCount} relevant memories from shodh.`
      }
    }

    const planStats = planId ? getTreeStats(planId) : undefined

    return ok({
      session_id: sessionId,
      plan_id: planId,
      label: parsed.data.label || null,
      started_at: now,
      seeds: seeds.length > 0 ? seeds : undefined,
      plan_stats: planStats,
      shodh: memorySummary || undefined,
    }, 201)
  } catch (e) {
    return serverError(e)
  }
}