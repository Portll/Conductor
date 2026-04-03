import { describe, expect, it } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as POSTPlan } from '@/app/api/plans/route.js'
import { POST as POSTProvision } from '@/app/api/plans/[id]/tasks/provision/route.js'
import { POST as POSTOpenSession } from '@/app/api/bifocal/sessions/open/route.js'
import { POST as POSTCloseSession } from '@/app/api/bifocal/sessions/close/route.js'
import { getTask } from '@/lib/db.js'

function makeRequest(method: string, url: string, body?: unknown): NextRequest {
  return new NextRequest(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  })
}

async function json(res: Response) {
  return { status: res.status, body: await res.json() }
}

async function createPlan(name = 'Service Boundary Plan') {
  const res = await POSTPlan(
    makeRequest('POST', 'http://localhost/api/plans', {
      name,
      working_dir: '/tmp/service-boundary',
    })
  )
  return (await res.json()) as { id: string }
}

describe('POST /api/plans/:id/tasks/provision', () => {
  it('provisions a nested task tree in one call', async () => {
    const plan = await createPlan()
    const res = await POSTProvision(
      makeRequest('POST', `http://localhost/api/plans/${plan.id}/tasks/provision`, {
        source: 'pinky',
        root_task: {
          goal: 'Implement feature',
          initial_state: { source: 'megablast' },
          subtasks: [
            { goal: 'Add API layer' },
            { goal: 'Add UI flow', depends_on_indices: [0] },
          ],
        },
      }),
      { params: Promise.resolve({ id: plan.id }) },
    )

    const { status, body } = await json(res)
    expect(status).toBe(201)
    expect(body.root_task_id).toBe('1')
    expect(body.created_count).toBe(3)
    expect(body.created_task_ids).toEqual(['1', '1.1', '1.2'])

    expect(getTask(plan.id, '1')?.goal).toBe('Implement feature')
    expect(getTask(plan.id, '1.2')?.depends_on).toEqual(['1.1'])
  })

  it('rejects a second root tree without parent_id', async () => {
    const plan = await createPlan()
    await POSTProvision(
      makeRequest('POST', `http://localhost/api/plans/${plan.id}/tasks/provision`, {
        root_task: { goal: 'Root task' },
      }),
      { params: Promise.resolve({ id: plan.id }) },
    )

    const res = await POSTProvision(
      makeRequest('POST', `http://localhost/api/plans/${plan.id}/tasks/provision`, {
        root_task: { goal: 'Another root task' },
      }),
      { params: Promise.resolve({ id: plan.id }) },
    )

    expect(res.status).toBe(400)
  })
})

describe('POST /api/bifocal/sessions/open', () => {
  it('opens a bifocal session for a plan', async () => {
    const plan = await createPlan()
    const res = await POSTOpenSession(
      makeRequest('POST', 'http://localhost/api/bifocal/sessions/open', {
        label: 'Investigate integration',
        plan_id: plan.id,
        user_id: 'tester',
      })
    )

    const { status, body } = await json(res)
    expect(status).toBe(201)
    expect(body.session_id).toBeTruthy()
    expect(body.plan_id).toBe(plan.id)
    expect(body.plan_stats).toMatchObject({ total_tasks: 0 })
  })

  it('rejects duplicate active sessions for the same user', async () => {
    await POSTOpenSession(
      makeRequest('POST', 'http://localhost/api/bifocal/sessions/open', {
        label: 'First',
        user_id: 'tester',
      })
    )

    const res = await POSTOpenSession(
      makeRequest('POST', 'http://localhost/api/bifocal/sessions/open', {
        label: 'Second',
        user_id: 'tester',
      })
    )

    expect(res.status).toBe(409)
  })
})

describe('POST /api/bifocal/sessions/close', () => {
  it('closes the active session and returns a receipt', async () => {
    const openRes = await POSTOpenSession(
      makeRequest('POST', 'http://localhost/api/bifocal/sessions/open', {
        label: 'Close me',
        user_id: 'tester',
      })
    )
    const openBody = (await openRes.json()) as { session_id: string }

    const res = await POSTCloseSession(
      makeRequest('POST', 'http://localhost/api/bifocal/sessions/close', {
        session_id: openBody.session_id,
        user_id: 'tester',
        reason: 'completed',
        overlook_names: ['clarity', 'rigor'],
        overlook_vector: [0.2, 0.6],
      })
    )

    const { status, body } = await json(res)
    expect(status).toBe(200)
    expect(body.session_id).toBe(openBody.session_id)
    expect(body.shodh_consolidated).toBe(false)
  })
})