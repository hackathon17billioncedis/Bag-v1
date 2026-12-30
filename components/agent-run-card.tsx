'use client'

import { useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Edit3,
  FilePenLine,
  FilePlus2,
  FileSearch,
  FolderOpen,
  FolderSearch,
  LoaderCircle,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  Users,
  X,
} from 'lucide-react'
import { AssistantMessage } from '@/components/assistant-message'

export type AgentLogEntry = {
  tool: string
  args: Record<string, unknown>
  step?: number
  status?: string
  summary?: string
  preview?: string
  durationMs?: number
}

export type AgentRunView = {
  prompt: string
  reply: string
  log: AgentLogEntry[]
  status: string
  workspace: string
  usage?: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
    calls?: number
    totalPromptTokens?: number
  }
}

const FILE_TOOLS = new Set(['write_file', 'edit_file', 'delete_file'])

function toolIcon(tool: string) {
  if (tool === 'run_command') return <Terminal size={13} />
  if (tool === 'write_file') return <FilePlus2 size={13} />
  if (tool === 'edit_file') return <FilePenLine size={13} />
  if (tool === 'delete_file') return <Trash2 size={13} />
  if (tool === 'read_file') return <FileSearch size={13} />
  if (tool === 'list_files') return <FolderOpen size={13} />
  if (tool === 'find_files') return <FolderSearch size={13} />
  if (tool === 'search_files') return <FileSearch size={13} />
  if (tool === 'delegate_tasks') return <Users size={13} />
  if (tool === 'context_compacted') return <Sparkles size={13} />
  return <LoaderCircle size={13} />
}

