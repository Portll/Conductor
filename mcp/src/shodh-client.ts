// HTTP client for the shodh-memory API.
// Conductor talks to a running shodh-memory server for memory consolidation,
// context surfacing, and session boundary storage.

const SHODH_URL = process.env.SHODH_API_URL || 'http://127.0.0.1:3030'
const SHODH_KEY = process.env.SHODH_API_KEY || ''
const SHODH_USER = process.env.SHODH_USER_ID || 'claude-code'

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

export async function endShodhSession(reason: string) {
  return post<{ success: boolean }>('/api/sessions/end', {
    user_id: SHODH_USER,
    reason,
  }).catch(() => ({ success: false }))
}

export async function consolidateMemory() {
  return post<{ status?: string }>('/api/consolidate', {
    user_id: SHODH_USER,
    force: true,
  }).catch(() => ({ status: 'failed' }))
}

export async function proactiveContext(context: string) {
  return post<{ memories?: unknown[]; todos?: unknown[] }>('/api/proactive_context', {
    user_id: SHODH_USER,
    context,
    max_results: 5,
    auto_ingest: true,
  }).catch(() => ({ memories: [], todos: [] }))
}

export async function rememberBoundary(content: string) {
  return post<{ id?: string }>('/api/remember', {
    user_id: SHODH_USER,
    content,
    memory_type: 'Context',
    tags: ['conductor', 'session-boundary'],
  }).catch(() => ({ id: null }))
}

export function isShodhConfigured(): boolean {
  return SHODH_KEY.length > 0
}
