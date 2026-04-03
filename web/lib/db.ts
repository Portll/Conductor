import Database from 'better-sqlite3'
import { mkdirSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { runMigrations } from './migrate'

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PlanRow {
  id: string
  name: string
  description: string | null
  status: 'active' | 'archived'
  working_dir: string
  focus_task_id: string | null
  created_at: string
  updated_at: string
}

export interface Task {
  id: string
  plan_id: string
  goal: string
  status: 'active' | 'pending' | 'completed' | 'abandoned'
  result: string | null
  abandon_reason: string | null
  state: Record<string, unknown>
  depends_on: string[] | null
  locked_by: string | null
  locked_at: string | null
  requires_approval: boolean
  approved_by: string | null
  approved_at: string | null
  created_by: 'human' | 'agent'
  assigned_to: 'human' | 'agent' | null
  notes: string | null
  created_at: string
  updated_at: string
}

export interface TreeStats {
  total_tasks: number
  active: number
  completed: number
  pending: number
  abandoned: number
}

export interface TreeNode extends Task {
  children: TreeNode[]
}

export interface AgentSession {
  id: string
  plan_id: string
  root_task_id: string
  nickname: string
  status: 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
  autonomy_level: 'full' | 'approve_decompositions' | 'approve_steps' | 'manual'
  model: string
  input_tokens: number
  output_tokens: number
  total_cost: number
  error: string | null
  started_at: string
  ended_at: string | null
}

export interface Event {
  id: string
  plan_id: string
  task_id: string
  event_type: string
  actor: 'human' | 'agent'
  session_id: string | null
  payload: Record<string, unknown>
  created_at: string
}

export interface TranscriptMessage {
  id: string
  session_id: string
  plan_id: string
  role: 'user' | 'assistant'
  content: unknown[]
  turn_index: number
  created_at: string
}

export interface BifocalSession {
  id: string
  plan_id: string | null
  user_id: string
  status: 'active' | 'completed'
  label: string | null
  started_at: string
  ended_at: string | null
  receipt_json: string | null
}

export interface DimensionValue {
  id: string
  name: string
  cluster: string
  raw: number
  ema: number
}

export interface OverlookSnapshot {
  id: string
  session_id: string
  user_id: string
  timestamp: string
  dimensions: DimensionValue[]
  spikes: string[]
  paradigm: string | null
}

export interface SessionSeed {
  dimension: string
  phi: number
  hint: string
}

// ─── DB singleton ─────────────────────────────────────────────────────────────

function getDbPath(): string {
  const envPath = process.env.CONDUCTOR_DB
  if (envPath) return envPath
  return join(homedir(), '.conductor', 'tasks.db')
}

let _db: ReturnType<typeof Database> | null = null

export function getDb(): ReturnType<typeof Database> {
  if (!_db) {
    const dbPath = getDbPath()
    if (dbPath !== ':memory:') {
      mkdirSync(join(dbPath, '..'), { recursive: true })
    }
    _db = new Database(dbPath)
    _db.pragma('journal_mode = WAL')
    _db.pragma('foreign_keys = ON')
    runMigrations(_db)
    _db.exec(`
      CREATE TABLE IF NOT EXISTS bifocal_sessions (
        id TEXT PRIMARY KEY,
        plan_id TEXT REFERENCES plans(id),
        user_id TEXT NOT NULL DEFAULT 'claude-code',
        status TEXT NOT NULL DEFAULT 'active',
        label TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        receipt_json TEXT
      );

      CREATE TABLE IF NOT EXISTS overlook_snapshots (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        user_id TEXT NOT NULL DEFAULT 'claude-code',
        timestamp TEXT NOT NULL,
        dimensions_json TEXT NOT NULL,
        spikes_json TEXT,
        paradigm TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_overlook_time ON overlook_snapshots(user_id, timestamp);
      CREATE INDEX IF NOT EXISTS idx_overlook_session ON overlook_snapshots(session_id);

      CREATE TABLE IF NOT EXISTS session_seeds (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        dimension TEXT NOT NULL,
        phi REAL NOT NULL,
        hint TEXT NOT NULL
      );
    `)
  }
  return _db
}

/** Reset the singleton — used in tests to get a fresh connection after clearAllData */
export function resetDb(): void {
  _db = null
}

// ─── Serialization helpers ────────────────────────────────────────────────────

function deserializeTask(row: Record<string, unknown>): Task {
  return {
    ...row,
    state: JSON.parse(row.state as string),
    depends_on: row.depends_on ? JSON.parse(row.depends_on as string) : null,
    requires_approval: Boolean(row.requires_approval),
  } as Task
}

// ─── Plans ────────────────────────────────────────────────────────────────────

export function listPlans(status: 'active' | 'archived' | 'all' = 'active'): PlanRow[] {
  const db = getDb()
  if (status === 'all') {
    return db.prepare('SELECT * FROM plans ORDER BY updated_at DESC').all() as PlanRow[]
  }
  return db.prepare('SELECT * FROM plans WHERE status = ? ORDER BY updated_at DESC').all(status) as PlanRow[]
}

export function getPlan(id: string): PlanRow | undefined {
  const db = getDb()
  return db.prepare('SELECT * FROM plans WHERE id = ?').get(id) as PlanRow | undefined
}

export function insertPlan(plan: PlanRow): void {
  const db = getDb()
  db.prepare(`
    INSERT INTO plans (id, name, description, status, working_dir, focus_task_id, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(plan.id, plan.name, plan.description, plan.status, plan.working_dir, plan.focus_task_id, plan.created_at, plan.updated_at)
}

export function updatePlan(id: string, fields: Partial<Omit<PlanRow, 'id'>>): void {
  const db = getDb()
  const entries = Object.entries(fields)
  if (entries.length === 0) return
  const setClauses = entries.map(([k]) => `${k} = ?`).join(', ')
  db.prepare(`UPDATE plans SET ${setClauses} WHERE id = ?`).run(...entries.map(([, v]) => v), id)
}

export function touchPlan(id: string): void {
  updatePlan(id, { updated_at: new Date().toISOString() })
}

// ─── Tasks ────────────────────────────────────────────────────────────────────

export function getTask(planId: string, taskId: string): Task | undefined {
  const db = getDb()
  const row = db.prepare('SELECT * FROM tasks WHERE id = ? AND plan_id = ?').get(taskId, planId) as Record<string, unknown> | undefined
  return row ? deserializeTask(row) : undefined
}

export function getChildren(planId: string, parentId: string): Task[] {
  const db = getDb()
  const prefix = parentId === '' ? '' : `${parentId}.`
  const pattern = `${prefix}%`
  const parentDepth = parentId === '' ? 0 : parentId.split('.').length
  const rows = db.prepare('SELECT * FROM tasks WHERE plan_id = ? AND id LIKE ?').all(planId, pattern) as Record<string, unknown>[]
  return rows
    .filter((r) => (r.id as string).split('.').length === parentDepth + 1)
    .map(deserializeTask)
}

export function getSiblings(planId: string, taskId: string): Task[] {
  const db = getDb()
  const parts = taskId.split('.')
  const parentId = parts.length === 1 ? null : parts.slice(0, -1).join('.')
  let rows: Record<string, unknown>[]
  if (!parentId) {
    rows = db.prepare("SELECT * FROM tasks WHERE plan_id = ? AND id NOT LIKE '%.%' AND id != ?").all(planId, taskId) as Record<string, unknown>[]
  } else {
    rows = db.prepare("SELECT * FROM tasks WHERE plan_id = ? AND id LIKE ? AND id NOT LIKE ? AND id != ?")
      .all(planId, `${parentId}.%`, `${parentId}.%.%`, taskId) as Record<string, unknown>[]
  }
  return rows.map(deserializeTask)
}

export function getTreeStats(planId: string): TreeStats {
  const db = getDb()
  const rows = db.prepare('SELECT status, COUNT(*) as count FROM tasks WHERE plan_id = ? GROUP BY status').all(planId) as { status: string; count: number }[]
  const map: Record<string, number> = {}
  for (const row of rows) map[row.status] = row.count
  return {
    total_tasks: Object.values(map).reduce((a, b) => a + b, 0),
    active: map['active'] ?? 0,
    completed: map['completed'] ?? 0,
    pending: map['pending'] ?? 0,
    abandoned: map['abandoned'] ?? 0,
  }
}

export function runTransaction<T>(fn: () => T): T {
  const db = getDb()
  return db.transaction(fn)()
}

export function nextChildId(planId: string, parentId: string | null): string {
  const db = getDb()
  if (!parentId) {
    const row = db.prepare("SELECT COUNT(*) as count FROM tasks WHERE plan_id = ? AND id NOT LIKE '%.%'").get(planId) as { count: number }
    return String(row.count + 1)
  }
  const row = db.prepare('SELECT COUNT(*) as count FROM tasks WHERE plan_id = ? AND id LIKE ? AND id NOT LIKE ?')
    .get(planId, `${parentId}.%`, `${parentId}.%.%`) as { count: number }
  return `${parentId}.${row.count + 1}`
}

export function countAllTasks(planId: string): number {
  const db = getDb()
  const row = db.prepare('SELECT COUNT(*) as count FROM tasks WHERE plan_id = ?').get(planId) as { count: number }
  return row.count
}

export function insertTask(task: Omit<Task, 'locked_by' | 'locked_at' | 'requires_approval' | 'approved_by' | 'approved_at' | 'created_by' | 'assigned_to' | 'notes'> & Partial<Pick<Task, 'locked_by' | 'locked_at' | 'requires_approval' | 'approved_by' | 'approved_at' | 'created_by' | 'assigned_to' | 'notes'>>): void {
  const db = getDb()
  db.prepare(`
    INSERT INTO tasks (
      id, plan_id, goal, status, result, abandon_reason,
      state, depends_on, locked_by, locked_at, requires_approval,
      approved_by, approved_at, created_by, assigned_to, notes,
      created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      ?, ?
    )
  `).run(
    task.id,
    task.plan_id,
    task.goal,
    task.status,
    task.result ?? null,
    task.abandon_reason ?? null,
    JSON.stringify(task.state),
    task.depends_on ? JSON.stringify(task.depends_on) : null,
    task.locked_by ?? null,
    task.locked_at ?? null,
    task.requires_approval ? 1 : 0,
    task.approved_by ?? null,
    task.approved_at ?? null,
    task.created_by ?? 'human',
    task.assigned_to ?? null,
    task.notes ?? null,
    task.created_at,
    task.updated_at,
  )
}

export function updateTask(planId: string, taskId: string, fields: Partial<Task>): void {
  const db = getDb()
  const serialized: Record<string, unknown> = { ...fields }
  if ('state' in fields) serialized['state'] = JSON.stringify(fields.state)
  if ('depends_on' in fields) serialized['depends_on'] = fields.depends_on ? JSON.stringify(fields.depends_on) : null
  if ('requires_approval' in fields) serialized['requires_approval'] = fields.requires_approval ? 1 : 0
  const entries = Object.entries(serialized)
  if (entries.length === 0) return
  const setClauses = entries.map(([k]) => `${k} = ?`).join(', ')
  db.prepare(`UPDATE tasks SET ${setClauses} WHERE id = ? AND plan_id = ?`).run(...entries.map(([, v]) => v), taskId, planId)
}

// ─── UI-specific task operations ──────────────────────────────────────────────

/**
 * Returns all tasks for a plan as a nested tree structure.
 * Root tasks are tasks whose ID has no dots (e.g. "1").
 */
export function getFullTree(planId: string): TreeNode[] {
  const db = getDb()
  const rows = db.prepare('SELECT * FROM tasks WHERE plan_id = ? ORDER BY id').all(planId) as Record<string, unknown>[]
  const tasks = rows.map(deserializeTask)

  const byId = new Map<string, TreeNode>()
  for (const t of tasks) byId.set(t.id, { ...t, children: [] })

  const roots: TreeNode[] = []
  for (const node of byId.values()) {
    const parts = node.id.split('.')
    if (parts.length === 1) {
      roots.push(node)
    } else {
      const parentId = parts.slice(0, -1).join('.')
      const parent = byId.get(parentId)
      if (parent) parent.children.push(node)
    }
  }
  return roots
}

/**
 * Deletes a task and all its descendants (LIKE prefix query).
 */
export function deleteTaskTree(planId: string, taskId: string): void {
  const db = getDb()
  db.prepare("DELETE FROM tasks WHERE plan_id = ? AND (id = ? OR id LIKE ?)").run(planId, taskId, `${taskId}.%`)
}

export function deletePlan(id: string): void {
  const db = getDb()
  // Delete in dependency order: events and sessions reference the plan via FK
  db.prepare('DELETE FROM events WHERE plan_id = ?').run(id)
  db.prepare('DELETE FROM agent_sessions WHERE plan_id = ?').run(id)
  db.prepare('DELETE FROM tasks WHERE plan_id = ?').run(id)
  db.prepare('DELETE FROM plans WHERE id = ?').run(id)
}

/**
 * Acquires write locks on a task and all its descendants for the given session.
 */
export function lockSubtree(sessionId: string, planId: string, rootTaskId: string): void {
  const db = getDb()
  const now = new Date().toISOString()
  db.prepare("UPDATE tasks SET locked_by = ?, locked_at = ? WHERE plan_id = ? AND (id = ? OR id LIKE ?)")
    .run(sessionId, now, planId, rootTaskId, `${rootTaskId}.%`)
}

/**
 * Releases write locks held by the given session.
 */
export function unlockSubtree(sessionId: string, planId: string): void {
  const db = getDb()
  db.prepare("UPDATE tasks SET locked_by = NULL, locked_at = NULL WHERE plan_id = ? AND locked_by = ?")
    .run(planId, sessionId)
}

// ─── Agent sessions ───────────────────────────────────────────────────────────

export function createSession(session: Omit<AgentSession, 'input_tokens' | 'output_tokens' | 'total_cost' | 'error' | 'ended_at'> & Partial<Pick<AgentSession, 'input_tokens' | 'output_tokens' | 'total_cost' | 'error' | 'ended_at'>>): void {
  const db = getDb()
  db.prepare(`
    INSERT INTO agent_sessions (id, plan_id, root_task_id, nickname, status, autonomy_level, model, input_tokens, output_tokens, total_cost, error, started_at, ended_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    session.id,
    session.plan_id,
    session.root_task_id,
    session.nickname ?? '',
    session.status,
    session.autonomy_level,
    session.model,
    session.input_tokens ?? 0,
    session.output_tokens ?? 0,
    session.total_cost ?? 0,
    session.error ?? null,
    session.started_at,
    session.ended_at ?? null,
  )
}

export function updateSession(id: string, fields: Partial<AgentSession>): void {
  const db = getDb()
  const entries = Object.entries(fields)
  if (entries.length === 0) return
  const setClauses = entries.map(([k]) => `${k} = ?`).join(', ')
  db.prepare(`UPDATE agent_sessions SET ${setClauses} WHERE id = ?`).run(...entries.map(([, v]) => v), id)
}

export function getActiveSession(planId: string): AgentSession | undefined {
  const db = getDb()
  return db.prepare("SELECT * FROM agent_sessions WHERE plan_id = ? AND status IN ('running', 'paused') ORDER BY started_at DESC LIMIT 1")
    .get(planId) as AgentSession | undefined
}

export function getSession(id: string): AgentSession | undefined {
  const db = getDb()
  return db.prepare('SELECT * FROM agent_sessions WHERE id = ?').get(id) as AgentSession | undefined
}

export function getAllActiveSessions(): AgentSession[] {
  const db = getDb()
  return db.prepare("SELECT * FROM agent_sessions WHERE status IN ('running', 'paused') ORDER BY started_at DESC").all() as AgentSession[]
}

export function createBifocalSession(session: BifocalSession): void {
  const db = getDb()
  db.prepare(`
    INSERT INTO bifocal_sessions (id, plan_id, user_id, status, label, started_at, ended_at, receipt_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    session.id,
    session.plan_id,
    session.user_id,
    session.status,
    session.label,
    session.started_at,
    session.ended_at,
    session.receipt_json,
  )
}

export function getActiveBifocalSession(userId: string): BifocalSession | undefined {
  const db = getDb()
  return db.prepare(
    "SELECT * FROM bifocal_sessions WHERE user_id = ? AND status = 'active' ORDER BY started_at DESC LIMIT 1"
  ).get(userId) as BifocalSession | undefined
}

export function closeBifocalSession(sessionId: string, receiptJson: string): void {
  const db = getDb()
  db.prepare(
    "UPDATE bifocal_sessions SET status = 'completed', ended_at = ?, receipt_json = ? WHERE id = ?"
  ).run(new Date().toISOString(), receiptJson, sessionId)
}

export function insertOverlookSnapshot(snap: {
  id: string
  session_id: string
  user_id: string
  timestamp: string
  dimensions_json: string
  spikes_json: string
  paradigm: string | null
}): void {
  const db = getDb()
  db.prepare(`
    INSERT INTO overlook_snapshots (id, session_id, user_id, timestamp, dimensions_json, spikes_json, paradigm)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    snap.id,
    snap.session_id,
    snap.user_id,
    snap.timestamp,
    snap.dimensions_json,
    snap.spikes_json,
    snap.paradigm,
  )
}

export function getSessionFirstSnapshot(sessionId: string): OverlookSnapshot | undefined {
  const db = getDb()
  const row = db.prepare(
    'SELECT * FROM overlook_snapshots WHERE session_id = ? ORDER BY timestamp ASC LIMIT 1'
  ).get(sessionId) as {
    id: string
    session_id: string
    user_id: string
    timestamp: string
    dimensions_json: string
    spikes_json: string | null
    paradigm: string | null
  } | undefined
  if (!row) return undefined
  return {
    ...row,
    dimensions: JSON.parse(row.dimensions_json) as DimensionValue[],
    spikes: JSON.parse(row.spikes_json || '[]') as string[],
  }
}

export function getSessionLastSnapshot(sessionId: string): OverlookSnapshot | undefined {
  const db = getDb()
  const row = db.prepare(
    'SELECT * FROM overlook_snapshots WHERE session_id = ? ORDER BY timestamp DESC LIMIT 1'
  ).get(sessionId) as {
    id: string
    session_id: string
    user_id: string
    timestamp: string
    dimensions_json: string
    spikes_json: string | null
    paradigm: string | null
  } | undefined
  if (!row) return undefined
  return {
    ...row,
    dimensions: JSON.parse(row.dimensions_json) as DimensionValue[],
    spikes: JSON.parse(row.spikes_json || '[]') as string[],
  }
}

export function storeSeeds(sessionId: string, seeds: SessionSeed[]): void {
  const db = getDb()
  const stmt = db.prepare('INSERT INTO session_seeds (session_id, dimension, phi, hint) VALUES (?, ?, ?, ?)')
  for (const seed of seeds) {
    stmt.run(sessionId, seed.dimension, seed.phi, seed.hint)
  }
}

export function getLastSeeds(userId: string): SessionSeed[] {
  const db = getDb()
  return db.prepare(`
    SELECT ss.dimension, ss.phi, ss.hint
    FROM session_seeds ss
    JOIN bifocal_sessions bs ON ss.session_id = bs.id
    WHERE bs.user_id = ? AND bs.status = 'completed'
    ORDER BY bs.ended_at DESC LIMIT 5
  `).all(userId) as SessionSeed[]
}

// ─── Event log ────────────────────────────────────────────────────────────────

export function insertEvent(event: Omit<Event, 'created_at'> & { created_at?: string }): void {
  const db = getDb()
  db.prepare(`
    INSERT INTO events (id, plan_id, task_id, event_type, actor, session_id, payload, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    event.id,
    event.plan_id,
    event.task_id,
    event.event_type,
    event.actor,
    event.session_id ?? null,
    JSON.stringify(event.payload),
    event.created_at ?? new Date().toISOString(),
  )
}

export function getEvents(planId: string, taskId?: string, limit?: number): Event[] {
  const db = getDb()
  let rows: Record<string, unknown>[]
  const limitClause = limit && limit > 0 ? ` LIMIT ${Math.floor(limit)}` : ''
  if (taskId) {
    rows = db.prepare(`SELECT * FROM events WHERE plan_id = ? AND task_id = ? ORDER BY created_at DESC${limitClause}`).all(planId, taskId) as Record<string, unknown>[]
  } else {
    rows = db.prepare(`SELECT * FROM events WHERE plan_id = ? ORDER BY created_at DESC${limitClause}`).all(planId) as Record<string, unknown>[]
  }
  return rows.map((r) => ({ ...r, payload: JSON.parse(r.payload as string) } as Event))
}

// ─── Transcript messages ──────────────────────────────────────────────────────

export function insertTranscriptMessage(msg: Omit<TranscriptMessage, 'created_at'> & { created_at?: string }): void {
  const db = getDb()
  db.prepare(`
    INSERT INTO transcript_messages (id, session_id, plan_id, role, content, turn_index, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    msg.id,
    msg.session_id,
    msg.plan_id,
    msg.role,
    JSON.stringify(msg.content),
    msg.turn_index,
    msg.created_at ?? new Date().toISOString(),
  )
}

export function getTranscriptMessages(sessionId: string): TranscriptMessage[] {
  const db = getDb()
  const rows = db.prepare('SELECT * FROM transcript_messages WHERE session_id = ? ORDER BY turn_index ASC').all(sessionId) as Record<string, unknown>[]
  return rows.map((r) => ({ ...r, content: JSON.parse(r.content as string) } as TranscriptMessage))
}

export function getSessionsForPlan(planId: string): AgentSession[] {
  const db = getDb()
  return db.prepare('SELECT * FROM agent_sessions WHERE plan_id = ? ORDER BY started_at DESC').all(planId) as AgentSession[]
}

// ─── Test helpers ─────────────────────────────────────────────────────────────

export function clearAllData(): void {
  const db = getDb()
  db.exec(
    'DELETE FROM session_seeds; DELETE FROM overlook_snapshots; DELETE FROM bifocal_sessions; DELETE FROM transcript_messages; DELETE FROM events; DELETE FROM agent_sessions; DELETE FROM tasks; DELETE FROM plans;'
  )
}
