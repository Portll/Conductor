import {
  countAllTasks,
  getTask,
  insertTask,
  nextChildId,
  runTransaction,
  touchPlan,
  type Task,
} from '@/lib/db'

export interface ProvisionTaskNode {
  goal: string
  initial_state?: Record<string, unknown>
  subtasks?: ProvisionTaskNode[]
  depends_on_indices?: number[]
  status?: 'active' | 'pending'
}

interface ProvisionTaskSpec {
  goal: string
  initial_state?: Record<string, unknown>
  depends_on?: string[]
  status: 'active' | 'pending'
}

export interface ProvisionBatch {
  rootTaskId: string
  sortedTaskIds: string[]
  taskSpecs: Record<string, ProvisionTaskSpec>
}

function compareTaskIds(a: string, b: string): number {
  const left = a.split('.').map(Number)
  const right = b.split('.').map(Number)
  if (left.length !== right.length) return left.length - right.length
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return 0
}

function resolveDependsOn(
  taskId: string,
  siblingIds: string[],
  indices: number[] | undefined,
): string[] | undefined {
  if (!indices || indices.length === 0) return undefined

  const resolved = indices.map((rawIndex) => {
    if (!Number.isInteger(rawIndex) || rawIndex < 0 || rawIndex >= siblingIds.length) {
      throw new Error(`Task "${taskId}" has invalid depends_on index ${rawIndex}`)
    }
    const depId = siblingIds[rawIndex]
    if (depId === taskId) {
      throw new Error(`Task "${taskId}" cannot depend on itself`)
    }
    return depId
  })

  return [...new Set(resolved)]
}

function walkTaskTree(
  node: ProvisionTaskNode,
  taskId: string,
  siblingIds: string[],
  taskSpecs: Record<string, ProvisionTaskSpec>,
): void {
  const dependsOn = resolveDependsOn(taskId, siblingIds, node.depends_on_indices)
  taskSpecs[taskId] = {
    goal: node.goal,
    initial_state: node.initial_state,
    depends_on: dependsOn,
    status: node.status ?? 'pending',
  }

  const children = node.subtasks ?? []
  const childIds = children.map((_, index) => `${taskId}.${index + 1}`)
  for (const [index, child] of children.entries()) {
    walkTaskTree(child, childIds[index], childIds, taskSpecs)
  }
}

export function buildProvisionBatch(
  planId: string,
  rootTask: ProvisionTaskNode,
  parentId?: string,
): ProvisionBatch {
  if (parentId) {
    if (!getTask(planId, parentId)) {
      throw new Error(`Parent task ${parentId} not found`)
    }
  } else if (countAllTasks(planId) > 0) {
    throw new Error('A root task already exists. Provide a parent_id to provision a subtree.')
  }

  if (rootTask.depends_on_indices && rootTask.depends_on_indices.length > 0) {
    throw new Error('root_task.depends_on_indices is not supported for bulk provisioning')
  }

  const rootTaskId = nextChildId(planId, parentId ?? null)
  const taskSpecs: Record<string, ProvisionTaskSpec> = {}
  walkTaskTree(rootTask, rootTaskId, [rootTaskId], taskSpecs)

  const sortedTaskIds = Object.keys(taskSpecs).sort(compareTaskIds)

  for (const taskId of sortedTaskIds) {
    const spec = taskSpecs[taskId]
    if (spec.status !== 'active' || !spec.depends_on || spec.depends_on.length === 0) continue
    for (const depId of spec.depends_on) {
      if (taskSpecs[depId]) {
        throw new Error(
          `Task "${taskId}" has status "active" but depends_on "${depId}" which is being created in the same batch`
        )
      }

      const existing = getTask(planId, depId)
      if (!existing || existing.status !== 'completed') {
        throw new Error(
          `Task "${taskId}" has status "active" but depends_on "${depId}" which is not completed`
        )
      }
    }
  }

  return { rootTaskId, sortedTaskIds, taskSpecs }
}

export function insertProvisionBatch(planId: string, batch: ProvisionBatch): void {
  const now = new Date().toISOString()

  runTransaction(() => {
    for (const taskId of batch.sortedTaskIds) {
      const spec = batch.taskSpecs[taskId]
      const task: Task = {
        id: taskId,
        plan_id: planId,
        goal: spec.goal,
        status: spec.status,
        result: null,
        abandon_reason: null,
        state: spec.initial_state ?? {},
        depends_on: spec.depends_on ?? null,
        locked_by: null,
        locked_at: null,
        requires_approval: false,
        approved_by: null,
        approved_at: null,
        created_by: 'agent',
        assigned_to: null,
        notes: null,
        created_at: now,
        updated_at: now,
      }
      insertTask(task)
    }
  })

  touchPlan(planId)
}