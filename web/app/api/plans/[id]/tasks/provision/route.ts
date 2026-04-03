import { NextRequest } from 'next/server'
import { z } from 'zod'
import { getPlan, getTreeStats } from '@/lib/db'
import { recordEvent } from '@/lib/event-log'
import { ok, err, notFound, serverError } from '@/lib/api-utils'
import { buildProvisionBatch, insertProvisionBatch, type ProvisionTaskNode } from '@/lib/task-provision'

const ProvisionTaskNodeSchema: z.ZodType<ProvisionTaskNode> = z.lazy(() =>
  z.object({
    goal: z.string().min(1),
    initial_state: z.record(z.unknown()).optional(),
    subtasks: z.array(ProvisionTaskNodeSchema).default([]),
    depends_on_indices: z.array(z.number().int().min(0)).default([]),
    status: z.enum(['active', 'pending']).optional(),
  })
)

const ProvisionRequestSchema = z.object({
  root_task: ProvisionTaskNodeSchema,
  parent_id: z.string().optional(),
  source: z.string().optional(),
})

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id: planId } = await params
    const plan = getPlan(planId)
    if (!plan) return notFound('Plan')

    const body = await req.json()
    const parsed = ProvisionRequestSchema.safeParse(body)
    if (!parsed.success) return err(parsed.error.message)

    const { root_task, parent_id, source } = parsed.data
    let batch
    try {
      batch = buildProvisionBatch(planId, root_task, parent_id)
    } catch (e) {
      return err(e instanceof Error ? e.message : String(e))
    }
    insertProvisionBatch(planId, batch)

    recordEvent({
      planId,
      taskId: batch.rootTaskId,
      eventType: 'tasks_provisioned',
      actor: 'agent',
      payload: {
        created_count: batch.sortedTaskIds.length,
        created_task_ids: batch.sortedTaskIds,
        parent_id: parent_id ?? null,
        source: source ?? 'service',
      },
    })

    return ok({
      plan_id: planId,
      root_task_id: batch.rootTaskId,
      created_count: batch.sortedTaskIds.length,
      created_task_ids: batch.sortedTaskIds,
      tree_stats: getTreeStats(planId),
    }, 201)
  } catch (e) {
    return serverError(e)
  }
}