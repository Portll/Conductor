'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useStore } from '@/lib/store'
import { usePlanWebSocket } from '@/lib/use-plan-ws'
import { TreePanel } from '@/components/TreePanel'
import { DetailPane } from '@/components/DetailPane'
import { ActivityFeed } from '@/components/ActivityFeed'
import { TranscriptPanel } from '@/components/TranscriptPanel'
import { TimelinePanel } from '@/components/TimelinePanel'
import { PlanProposalOverlay } from '@/components/PlanProposalOverlay'
import { SettingsButton } from '@/components/SettingsButton'
import { AgentBadge } from '@/components/AgentBadge'
import type { PlanRow, TreeNode, TreeStats, Event, AgentSession } from '@/lib/db'
import type { PlanProposal } from '@/lib/plan-generator'

interface Props {
  project: PlanRow
  tree: TreeNode[]
  stats: TreeStats
  events: Event[]
  agentSession: AgentSession | null
}

export function PlanView({ project, tree, stats, events, agentSession }: Props) {
  const router = useRouter()
  const [acting, setActing] = useState(false)
  const [bottomTab, setBottomTab] = useState<'activity' | 'transcript' | 'timeline'>('activity')
  const [genOpen, setGenOpen] = useState(false)
  const [genLoading, setGenLoading] = useState(false)
  const [genError, setGenError] = useState<string | null>(null)
  const [genProposal, setGenProposal] = useState<PlanProposal | null>(null)
  const [newTaskOpen, setNewTaskOpen] = useState(false)
  const [newTaskGoal, setNewTaskGoal] = useState('')
  const [newTaskPlan, setNewTaskPlan] = useState('')
  const [newTaskParentId, setNewTaskParentId] = useState('')
  const [newTaskLoading, setNewTaskLoading] = useState(false)
  const [newTaskError, setNewTaskError] = useState<string | null>(null)
  const [promptText, setPromptText] = useState('')
  const [promptSending, setPromptSending] = useState(false)
  const [promptError, setPromptError] = useState<string | null>(null)
  const { setPlan, setTree, setAgentSession, setEvents, expandAll, refreshTree, plan: storePlan, agentSession: liveSession, selectedTaskId, tree: storeTree, treeStats: liveStats } = useStore()

  async function handleGenerate() {
    setGenOpen(true)
    setGenLoading(true)
    setGenError(null)
    setGenProposal(null)
    try {
      const res = await fetch(`/api/plans/${project.id}/generate-plan`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to generate plan')
      setGenProposal(data.proposal)
    } catch (e) {
      setGenError(e instanceof Error ? e.message : 'Error')
    } finally {
      setGenLoading(false)
    }
  }

  function openNewTask() {
    setNewTaskParentId(selectedTaskId ?? '')
    setNewTaskGoal('')
    setNewTaskPlan('')
    setNewTaskError(null)
    setNewTaskOpen(true)
  }

  async function handleCreateTask(e: React.FormEvent) {
    e.preventDefault()
    const steps = newTaskPlan.split('\n').map(s => s.trim()).filter(Boolean)
    if (!newTaskGoal.trim() || steps.length === 0) return
    setNewTaskLoading(true)
    setNewTaskError(null)
    try {
      const res = await fetch(`/api/plans/${project.id}/tasks`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: newTaskGoal.trim(),
          plan: steps,
          parent_id: newTaskParentId.trim() || null,
        }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error ?? 'Failed to create task')
      setNewTaskOpen(false)
    } catch (e) {
      setNewTaskError(e instanceof Error ? e.message : 'Error')
    } finally {
      setNewTaskLoading(false)
    }
  }

  async function handleSendPrompt(e: React.FormEvent) {
    e.preventDefault()
    const msg = promptText.trim()
    if (!msg) return
    setPromptSending(true)
    setPromptError(null)
    try {
      if (!currentSession) {
        // Fall back to root task if nothing is selected
        const taskId = selectedTaskId ?? storeTree[0]?.id
        if (!taskId) {
          setPromptError('Create a task first, then try again.')
          return
        }
        const runRes = await fetch(`/api/plans/${project.id}/agent/run`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ task_id: taskId }),
        })
        if (!runRes.ok) {
          const data = await runRes.json().catch(() => ({}))
          setPromptError((data as { error?: string }).error ?? 'Failed to start agent')
          return
        }
        // Refresh server data so the session indicator appears
        router.refresh()
      }
      const promptRes = await fetch(`/api/plans/${project.id}/agent/prompt`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: msg }),
      })
      if (!promptRes.ok) {
        const data = await promptRes.json().catch(() => ({}))
        setPromptError((data as { error?: string }).error ?? 'Failed to send message')
        return
      }
      setPromptText('')
    } finally {
      setPromptSending(false)
    }
  }

  async function handleArchive() {
    setActing(true)
    await fetch(`/api/plans/${project.id}/archive`, { method: 'POST' })
    router.refresh()
    router.push('/')
  }

  async function handleUnarchive() {
    setActing(true)
    await fetch(`/api/plans/${project.id}/restore`, { method: 'POST' })
    router.refresh()
    router.push('/')
  }

  async function handleDelete() {
    if (!confirm(`Delete project "${project.name}"? This cannot be undone.`)) return
    setActing(true)
    await fetch(`/api/plans/${project.id}`, { method: 'DELETE' })
    router.refresh()
    router.push('/')
  }

  // Initialise store from server-rendered data
  useEffect(() => {
    setPlan(project, stats)
    setTree(tree)
    expandAll()
    setAgentSession(agentSession)
    setEvents(events)
  }, [project.id])

  // Subscribe to live updates
  usePlanWebSocket(project.id)

  const currentSession = liveSession ?? agentSession

  // Collect locked task IDs from agent session
  const lockedTaskIds = new Set<string>()
  if (currentSession?.status === 'running' || currentSession?.status === 'paused') {
    // We don't have the full list here; it will update via WebSocket
  }

  return (
    <div className="h-screen flex flex-col bg-white">
      {/* Top bar */}
      <header className="border-b flex items-center gap-4 px-4 py-2 flex-shrink-0">
        <Link href="/" className="text-sm text-gray-500 hover:text-gray-900">← Projects</Link>
        <h1 className="font-semibold text-gray-900 flex-1 min-w-0 truncate">{project.name}</h1>
        <span className="text-xs text-gray-400">{(liveStats ?? stats).completed}/{(liveStats ?? stats).total_tasks} tasks complete</span>
        {(storePlan?.status ?? project.status) === 'active' ? (
          <button onClick={handleArchive} disabled={acting} className="text-xs px-2 py-1 rounded border text-gray-600 hover:bg-gray-50 disabled:opacity-50">Archive</button>
        ) : (
          <button onClick={handleUnarchive} disabled={acting} className="text-xs px-2 py-1 rounded border text-gray-600 hover:bg-gray-50 disabled:opacity-50">Unarchive</button>
        )}
        <button onClick={handleDelete} disabled={acting} className="text-xs px-2 py-1 rounded border text-red-600 hover:bg-red-50 disabled:opacity-50">Delete</button>
        <SettingsButton />
        <AgentBadge session={currentSession} planId={project.id} />
      </header>

      {/* Main content */}
      <div className="flex-1 flex min-h-0">
        {/* Tree panel */}
        <div className="w-72 border-r flex flex-col flex-shrink-0">
          <div className="px-3 py-2 border-b flex items-center justify-between">
            <span className="text-xs font-medium text-gray-500 uppercase tracking-wide">Task Tree</span>
            <div className="flex items-center gap-1">
              <button
                onClick={handleGenerate}
                title="Generate plan with AI"
                className="text-gray-400 hover:text-gray-700 text-xs leading-none px-1"
              >
                ✨
              </button>
              <button
                onClick={openNewTask}
                title="New task"
                className="text-gray-400 hover:text-gray-700 text-base leading-none px-1"
              >
                +
              </button>
            </div>
          </div>
          <TreePanel agentLockedTaskIds={lockedTaskIds} />
        </div>

        {/* Detail + Activity */}
        <div className="flex-1 flex flex-col min-w-0">
          <DetailPane planId={project.id} />

          {/* Prompt bar */}
          <div className="border-t flex-shrink-0 px-3 py-2">
            <form onSubmit={handleSendPrompt} className="flex gap-2">
              <input
                value={promptText}
                onChange={e => { setPromptText(e.target.value); setPromptError(null) }}
                disabled={promptSending}
                placeholder={currentSession ? 'Send instruction to agent…' : 'Send a message to start the agent…'}
                className="flex-1 text-sm border border-gray-300 rounded-lg px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-gray-900 disabled:bg-gray-50 disabled:text-gray-400"
              />
              <button
                type="submit"
                disabled={!promptText.trim() || promptSending}
                className="px-3 py-1.5 text-sm bg-gray-900 text-white rounded-lg hover:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {promptSending ? '…' : '↑'}
              </button>
            </form>
            {promptError && <p className="text-xs text-red-500 mt-1">{promptError}</p>}
          </div>

          {/* Activity / Transcript tabs */}
          <div className="border-t flex-shrink-0 flex flex-col max-h-56">
            <div className="px-4 py-1 border-b flex items-center gap-3 flex-shrink-0">
              <button
                onClick={() => setBottomTab('activity')}
                className={`text-xs font-medium py-1 border-b-2 transition-colors ${bottomTab === 'activity' ? 'border-gray-900 text-gray-900' : 'border-transparent text-gray-400 hover:text-gray-600'}`}
              >
                Activity
              </button>
              <button
                onClick={() => setBottomTab('transcript')}
                className={`text-xs font-medium py-1 border-b-2 transition-colors ${bottomTab === 'transcript' ? 'border-gray-900 text-gray-900' : 'border-transparent text-gray-400 hover:text-gray-600'}`}
              >
                Transcript
              </button>
              <button
                onClick={() => setBottomTab('timeline')}
                className={`text-xs font-medium py-1 border-b-2 transition-colors ${bottomTab === 'timeline' ? 'border-gray-900 text-gray-900' : 'border-transparent text-gray-400 hover:text-gray-600'}`}
              >
                Overlook
              </button>
            </div>
            {bottomTab === 'activity' ? (
              <div className="overflow-y-auto px-4 py-3">
                <ActivityFeed />
              </div>
            ) : bottomTab === 'transcript' ? (
              <TranscriptPanel planId={project.id} />
            ) : (
              <div className="overflow-y-auto px-4 py-3">
                <TimelinePanel planId={project.id} />
              </div>
            )}
          </div>
        </div>
      </div>

      {genOpen && (
        <PlanProposalOverlay
          planId={project.id}
          loading={genLoading}
          error={genError}
          proposal={genProposal}
          onClose={() => setGenOpen(false)}
          onRetry={handleGenerate}
          onAccepted={() => { setGenOpen(false); refreshTree(project.id) }}
        />
      )}

      {newTaskOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md mx-4 p-6">
            <h2 className="text-lg font-semibold mb-4">New Task</h2>
            <form onSubmit={handleCreateTask} className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Goal</label>
                <input
                  autoFocus
                  value={newTaskGoal}
                  onChange={e => setNewTaskGoal(e.target.value)}
                  placeholder="What should this task accomplish?"
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Plan steps <span className="text-gray-400 font-normal">(one per line)</span>
                </label>
                <textarea
                  value={newTaskPlan}
                  onChange={e => setNewTaskPlan(e.target.value)}
                  rows={4}
                  placeholder={"Step one\nStep two\nStep three"}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900 resize-none font-mono"
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  Parent task ID <span className="text-gray-400 font-normal">(leave blank for root)</span>
                </label>
                <input
                  value={newTaskParentId}
                  onChange={e => setNewTaskParentId(e.target.value)}
                  placeholder="e.g. 1.2"
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-gray-900 font-mono"
                />
              </div>
              {newTaskError && <p className="text-sm text-red-600">{newTaskError}</p>}
              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setNewTaskOpen(false)}
                  className="px-4 py-2 text-sm text-gray-600 hover:text-gray-900"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!newTaskGoal.trim() || !newTaskPlan.trim() || newTaskLoading}
                  className="px-4 py-2 text-sm bg-gray-900 text-white rounded-lg hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {newTaskLoading ? 'Creating…' : 'Create Task'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