export function agentActivityText(entry: AgentLogEntry): string {
  const a = entry.args || {}
  const rel = typeof a.path === 'string'
    ? a.path.replace(/\\/g, '/').replace(/^[A-Za-z]:\//, '').replace(/^\.?\//, '')
    : ''
  const fallback = entry.summary || entryTextShort(a)
  if (entry.tool === 'run_command') {
    const cmd = (typeof a.command === 'string' ? a.command : entry.summary || '')
      .split(/\s+/).join(' ').trim()
    return cmd ? `Ran ${cmd}` : 'Ran command'
  }
  if (entry.tool === 'write_file') return `Wrote ${rel || fallback || 'file'}`
  if (entry.tool === 'edit_file') return `Edited ${rel || fallback || 'file'}`
  if (entry.tool === 'delete_file') return `Deleted ${rel || fallback || 'file'}`
  if (entry.tool === 'read_file') return `Read ${rel || fallback || 'file'}`
  if (entry.tool === 'list_files') return `Listed ${rel || '.'}`
  if (entry.tool === 'find_files') return `Find files matching ${String(a.pattern || fallback || '*')}`
  if (entry.tool === 'search_files') {
    const query = String(a.query || fallback || '')
    return query ? `Searched "${query}"${rel ? ` in ${rel}` : ''}` : `Searched ${rel || 'workspace'}`
  }
  if (entry.tool === 'delegate_tasks') return `${Number(a.count) || 0} helper task(s)`
  if (entry.tool === 'context_compacted') return `Compacted ${Number(a.messages) || 0} earlier messages`
  if (entry.tool === 'ollama_models') return 'Listed local Ollama models'
  if (entry.tool.includes('/')) return `${entry.tool}: ${rel || fallback}`
  return entry.summary || entry.tool
}

function entryTextShort(a: Record<string, unknown>): string {
  const first = Object.values(a)[0]
  return typeof first === 'string' ? first.slice(0, 120) : ''
}

function statusTone(status?: string): 'ok' | 'error' | 'blocked' | 'running' {
  if (status === 'error' || status === 'failed') return 'error'
  if (status === 'blocked') return 'blocked'
  if (status === 'running') return 'running'
  return 'ok'
}

function statusMark(tone: ReturnType<typeof statusTone>) {
  if (tone === 'ok') return <Check size={12} />
  if (tone === 'running') return <LoaderCircle size={12} className="spin" />
  if (tone === 'blocked') return <ShieldAlert size={12} />
  return <X size={12} />
}

function durationLabel(ms?: number): string {
  if (typeof ms !== 'number' || ms < 0) return ''
  if (ms < 1000) return `${ms}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`
}

function runStatusLabel(status: string): string {
  if (status === 'done') return 'Completed'
  if (status === 'iter_limit') return 'Step limit'
  if (status === 'waiting stopped') return 'Stopped'
  if (status === 'error' || status === 'failed') return 'Failed'
  return status || 'Completed'
}

type ActivityItem =
  | { kind: 'step'; key: string; entries: AgentLogEntry[] }
  | { kind: 'group'; key: string; label: string; entries: AgentLogEntry[] }

function buildActivity(log: AgentLogEntry[]): ActivityItem[] {
  const items: ActivityItem[] = []
  let pendingFiles: AgentLogEntry[] = []
  const flushFiles = () => {
    if (pendingFiles.length === 0) return
    const label = pendingFiles.length === 1
      ? agentActivityText(pendingFiles[0])
      : `Updated ${pendingFiles.length} files`
    items.push({ kind: 'group', key: `files-${items.length}`, label, entries: pendingFiles })
    pendingFiles = []
  }
  log.forEach((entry, i) => {
    if (FILE_TOOLS.has(entry.tool)) {
      pendingFiles.push(entry)
      return
    }
    flushFiles()
    items.push({ kind: 'step', key: `step-${i}`, entries: [entry] })
  })
  flushFiles()
  return items
}

type Props = {
  run: AgentRunView
  canRevert: boolean
  disabled: boolean
  onEdit: () => void
  onRevert: () => void
  onCopy: () => void
}

export function AgentRunCard({ run, canRevert, disabled, onEdit, onRevert, onCopy }: Props) {
  const [expandedItem, setExpandedItem] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const activity = buildActivity(run.log || [])
  const visible = showAll || activity.length <= 4 ? activity : activity.slice(0, 3)
  const hiddenCount = activity.length - visible.length
  const statusLabel = runStatusLabel(run.status)
  const statusToneClass = run.status === 'done' ? 'done' : run.status === 'error' ? 'error' : 'neutral'
  const totalMs = (run.log || []).reduce((sum, e) => sum + (typeof e.durationMs === 'number' ? e.durationMs : 0), 0)

  return (
    <article className="task-card">
      <header className="task-card-head">
        <div className="task-card-title">
          <span className="task-card-role">You</span>
          <span className="task-card-prompt">{run.prompt}</span>
        </div>
        <div className="task-card-actions">
          <button type="button" className="message-action" onClick={onCopy} aria-label="Copy task" title="Copy task">
            <Copy size={14} />
          </button>
          <button
            type="button"
            className="message-action"
            onClick={onEdit}
            disabled={disabled}
            aria-label="Edit and rerun this task"
            title="Edit &amp; rerun"
          >
            <Edit3 size={14} />
          </button>
          {canRevert ? (
            <button
              type="button"
              className="message-action"
              onClick={onRevert}
              disabled={disabled}
              aria-label="Revert agent history to this task"
              title="Revert to here"
            >
              <RotateCcw size={14} />
            </button>
          ) : null}
        </div>
      </header>

      <div className="task-card-meta">
        <span className={`task-status-pill ${statusToneClass}`}>{statusLabel}</span>
        {(run.log || []).length > 0 ? <span>{run.log.length} step{run.log.length === 1 ? '' : 's'}</span> : null}
        {totalMs > 0 ? <span>{durationLabel(totalMs)}</span> : null}
        {run.usage?.totalTokens ? <span>{run.usage.totalTokens.toLocaleString()} tokens</span> : null}
      </div>

      {activity.length > 0 ? (
        <div className="task-activity">
          {visible.map((item) => {
            const first = item.entries[0]
            const key = item.key
            const open = expandedItem === key
            const tone = statusTone(item.entries.some((e) => e.status === 'error')
              ? 'error' : item.entries.some((e) => e.status === 'blocked') ? 'blocked' : first.status)
            const ms = item.entries.reduce((sum, e) => sum + (typeof e.durationMs === 'number' ? e.durationMs : 0), 0)
            const details = item.entries.flatMap((e) =>
              (e.preview ? [e.preview] : []).concat(
                e.tool === 'run_command' && typeof e.args?.command === 'string' ? [`$ ${e.args.command}`] : [],
              ),
            )
            return (
              <div className="task-step-wrap" key={key}>
                <button
                  type="button"
                  className={`task-step${details.length ? ' expandable' : ''}`}
                  onClick={() => details.length && setExpandedItem(open ? null : key)}
                  aria-expanded={details.length ? open : undefined}
                >
                  <span className={`task-step-mark ${tone}`}>{statusMark(tone)}</span>
                  <span className="task-step-icon">{item.kind === 'group' ? <FilePlus2 size={13} /> : toolIcon(first.tool)}</span>
                  <span className="task-step-text">
                    {item.kind === 'group' ? item.label : agentActivityText(first)}
                  </span>
                  {ms > 0 ? <span className="task-step-time">{durationLabel(ms)}</span> : null}
                  {details.length ? (open ? <ChevronDown size={13} /> : <ChevronRight size={13} />) : null}
                </button>
                {open ? (
                  <div className="task-step-detail">
                    {item.entries.map((e, i) => (
                      <div key={i} className="task-step-detail-row">
                        <span className="task-step-detail-name">{e.tool}</span>
                        {e.preview ? <pre>{e.preview.slice(0, 2000)}</pre> : null}
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            )
          })}
          {hiddenCount > 0 ? (
            <button type="button" className="task-show-more" onClick={() => setShowAll(true)}>
              <ChevronDown size={13} /> Show {hiddenCount} more step{hiddenCount === 1 ? '' : 's'}
            </button>
          ) : null}
        </div>
      ) : null}

      {run.reply ? (
        <div className="task-card-reply">
          <AssistantMessage text={run.reply} />
        </div>
      ) : null}
    </article>
  )
}
