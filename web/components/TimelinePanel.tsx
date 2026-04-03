'use client'

import { useEffect, useState } from 'react'

interface DimensionValue {
  name: string
  cluster?: string
  raw: number
  ema: number
}

interface Snapshot {
  id: string
  session_id: string
  timestamp: string
  paradigm?: string | null
  dimensions: DimensionValue[]
  spikes?: string[]
}

interface TimelineData {
  count: number
  snapshots: Snapshot[]
}

const CLUSTER_COLORS: Record<string, { bg: string; bar: string; text: string }> = {
  Intent:      { bg: 'bg-blue-50',   bar: 'bg-blue-500',   text: 'text-blue-700' },
  Observation: { bg: 'bg-green-50',  bar: 'bg-green-500',  text: 'text-green-700' },
  Pattern:     { bg: 'bg-purple-50', bar: 'bg-purple-500', text: 'text-purple-700' },
  Risk:        { bg: 'bg-red-50',    bar: 'bg-red-500',    text: 'text-red-700' },
  Learning:    { bg: 'bg-amber-50',  bar: 'bg-amber-500',  text: 'text-amber-700' },
}

function clusterFor(dim: DimensionValue): string {
  if (dim.cluster) return dim.cluster
  const n = dim.name
  if (n.startsWith('D1') || n.startsWith('D2') || n.startsWith('D3') || n.startsWith('D4') || n.startsWith('D5')) return 'Intent'
  if (n.startsWith('D6') || n.startsWith('D7') || n.startsWith('D8') || n.startsWith('D9') || n.includes('D10') || n.includes('D11') || n.includes('D12') || n.includes('D13') || n.includes('D14')) return 'Observation'
  if (n.includes('D15') || n.includes('D16') || n.includes('D17') || n.includes('D18') || n.includes('D19')) return 'Pattern'
  if (n.includes('D20') || n.includes('D21') || n.includes('D22')) return 'Risk'
  if (n.includes('D23') || n.includes('D24') || n.includes('D25') || n.includes('D26') || n.includes('D27')) return 'Learning'
  return 'Observation'
}

function healthColor(value: number): string {
  if (value >= 0.7) return 'text-green-600'
  if (value >= 0.4) return 'text-amber-600'
  return 'text-red-600'
}

function DimensionBar({ dim }: { dim: DimensionValue }) {
  const cluster = clusterFor(dim)
  const colors = CLUSTER_COLORS[cluster] || CLUSTER_COLORS.Observation
  const pct = Math.round(dim.raw * 100)
  const barW = Math.max(1, Math.min(100, pct))

  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-28 text-right text-gray-500 truncate" title={dim.name}>{dim.name}</span>
      <div className="flex-1 h-3 bg-gray-100 rounded-full overflow-hidden">
        <div
          className={`h-full rounded-full transition-all duration-500 ${colors.bar}`}
          style={{ width: `${barW}%` }}
        />
      </div>
      <span className={`w-10 text-right tabular-nums font-medium ${healthColor(dim.raw)}`}>
        {pct}%
      </span>
    </div>
  )
}

function SnapshotCard({ snap, isLatest }: { snap: Snapshot; isLatest: boolean }) {
  const [expanded, setExpanded] = useState(isLatest)
  const time = new Date(snap.timestamp).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

  // Group by cluster
  const clusters = new Map<string, DimensionValue[]>()
  for (const d of snap.dimensions) {
    const c = clusterFor(d)
    if (!clusters.has(c)) clusters.set(c, [])
    clusters.get(c)!.push(d)
  }

  // Compute cluster averages for summary
  const clusterAvgs = Array.from(clusters.entries()).map(([name, dims]) => ({
    name,
    avg: dims.reduce((s, d) => s + d.raw, 0) / dims.length,
  }))

  return (
    <div className={`border rounded-lg ${isLatest ? 'border-gray-300 bg-white' : 'border-gray-200 bg-gray-50'}`}>
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full px-3 py-2 flex items-center gap-3 text-left"
      >
        <span className="text-xs text-gray-400 tabular-nums flex-shrink-0">{time}</span>
        <div className="flex-1 flex items-center gap-1.5">
          {clusterAvgs.map(ca => {
            const colors = CLUSTER_COLORS[ca.name] || CLUSTER_COLORS.Observation
            return (
              <span
                key={ca.name}
                className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${colors.bg} ${colors.text}`}
              >
                {ca.name.slice(0, 3)} {Math.round(ca.avg * 100)}%
              </span>
            )
          })}
        </div>
        {snap.spikes && snap.spikes.length > 0 && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-medium">
            {snap.spikes.length} spike{snap.spikes.length > 1 ? 's' : ''}
          </span>
        )}
        <span className="text-gray-400 text-xs">{expanded ? '▼' : '▶'}</span>
      </button>

      {expanded && (
        <div className="px-3 pb-3 space-y-3">
          {Array.from(clusters.entries()).map(([clusterName, dims]) => {
            const colors = CLUSTER_COLORS[clusterName] || CLUSTER_COLORS.Observation
            return (
              <div key={clusterName}>
                <div className={`text-[10px] font-semibold uppercase tracking-wide mb-1 ${colors.text}`}>
                  {clusterName}
                </div>
                <div className="space-y-1">
                  {dims.map(d => <DimensionBar key={d.name} dim={d} />)}
                </div>
              </div>
            )
          })}

          {snap.spikes && snap.spikes.length > 0 && (
            <div className="border-t pt-2">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-red-600 mb-1">Spikes</div>
              {snap.spikes.map((s, i) => (
                <div key={i} className="text-xs text-red-600 bg-red-50 rounded px-2 py-1 mb-1">{s}</div>
              ))}
            </div>
          )}

          {snap.paradigm && (
            <div className="text-[10px] text-gray-400">Paradigm: {snap.paradigm}</div>
          )}
        </div>
      )}
    </div>
  )
}

export function TimelinePanel({ planId }: { planId: string }) {
  const [data, setData] = useState<TimelineData | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const res = await fetch(`/api/overlook/timeline?limit=20`)
        if (!res.ok) throw new Error('Failed to fetch timeline')
        const json = await res.json()
        if (!cancelled) setData(json)
      } catch {
        if (!cancelled) setData({ count: 0, snapshots: [] })
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    // Poll every 30s for new snapshots
    const interval = setInterval(load, 30_000)
    return () => { cancelled = true; clearInterval(interval) }
  }, [planId])

  if (loading) {
    return <p className="text-xs text-gray-400 text-center py-4">Loading timeline...</p>
  }

  if (!data || data.count === 0) {
    return (
      <div className="text-center py-4">
        <p className="text-xs text-gray-400">No overlook snapshots yet.</p>
        <p className="text-[10px] text-gray-300 mt-1">Run /overwatch then snapshot_overlook to start tracking.</p>
      </div>
    )
  }

  return (
    <div className="space-y-2 pb-2">
      <div className="flex items-center justify-between px-1">
        <span className="text-[10px] text-gray-400 uppercase tracking-wide font-medium">
          Overlook Timeline ({data.count} snapshots)
        </span>
      </div>
      {data.snapshots.map((snap, i) => (
        <SnapshotCard key={snap.id} snap={snap} isLatest={i === 0} />
      ))}
    </div>
  )
}
