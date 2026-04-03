const SHODH_URL = process.env.SHODH_API_URL || 'http://127.0.0.1:3030'
const SHODH_KEY = process.env.SHODH_API_KEY || ''
const DEFAULT_SHODH_USER = process.env.SHODH_USER_ID || 'claude-code'

function resolveUserId(userId?: string): string {
  return userId || DEFAULT_SHODH_USER
}

async function post<T>(endpoint: string, body: Record<string, unknown>): Promise<T> {
  const resp = await fetch(`${SHODH_URL}${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-Key': SHODH_KEY,
    },
    body: JSON.stringify(body),
  })

  if (!resp.ok) {
    const text = await resp.text().catch(() => '')
    throw new Error(`shodh ${resp.status}: ${text}`)
  }
  return resp.json() as Promise<T>
}

export async function endShodhSession(reason: string, userId?: string) {
  return post<{ success: boolean }>('/api/sessions/end', {
    user_id: resolveUserId(userId),
    reason,
  }).catch(() => ({ success: false }))
}

export async function consolidateMemory(userId?: string) {
  return post<{ status?: string }>('/api/consolidate', {
    user_id: resolveUserId(userId),
    force: true,
  }).catch(() => ({ status: 'failed' }))
}

export async function proactiveContext(context: string, userId?: string) {
  return post<{ memories?: unknown[]; todos?: unknown[] }>('/api/proactive_context', {
    user_id: resolveUserId(userId),
    context,
    max_results: 5,
    auto_ingest: true,
  }).catch(() => ({ memories: [], todos: [] }))
}

export async function rememberBoundary(content: string, userId?: string) {
  return post<{ id?: string | null }>('/api/remember', {
    user_id: resolveUserId(userId),
    content,
    memory_type: 'Context',
    tags: ['conductor', 'session-boundary'],
  }).catch(() => ({ id: null }))
}

export function isShodhConfigured(): boolean {
  return SHODH_KEY.length > 0
}

export function getDefaultShodhUserId(): string {
  return DEFAULT_SHODH_USER
}