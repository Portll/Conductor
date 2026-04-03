import { nanoid } from 'nanoid'
import { createBifocalSession, getActiveBifocalSession, getLastSeeds, getTreeStats, type BifocalSession } from '../db.js'
import { OpenSessionSchema } from '../schema.js'
import { proactiveContext, isShodhConfigured } from '../shodh-client.js'
import { getOpenPlan } from '../session.js'

export async function open_session(args: unknown) {
  const input = OpenSessionSchema.parse(args)
  const userId = process.env.SHODH_USER_ID || 'claude-code'

  // Check for existing active session
  const existing = getActiveBifocalSession(userId)
  if (existing) {
    return {
      error: `Session already active: ${existing.id} (${existing.label || 'unlabeled'}). Close it first.`,
      session_id: existing.id,
    }
  }

  const sessionId = nanoid()
  const planId = input.plan_id || getOpenPlan() || null
  const now = new Date().toISOString()

  const session: BifocalSession = {
    id: sessionId,
    plan_id: planId,
    user_id: userId,
    status: 'active',
    label: input.label || null,
    started_at: now,
    ended_at: null,
    receipt_json: null,
  }

  createBifocalSession(session)

  // Load seeds from last completed session
  const seeds = getLastSeeds(userId)

  // Surface shodh context if configured
  let memorySummary = ''
  if (isShodhConfigured()) {
    const seedSummary = seeds.length > 0
      ? ` Focus areas: ${seeds.map(s => `${s.dimension} (phi=${s.phi.toFixed(1)})`).join(', ')}`
      : ''
    const ctx = await proactiveContext(`Starting session: ${input.label || '(unlabeled)'}.${seedSummary}`)
    const memCount = ctx.memories?.length ?? 0
    if (memCount > 0) memorySummary = `Surfaced ${memCount} relevant memories from shodh.`
  }

  // Get plan stats if linked
  let planStats = null
  if (planId) {
    try { planStats = getTreeStats(planId) } catch { /* plan may not exist */ }
  }

  return {
    session_id: sessionId,
    plan_id: planId,
    label: input.label || null,
    started_at: now,
    seeds: seeds.length > 0 ? seeds : undefined,
    plan_stats: planStats || undefined,
    shodh: memorySummary || undefined,
  }
}
