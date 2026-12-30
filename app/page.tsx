'use client'

import { ChangeEvent, FormEvent, KeyboardEvent as ReactKeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  AudioLines,
  Bot,
  Brain,
  Check,
  ChevronDown,
  Copy,
  Download,
  Edit3,
  FilePenLine,
  FolderOpen,
  LoaderCircle,
  LogOut,
  Menu,
  MessageSquare,
  Mic,
  MicOff,
  MoreHorizontal,
  Paperclip,
  PhoneOff,
  Plus,
  RefreshCcw,
  RotateCcw,
  Search,
  Settings,
  Square,
  Terminal,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Volume2,
  X,
} from 'lucide-react'
import Image from 'next/image'
import { AssistantMessage } from '@/components/assistant-message'
import { agentServiceUrl } from '@/lib/local-services'
import { AgentRunCard, agentActivityText, type AgentLogEntry } from '@/components/agent-run-card'
import { EmailOTPAuth } from '@/components/email-otp-auth'
import { PasswordAuth } from '@/components/password-auth'
import { apiUrl } from '@/lib/client-config'
import { useFreeUsage } from '@/hooks/use-free-usage'
import type { SessionUser } from '@/lib/auth'
import {
  APP_NAME,
  DEFAULT_MODEL,
  DEFAULT_TTS_MODEL,
  SYSTEM_PROMPT,
  agentModelProvider,
  getAgentModelOptions,
  getModelOption,
  getModelOptions,
  TTS_MODEL_OPTIONS,
  type ModelOption,
} from '@/lib/models'
import { computeContextUsage, decodeCompaction, formatTokenCount } from '@/lib/context-usage'
import {
  createFeedback,
  renameThread,
  duplicateThread,
  deleteThread,
} from '@/lib/client-conversations'

type ChatMessage = {
  role: 'user' | 'assistant'
  content: string
}

type ConversationThread = {
  id: string
  title: string
  createdAt: string
  updatedAt: string
  messageCount: number
  lastMessageAt: string | null
  lastMessagePreview: string | null
  lastModel: string | null
  kind?: 'chat' | 'agent'
  workspace?: string
}

type AgentRun = {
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

type CompactionState = {
  summary: string
  compactedCount: number
  before: number
  after: number
  at: string
}

type OllamaModelDetail = {
  name: string
  capabilities: string[]
  contextLength: number | null
  agentCapable: boolean
}

function lookupOllamaDetail(
  details: Record<string, OllamaModelDetail>,
  name: string,
): OllamaModelDetail | undefined {
  return details[name] ?? details[`${name}:latest`]
}

type LiveAgentStatus = {
  stage: string
  tool: string | null
  args: Record<string, unknown>
  step: number
  startedAt: number | null
  pendingApproval?: { approvalId: string; action: string; detail: string; command?: string; path?: string } | null
}

function agentToolSummary(tool: string | null, args: Record<string, unknown> | undefined): string {
  if (!tool) return ''
  const a = args ?? {}
  if (tool === 'run_command' && typeof a.command === 'string') return a.command.slice(0, 180)
  if ((tool === 'read_file' || tool === 'write_file' || tool === 'list_files') && typeof a.path === 'string') return a.path
  if (tool === 'delegate_tasks') return `${Number(a.count) || 0} helper task(s)`
  if (typeof a.path === 'string') return a.path
  if (typeof a.task === 'string') return a.task.slice(0, 180)
  return ''
}

function describeAgentStage(status: LiveAgentStatus | null): string {
  if (!status) return 'Starting…'
  if (status.stage === 'thinking') return 'Thinking about the next step…'
  if (status.stage === 'compacting') return 'Compacting context to make room…'
  if (status.stage === 'delegating') return 'Running helper agents…'
  if (status.stage === 'tool') {
    const name = status.tool || 'tool'
    const detail = agentToolSummary(status.tool, status.args)
    const verb =
      name === 'run_command' ? 'Running command'
      : name === 'write_file' ? 'Writing file'
      : name === 'read_file' ? 'Reading file'
      : name === 'list_files' ? 'Listing files'
      : `Running ${name}`
    return detail ? `${verb}: ${detail}` : verb
  }
  return 'Starting…'
}

function formatElapsedSeconds(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  if (total < 60) return `${total}s`
  return `${Math.floor(total / 60)}m ${String(total % 60).padStart(2, '0')}s`
}

type MemoryItem = {
  id: string
  text: string
  createdAt: string
  sourceChatId: string
}


type UploadedFile = {
  id: string
  name: string
  type: string
  content: string
  size: number
  analyzing?: boolean
  kind?: string
}

const ANALYZABLE_EXT = /\.(pdf|docx|xlsx|xlsm|pptx|csv|tsv|png|jpe?g|webp|gif|bmp)$/i

function detectDocumentFormat(text: string): 'pdf' | 'docx' | 'pptx' | 'xlsx' | null {
  const lower = text.toLowerCase()
  if (!/\b(create|generate|make|build|export|write|produce|draft|prepare)\b/.test(lower)) return null
  if (/\b(powerpoint|pptx|slides?|deck|presentation)\b/.test(lower)) return 'pptx'
  if (/\b(excel|xlsx|spreadsheet|workbook)\b/.test(lower)) return 'xlsx'
  if (/\b(word|docx)\b/.test(lower)) return 'docx'
  if (/\bpdf\b/.test(lower)) return 'pdf'
  return null
}

type VoiceRecognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: { results: Array<Array<{ transcript: string }>> }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}

type WindowWithSpeech = Window & {
  SpeechRecognition?: new () => VoiceRecognition
  webkitSpeechRecognition?: new () => VoiceRecognition
}

const QUICK_PROMPTS = [
  'Draft a proposal',
  'Explain this file',
  'Write production code',
  'Summarize notes',
]

const MAX_ATTACHMENT_CHARS = 12000

function normalizeFilename(seed: string) {
  return seed
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'bag-v2'
}

function formatAssistantDisplayText(text: string) {
  const normalized = text.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  let inCodeBlock = false

  const formatted = lines
    .map((line) => {
      const trimmed = line.trim()

      if (trimmed.startsWith('```')) {
        inCodeBlock = !inCodeBlock
        return ''
      }

      if (inCodeBlock) {
        return line
      }

      const bulletMatch = trimmed.match(/^[*+-]\s+(.*)$/)
      if (bulletMatch) {
        return `• ${bulletMatch[1].replace(/[`*_]/g, '')}`
      }

      const numberedMatch = trimmed.match(/^\d+\.\s+(.*)$/)
      if (numberedMatch) {
        return `• ${numberedMatch[1].replace(/[`*_]/g, '')}`
      }

      return line
        .replace(/^#{1,6}\s+/, '')
        .replace(/\*\*(.*?)\*\*/g, '$1')
        .replace(/__(.*?)__/g, '$1')
        .replace(/[*_`]/g, '')
    })
    .join('\n')

  return formatted.replace(/\n{3,}/g, '\n\n').trim()
}

export default function HomePage() {
  const [sessionUser, setSessionUser] = useState<SessionUser | null>(null)
  const [isGuest, setIsGuest] = useState(false)
  const [guestToken, setGuestToken] = useState('')
  const [guestBusy, setGuestBusy] = useState(false)
  const [freeTokenStatus, setFreeTokenStatus] = useState('')
  const [isSessionLoading, setIsSessionLoading] = useState(true)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [model, setModel] = useState(DEFAULT_MODEL)
  const [userId, setUserId] = useState('')
  const [isSending, setIsSending] = useState(false)
  const [isListening, setIsListening] = useState(false)
  const [isSpeaking, setIsSpeaking] = useState(false)
  const [error, setError] = useState('')
  const [webSearchEnabled, setWebSearchEnabled] = useState(false)
  const [isThinking, setIsThinking] = useState(false)
  const [isAuthMenuOpen, setIsAuthMenuOpen] = useState(false)
  const [isModelMenuOpen, setIsModelMenuOpen] = useState(false)
  const [isToolMenuOpen, setIsToolMenuOpen] = useState(false)
  const [activeToolPanel, setActiveToolPanel] = useState<'canvas' | null>(null)
  const [isSidebarOpen, setIsSidebarOpen] = useState(true)
  const [isInspectorOpen, setIsInspectorOpen] = useState(true)
  const [chatId, setChatId] = useState('')
  const [threads, setThreads] = useState<ConversationThread[]>([])
  const [historySearch, setHistorySearch] = useState('')
  const [searchResults, setSearchResults] = useState<ConversationThread[]>([])
  const [searchStatus, setSearchStatus] = useState('')
  const [memory, setMemory] = useState<MemoryItem[]>([])
  const [isWorkspaceLoading, setIsWorkspaceLoading] = useState(true)
  const [compaction, setCompaction] = useState<CompactionState | null>(null)
  const [contextNotice, setContextNotice] = useState('')
  const [ollamaDetails, setOllamaDetails] = useState<Record<string, OllamaModelDetail>>({})
  const [liveAgentStatus, setLiveAgentStatus] = useState<LiveAgentStatus | null>(null)
  const [liveAgentPrompt, setLiveAgentPrompt] = useState('')
  const [agentClock, setAgentClock] = useState(() => Date.now())
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [editingText, setEditingText] = useState('')
  const [editingAgentRun, setEditingAgentRun] = useState<number | null>(null)
  const [editingAgentText, setEditingAgentText] = useState('')

  // Local Ollama models report tool-calling support via Ollama's capabilities;
  // cache them so tool-capable models stay visible in Agent mode.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem('bag-v2:ollama-details')
      if (!raw) return
      const parsed = JSON.parse(raw) as Record<string, OllamaModelDetail>
      if (parsed && typeof parsed === 'object') setOllamaDetails(parsed)
    } catch {
      // Ignore cache read errors.
    }
  }, [])

  const refreshOllamaDetails = useCallback(async () => {
    if (!sessionUser || isGuest) return
    try {
      const response = await fetch(apiUrl('/api/ollama/models'), { cache: 'no-store' })
      if (!response.ok) return
      const payload = (await response.json()) as { details?: OllamaModelDetail[] }
      if (!Array.isArray(payload.details)) return
      const next: Record<string, OllamaModelDetail> = {}
      for (const detail of payload.details) {
        if (detail && typeof detail.name === 'string') next[detail.name] = detail
      }
      setOllamaDetails(next)
      try {
        window.localStorage.setItem('bag-v2:ollama-details', JSON.stringify(next))
      } catch {
        // Ignore cache write errors.
      }
    } catch {
      // Keep cached capabilities when Ollama is unreachable.
    }
  }, [sessionUser, isGuest])


  useEffect(() => {
    const query = historySearch.trim()
    if (!query) {
      setSearchResults([])
      setSearchStatus('')
      return
    }
    const controller = new AbortController()
    setSearchStatus('Searching…')
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(apiUrl(`/api/conversations?q=${encodeURIComponent(query)}`), { signal: controller.signal })
        if (!response.ok) throw new Error('Search failed')
        const payload = await response.json() as { threads?: ConversationThread[] }
        if (!controller.signal.aborted) {
          setSearchResults(payload.threads ?? [])
          setSearchStatus('')
        }
      } catch {
        if (!controller.signal.aborted) setSearchStatus('Could not search chats.')
      }
    }, 250)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [historySearch])

  const [ttsModel, setTtsModel] = useState(DEFAULT_TTS_MODEL)
  const [isVoiceMode, setIsVoiceMode] = useState(false)
  const [isRecordingVoice, setIsRecordingVoice] = useState(false)
  const [liveUserText, setLiveUserText] = useState('')
  const [liveAssistantText, setLiveAssistantText] = useState('')
  const [attachments, setAttachments] = useState<UploadedFile[]>([])
  const [canvasText, setCanvasText] = useState('')
  const [authMode, setAuthMode] = useState<'sign-in' | 'sign-up'>('sign-in')
  const [authMethod, setAuthMethod] = useState<'code' | 'password'>('code')
  const [newPassword, setNewPassword] = useState('')
  const [passwordStatus, setPasswordStatus] = useState('')

  // Settings (persisted to Neon)
  const [settings, setSettings] = useState<Record<string, string>>({})
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)

  const { freeUsage, refreshFreeUsage } = useFreeUsage(isGuest, guestToken, `${sessionUser?.id ?? ''}:${isSettingsOpen}`)

  useEffect(() => {
    void refreshOllamaDetails()
  }, [refreshOllamaDetails, settings.ollamaBaseUrl, settings.ollamaModels])

  const [mode, setMode] = useState<'chat' | 'agent'>('chat')

  useEffect(() => {
    if (!isSending || mode !== 'agent') return
    setAgentClock(Date.now())
    const timer = window.setInterval(() => setAgentClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [isSending, mode])
  const [workspace, setWorkspace] = useState('')
  const [isDesktopShell, setIsDesktopShell] = useState(false)
  const [isPickingFolder, setIsPickingFolder] = useState(false)
  const [agentMode, setAgentMode] = useState<'plan' | 'build'>('build')
  const [swarmEnabled, setSwarmEnabled] = useState(true)
  const [helperModel, setHelperModel] = useState('')
  const [liveAgentLog, setLiveAgentLog] = useState<AgentLogEntry[]>([])
  const [useWorkspaceAgents, setUseWorkspaceAgents] = useState(false)
  const [selectedSkills, setSelectedSkills] = useState<string[]>([])
  const [agentResources, setAgentResources] = useState<{agents: boolean; skills: string[]} | null>(null)
  const [useMcp, setUseMcp] = useState(false)
  const [mcpConfig, setMcpConfig] = useState('{"mcpServers":{}}')
  const [extensionNotice, setExtensionNotice] = useState('')
  useEffect(() => {
    setAgentResources(null)
    setSelectedSkills([])
    setExtensionNotice('')
  }, [workspace])
  const [newOllamaModel, setNewOllamaModel] = useState('')
  const [ollamaStatus, setOllamaStatus] = useState('')
  const [agentLog, setAgentLog] = useState('')
  const [agentStatus, setAgentStatus] = useState('')
  const [agentRuns, setAgentRuns] = useState<AgentRun[]>([])
  const [agentFiles, setAgentFiles] = useState<Array<{ name: string; type: string; size: number | null }>>([])
  const agentAbortRef = useRef<AbortController | null>(null)

  // Restore the compaction summary for the active chat thread (if any).
  useEffect(() => {
    if (mode !== 'chat') return
    setContextNotice('')
    if (!chatId) {
      setCompaction(null)
      return
    }
    try {
      const raw = window.localStorage.getItem(`bag-v2:compaction:${chatId}`)
      const parsed = raw ? (JSON.parse(raw) as CompactionState) : null
      if (parsed && typeof parsed.summary === 'string' && Number.isFinite(parsed.compactedCount)) {
        setCompaction(parsed)
      } else {
        setCompaction(null)
      }
    } catch {
      setCompaction(null)
    }
  }, [chatId, mode])

  const lastAgentUsage = useMemo(() => {
    if (mode !== 'agent') return null
    for (let i = agentRuns.length - 1; i >= 0; i -= 1) {
      const usage = agentRuns[i]?.usage
      if (usage && usage.promptTokens > 0) return usage
    }
    return null
  }, [mode, agentRuns])

  const activeCompaction = mode === 'chat' && compaction && compaction.compactedCount <= messages.length
    ? compaction
    : null

  const contextUsage = useMemo(() => {
    if (mode === 'agent') {
      const baseSystem = `You are Bag-v2 Agent. Workspace: ${workspace || 'workspace'}. Build what the user asks using the tools. Finish with a short summary.`
      return computeContextUsage({
        modelId: model,
        systemPrompt: baseSystem,
        messages,
        measured: !isSending && lastAgentUsage
          ? { promptTokens: lastAgentUsage.promptTokens, completionTokens: lastAgentUsage.completionTokens }
          : null,
      })
    }
    const memoryList = sessionUser && !isGuest && settings.memoryEnabled !== 'false'
      ? memory.slice(0, 25).map((item) => item.text)
      : []
    const conversationMessages = activeCompaction ? messages.slice(activeCompaction.compactedCount) : messages
    return computeContextUsage({
      modelId: model,
      systemPrompt: activeCompaction ? `${SYSTEM_PROMPT}\n${activeCompaction.summary}` : SYSTEM_PROMPT,
      memory: memoryList,
      messages: conversationMessages,
      attachments,
    })
  }, [mode, model, workspace, messages, memory, attachments, settings.memoryEnabled, sessionUser, isGuest, isSending, lastAgentUsage, activeCompaction])

  // Thread context menu (rename / duplicate / delete)
  const [threadMenuOpen, setThreadMenuOpen] = useState(false)
  const [threadMenuThreadId, setThreadMenuThreadId] = useState('')
  const [threadMenuX, setThreadMenuX] = useState(0)
  const [threadMenuY, setThreadMenuY] = useState(0)

  // Feedback state: message indexes that already have feedback
  const [feedbackSent, setFeedbackSent] = useState<Set<number>>(new Set())

  // Export
  const [isExporting, setIsExporting] = useState(false)

  const messagesEndRef = useRef<HTMLDivElement | null>(null)
  const lastMessageCountRef = useRef(0)
  const conversationRequestRef = useRef(0)
  const [isLoadingConversation, setIsLoadingConversation] = useState(false)
  const [settingsNotice, setSettingsNotice] = useState('')
  const recognitionRef = useRef<VoiceRecognition | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const canvasRef = useRef<HTMLTextAreaElement | null>(null)
  const voiceCtxRef = useRef<AudioContext | null>(null)
  const voiceSourceRef = useRef<AudioBufferSourceNode | null>(null)
  const voiceRecorderRef = useRef<MediaRecorder | null>(null)
  const voiceChunksRef = useRef<Blob[]>([])
  const voiceStreamRef = useRef<MediaStream | null>(null)
  // Ref mirrors so async audio callbacks never act on stale state.
  const recordingRef = useRef(false)
  const sendingRef = useRef(false)
  const speakingRef = useRef(false)
  const voiceModeRef = useRef(false)
  const voiceSessionRef = useRef(0)

  const ollamaModelOptions = useMemo<ModelOption[]>(() => {
    const names = (settings.ollamaModels ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
    return names.map((name) => {
      const detail = lookupOllamaDetail(ollamaDetails, name)
      const supportsTools = detail?.agentCapable === true
      return {
        id: `ollama:${name}`,
        label: `${name} (Ollama)`,
        category: 'Ollama',
        description: detail
          ? supportsTools
            ? 'Local Ollama model — tool calling supported (Agent + Chat).'
            : 'Local Ollama model — chat only (no tool calling reported).'
          : 'Local model served by Ollama on this machine.',
        bestFor: supportsTools ? 'Local / private · Agent & Chat' : 'Local / private',
        supportsTools,
        contextLength: detail?.contextLength ?? null,
      }
    })
  }, [settings.ollamaModels, ollamaDetails])

  const modelOptions = useMemo(
    () => [...getModelOptions(), ...ollamaModelOptions],
    [ollamaModelOptions],
  )
  const currentModel = useMemo(
    () => modelOptions.find((option) => option.id === model) ?? getModelOption(model),
    [model, modelOptions],
  )
  const canUseAdvancedTools = Boolean(sessionUser)
  const visibleModelOptions = useMemo(
    () => mode === 'agent'
      ? (canUseAdvancedTools ? getAgentModelOptions(modelOptions) : [])
      : (canUseAdvancedTools ? modelOptions : [getModelOption(DEFAULT_MODEL)]),
    [canUseAdvancedTools, mode, modelOptions],
  )
  const groupedModelOptions = useMemo(() => {
    const groups = new Map<string, ModelOption[]>()

    for (const option of visibleModelOptions) {
      const list = groups.get(option.category) ?? []
      list.push(option)
      groups.set(option.category, list)
    }

    return Array.from(groups.entries()).map(([category, options]) => ({ category, options }))
  }, [visibleModelOptions])

  const syncWorkspace = async (nextChatId?: string, nextMessage?: ChatMessage[], refreshOnly = false) => {
    if (!sessionUser?.id) {
      return
    }

    try {
      const response = await fetch(apiUrl('/api/conversations'))
      if (!response.ok) {
        return
      }

      const payload = (await response.json()) as {
        threads?: ConversationThread[]
        memory?: MemoryItem[]
        activeChatId?: string
      }

      if (Array.isArray(payload.threads)) {
        setThreads(payload.threads)
      }

      if (Array.isArray(payload.memory)) {
        setMemory(payload.memory)
      }

      const resolvedChatId = nextChatId
      if (resolvedChatId && !refreshOnly) {
        setChatId(resolvedChatId)
        window.localStorage.setItem(`bag-v1:active-chat:${sessionUser.id}${mode === 'agent' ? ':agent' : ''}`, resolvedChatId)
      }

      if (Array.isArray(nextMessage) && nextMessage.length > 0) {
        setMessages(nextMessage)
      }
    } catch {
      // Ignore sidebar refresh issues.
    }
  }

  const loadConversation = async (conversationId: string, requestedKind?: 'chat' | 'agent') => {
    if (!sessionUser?.id) {
      return
    }

    const request = ++conversationRequestRef.current
    setIsLoadingConversation(true)
    setActiveToolPanel(null)
    setError('')

    try {
      const thread = threads.find((item) => item.id === conversationId)
      const kind = requestedKind ?? thread?.kind ?? 'chat'
      const response = await fetch(apiUrl(kind === 'agent'
        ? `/api/agent/runs?chatId=${encodeURIComponent(conversationId)}`
        : `/api/history?chatId=${encodeURIComponent(conversationId)}`))
      if (!response.ok) throw new Error('Could not load this conversation.')

      const payload = (await response.json()) as {
        entries?: Array<{ role: 'user' | 'assistant'; content: string }>
        runs?: AgentRun[]
      }

      if (request !== conversationRequestRef.current) return
      setChatId(conversationId)
      setMode(kind)
      window.localStorage.setItem(`bag-v1:mode:${sessionUser.id}`, kind)
      if (kind === 'agent') {
        const runs = payload.runs ?? []
        setAgentRuns(runs)
        setAgentLog(runs.length ? JSON.stringify(runs.at(-1)?.log ?? [], null, 2) : '')
        setAgentFiles([])
        setWorkspace(runs.at(-1)?.workspace || thread?.workspace || '')
        setMessages(runs.flatMap((run) => [
          { role: 'user' as const, content: run.prompt },
          { role: 'assistant' as const, content: run.reply },
        ]))
        setCanvasText(runs.at(-1)?.reply ?? '')
        window.localStorage.setItem(`bag-v1:active-chat:${sessionUser.id}:agent`, conversationId)
        return
      }
      setFeedbackSent(new Set())
      const entries = Array.isArray(payload.entries)
        ? payload.entries.map((entry) => ({
            role: entry.role,
            content: entry.content,
          }))
        : []

      setMessages(entries)
      setCanvasText(entries.filter((entry) => entry.role === 'assistant').at(-1)?.content ?? '')
      window.localStorage.setItem(`bag-v1:active-chat:${sessionUser.id}`, conversationId)
    } catch {
      if (request === conversationRequestRef.current) setError('Could not load this conversation. Please try again.')
    } finally {
      if (request === conversationRequestRef.current) setIsLoadingConversation(false)
    }
  }

  const startNewConversation = async () => {
    if (sendingRef.current) return
    ++conversationRequestRef.current
    setIsLoadingConversation(false)
    setChatId('')
    setMessages([])
    setInput('')
    setError('')
    setCanvasText('')
    setActiveToolPanel(null)
    setFeedbackSent(new Set())
    setAgentRuns([])
    setAgentLog('')
    setAgentFiles([])
    if (mode === 'agent') setWorkspace('')
    if (sessionUser) window.localStorage.removeItem(`bag-v1:active-chat:${sessionUser.id}${mode === 'agent' ? ':agent' : ''}`)
  }

  // Signed-in users get a Bag-v2 free-model token automatically; it is sent
  // to the local agent service for the `bagfree` provider. The real
  // OpenRouter key never reaches the client.
  useEffect(() => {
    if (!sessionUser || isGuest) return
    const key = `bag-v2:app-token:${sessionUser.id}`
    if (window.localStorage.getItem(key)) return
    let cancelled = false
    fetch(apiUrl('/api/auth/app-token'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((payload) => {
        if (!cancelled && payload?.token) window.localStorage.setItem(key, payload.token)
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [sessionUser, isGuest])

  const enterGuest = async () => {
    setGuestBusy(true)
    setError('')
    try {
      const response = await fetch(apiUrl('/api/auth/guest-token'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      })
      const payload = await response.json().catch(() => ({})) as { token?: string; error?: string }
      if (!response.ok || !payload.token) {
        throw new Error(payload.error || 'Could not start guest preview.')
      }
      window.localStorage.setItem('bag-v2:guest-token', payload.token)
      setGuestToken(payload.token)
      setIsGuest(true)
      setUserId('guest')
      setSessionUser({ id: 'guest', email: 'guest@bag-v2.local', name: 'Guest', picture: null })
      setMode('chat')
      setModel(DEFAULT_MODEL)
    } catch (guestError) {
      setError(guestError instanceof Error ? guestError.message : 'Could not start guest preview.')
    } finally {
      setGuestBusy(false)
    }
  }

  const switchMode = (next: 'chat' | 'agent') => {
    if (next === 'agent' && (!sessionUser || isGuest)) return
    if (next === mode || isSending) return
    if (sessionUser) {
      window.localStorage.setItem(`bag-v1:model:${sessionUser.id}:${mode}`, model)
      const savedModel = window.localStorage.getItem(`bag-v1:model:${sessionUser.id}:${next}`)
      const choices = next === 'agent' ? getAgentModelOptions(modelOptions) : modelOptions
      setModel(choices.find((option) => option.id === savedModel)?.id ??
        (next === 'chat' ? (settings.defaultModel || DEFAULT_MODEL) : choices[0]?.id ?? DEFAULT_MODEL))
    }
    setMode(next)
    setIsModelMenuOpen(false)
    setChatId('')
    setMessages([])
    setAgentRuns([])
    setAgentLog('')
    setAgentFiles([])
    setCanvasText('')
    setInput('')
    setError('')
    if (sessionUser) window.localStorage.setItem(`bag-v1:mode:${sessionUser.id}`, next)
    const saved = sessionUser && window.localStorage.getItem(`bag-v1:active-chat:${sessionUser.id}${next === 'agent' ? ':agent' : ''}`)
    const candidates = threads.filter((thread) => (thread.kind ?? 'chat') === next)
    const target = candidates.find((thread) => thread.id === saved) ?? candidates[0]
    if (target) void loadConversation(target.id, next)
    else {
      ++conversationRequestRef.current
      setIsLoadingConversation(false)
      setChatId('')
      setMessages([])
      setAgentRuns([])
      setAgentLog('')
      setAgentFiles([])
      setWorkspace('')
      setCanvasText('')
      setInput('')
      setError('')
    }
  }

  useEffect(() => {
    if (mode !== 'agent' || !workspace.trim()) {
      setAgentFiles([])
      return
    }
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      void fetch(agentServiceUrl(`/files?workspace=${encodeURIComponent(workspace)}`), { signal: controller.signal })
        .then((response) => response.ok ? response.json() : null)
        .then((payload) => { if (!controller.signal.aborted) setAgentFiles(Array.isArray(payload?.entries) ? payload.entries : []) })
        .catch(() => { if (!controller.signal.aborted) setAgentFiles([]) })
    }, 400)
    return () => { window.clearTimeout(timer); controller.abort() }
  }, [mode, workspace])

  useEffect(() => {
    const tauri = (window as unknown as { __TAURI__?: { core?: { invoke?: unknown } } }).__TAURI__
    setIsDesktopShell(Boolean(tauri?.core?.invoke))
  }, [])

  const pickWorkspaceFolder = async () => {
    setIsPickingFolder(true)
    setError('')
    try {
      const response = await fetch(agentServiceUrl('/pick-folder'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ initialDir: workspace || undefined }),
      })
      const payload = (await response.json().catch(() => ({}))) as { path?: string; error?: string }
      if (!response.ok || payload.error) {
        setError(payload.error || 'Could not open the folder picker.')
        return
      }
      if (payload.path) {
        setWorkspace(payload.path)
      }
    } catch {
      setError(`Folder picker needs the local Agent service (${agentServiceUrl()}).`)
    } finally {
      setIsPickingFolder(false)
    }
  }

  const addOllamaModel = async (rawName: string) => {
    const name = rawName.trim()
    if (!name) return
    const existing = (settings.ollamaModels ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)
    if (existing.includes(name)) {
      setNewOllamaModel('')
      return
    }
    await saveSetting('ollamaModels', [...existing, name].join(','))
    setNewOllamaModel('')
  }

  const removeOllamaModel = async (name: string) => {
    const next = (settings.ollamaModels ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item && item !== name)
    await saveSetting('ollamaModels', next.join(','))
  }

  const fetchOllamaModels = async () => {
    setOllamaStatus('Fetching from Ollama…')
    try {
      const response = await fetch(apiUrl('/api/ollama/models'))
      const payload = (await response.json().catch(() => ({}))) as {
        models?: string[]
        details?: OllamaModelDetail[]
        error?: string
      }
      if (!response.ok) {
        setOllamaStatus(payload.error || 'Could not reach Ollama.')
        return
      }
      const found = payload.models ?? []
      if (Array.isArray(payload.details)) {
        const next: Record<string, OllamaModelDetail> = {}
        for (const detail of payload.details) {
          if (detail && typeof detail.name === 'string') next[detail.name] = detail
        }
        setOllamaDetails(next)
        try {
          window.localStorage.setItem('bag-v2:ollama-details', JSON.stringify(next))
        } catch {
          // Ignore cache write errors.
        }
      }
      if (found.length === 0) {
        setOllamaStatus('Ollama is running but has no models yet (try: ollama pull llama3.2).')
        return
      }
      const existing = (settings.ollamaModels ?? '')
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean)
      const merged = Array.from(new Set([...existing, ...found]))
      await saveSetting('ollamaModels', merged.join(','))
      const detailMap = new Map((payload.details ?? []).map((detail) => [detail.name, detail]))
      const agentReady = found.filter((name) => (detailMap.get(name) ?? detailMap.get(`${name}:latest`))?.agentCapable).length
      setOllamaStatus(
        `Added ${merged.length - existing.length} new model(s) from Ollama` +
          (agentReady > 0 ? ` · ${agentReady} support Agent tool calling.` : '.'),
      )
    } catch {
      setOllamaStatus('Could not reach the Ollama endpoint.')
    }
  }

  useEffect(() => {
    if (!visibleModelOptions.some((option) => option.id === model)) {
      if (visibleModelOptions[0]) setModel(visibleModelOptions[0].id)
    }
  }, [model, visibleModelOptions])

  useEffect(() => {
    const compact = window.matchMedia('(max-width: 980px)')
    const updateSidebar = () => {
      setIsSidebarOpen(!compact.matches)
      setIsInspectorOpen(!compact.matches)
    }
    updateSidebar()
    compact.addEventListener('change', updateSidebar)
    return () => compact.removeEventListener('change', updateSidebar)
  }, [])

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Element)) return
      if (!target.closest('.model-picker')) setIsModelMenuOpen(false)
      if (!target.closest('.composer')) setIsToolMenuOpen(false)
      if (!target.closest('.menu-popover, .thread-more')) setThreadMenuOpen(false)
    }
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setThreadMenuOpen(false)
      setIsSettingsOpen(false)
      setActiveToolPanel(null)
      if (window.matchMedia('(max-width: 980px)').matches) setIsSidebarOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onEscape)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onEscape)
    }
  }, [])

  useEffect(() => {
    if (!isModelMenuOpen && !isToolMenuOpen && !isAuthMenuOpen) {
      return
    }

    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsModelMenuOpen(false)
        setIsToolMenuOpen(false)
        setIsAuthMenuOpen(false)
        setActiveToolPanel(null)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isAuthMenuOpen, isModelMenuOpen, isToolMenuOpen])

  useEffect(() => {
    let cancelled = false

    const bootstrap = async () => {
      setIsSessionLoading(true)
      setIsWorkspaceLoading(true)

      let resolvedSessionUser: SessionUser | null = null
      try {
        const response = await fetch(apiUrl('/api/auth/me'))
        if (response.ok) {
          const payload = (await response.json()) as { user: SessionUser | null }
          resolvedSessionUser = payload.user
          if (!cancelled) {
            setSessionUser(payload.user)
          }
        }
      } catch {
        resolvedSessionUser = null
        if (!cancelled) {
          setSessionUser(null)
        }
      }

      // Guest preview: restore a stored guest token as a synthetic user.
      // Guests can chat with Llama 3.1 8B only; Agent stays locked.
      if (!resolvedSessionUser) {
        const storedGuestToken = window.localStorage.getItem('bag-v2:guest-token')
        if (storedGuestToken) {
          resolvedSessionUser = { id: 'guest', email: 'guest@bag-v2.local', name: 'Guest', picture: null }
          if (!cancelled) {
            setGuestToken(storedGuestToken)
            setIsGuest(true)
            setSessionUser(resolvedSessionUser)
          }
        }
      }

      const resolvedUserId = resolvedSessionUser?.id || crypto.randomUUID()
      const initialMode = resolvedSessionUser && window.localStorage.getItem(`bag-v1:mode:${resolvedUserId}`) === 'agent' ? 'agent' : 'chat'
      const nextChatId = resolvedSessionUser
        ? window.localStorage.getItem(`bag-v1:active-chat:${resolvedUserId}${initialMode === 'agent' ? ':agent' : ''}`) || ''
        : ''

      if (!cancelled) {
        setUserId(resolvedUserId)
        setMode(initialMode)
        setChatId(nextChatId)
        setIsSessionLoading(false)
      }

      if (!resolvedSessionUser) {
        if (!cancelled) {
          setMessages([])
          setThreads([])
          setMemory([])
          setInput('')
          setWebSearchEnabled(false)
          setModel(DEFAULT_MODEL)
          setCanvasText('')
          setActiveToolPanel(null)
          setIsWorkspaceLoading(false)
        }
        return
      }

      try {
        const response = await fetch(apiUrl('/api/conversations'))
        if (response.ok) {
          const payload = (await response.json()) as {
            threads?: ConversationThread[]
            memory?: MemoryItem[]
            activeChatId?: string
          }

          const availableThreads = Array.isArray(payload.threads) ? payload.threads : []
          const availableMemory = Array.isArray(payload.memory) ? payload.memory : []
          const modeThreads = availableThreads.filter((thread) => (thread.kind ?? 'chat') === initialMode)
          const resolvedThreadId =
            modeThreads.some((thread) => thread.id === nextChatId)
              ? nextChatId
              : modeThreads[0]?.id || ''

          if (!cancelled) {
            setThreads(availableThreads)
            setMemory(availableMemory)
            setChatId(resolvedThreadId)
            window.localStorage.setItem(`bag-v1:active-chat:${resolvedUserId}${initialMode === 'agent' ? ':agent' : ''}`, resolvedThreadId)
          }

          if (initialMode === 'agent' && resolvedThreadId) {
            const response = await fetch(apiUrl(`/api/agent/runs?chatId=${encodeURIComponent(resolvedThreadId)}`))
            if (response.ok && !cancelled) {
              const payload = await response.json() as { runs: AgentRun[] }
              const runs = payload.runs ?? []
              setAgentRuns(runs)
              setAgentLog(runs.length ? JSON.stringify(runs.at(-1)?.log ?? [], null, 2) : '')
              setWorkspace(runs.at(-1)?.workspace || modeThreads.find((thread) => thread.id === resolvedThreadId)?.workspace || '')
              setMessages(runs.flatMap((run) => [
                { role: 'user' as const, content: run.prompt }, { role: 'assistant' as const, content: run.reply },
              ]))
            }
          }
          const historyResponse = resolvedThreadId && initialMode === 'chat' ? await fetch(
            apiUrl(`/api/history?chatId=${encodeURIComponent(resolvedThreadId)}`),
          ) : null
          if (historyResponse?.ok) {
            const historyPayload = (await historyResponse.json()) as {
              entries?: Array<{ role: 'user' | 'assistant'; content: string }>
            }

            if (!cancelled) {
              const entries = Array.isArray(historyPayload.entries)
                ? historyPayload.entries.map((entry) => ({
                    role: entry.role,
                    content: entry.content,
                  }))
                : []

              setMessages(entries)
              setCanvasText(entries.filter((entry) => entry.role === 'assistant').at(-1)?.content ?? '')
            }
          }
          if (!cancelled) await loadSettings(resolvedUserId, initialMode)
        }
      } catch {
        // Ignore workspace errors.
      } finally {
        if (!cancelled) {
          setIsWorkspaceLoading(false)
        }
      }
    }

    void bootstrap()

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const previousCount = lastMessageCountRef.current
    const nextCount = messages.length
    lastMessageCountRef.current = nextCount

    if (nextCount <= previousCount) {
      return
    }

    messagesEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end', inline: 'nearest' })
  }, [messages])

  // Keep async voice-loop callbacks in sync with the latest state.
  useEffect(() => {
    recordingRef.current = isRecordingVoice
  }, [isRecordingVoice])
  useEffect(() => {
    sendingRef.current = isSending
  }, [isSending])
  useEffect(() => {
    speakingRef.current = isSpeaking
  }, [isSpeaking])
  useEffect(() => {
    voiceModeRef.current = isVoiceMode
  }, [isVoiceMode])

  // Escape closes the Voice Room.
  useEffect(() => {
    if (!isVoiceMode) {
      return
    }
    const onVoiceKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        setVoiceMode(false)
      }
    }
    window.addEventListener('keydown', onVoiceKeyDown)
    return () => window.removeEventListener('keydown', onVoiceKeyDown)
  }, [isVoiceMode])

  useEffect(() => {
    return () => {
      window.speechSynthesis.cancel()
      const source = voiceSourceRef.current
      if (source) {
        try {
          source.stop()
        } catch {
          // Already stopped.
        }
      }
      void voiceCtxRef.current?.close()
    }
  }, [])

  const stopVoicePlayback = () => {
    const source = voiceSourceRef.current
    if (source) {
      try {
        source.stop()
      } catch {
        // Already stopped.
      }
      source.disconnect()
      voiceSourceRef.current = null
    }
    setIsSpeaking(false)
  }

  const speak = async (text: string, voiceModel?: string) => {
    if (!text.trim()) {
      return
    }
    // A new reply always wins — cut off stale audio instead of silently dropping the reply.
    if (speakingRef.current) {
      stopVoicePlayback()
    }

    const ctx = getVoiceAudioContext()
    if (!ctx) {
      setError('Audio playback is not supported in this browser.')
      return
    }
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume()
      } catch {
        // Fall through; play() below will report the real problem.
      }
    }

    setIsSpeaking(true)
    try {
      const response = await fetch(apiUrl('/api/tts'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model: voiceModel ?? ttsModel }),
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string }
        throw new Error(payload.error ?? 'TTS request failed')
      }

      // Play through Web Audio rather than a fresh <audio> element: the
      // AudioContext was resumed inside the user's click, so hands-free
      // playback is not blocked by autoplay policy.
      const encoded = await response.arrayBuffer()
      const audioBuffer = await ctx.decodeAudioData(encoded.slice(0))
      const source = ctx.createBufferSource()
      source.buffer = audioBuffer
      source.connect(ctx.destination)
      voiceSourceRef.current = source

      source.onended = () => {
        if (voiceSourceRef.current === source) {
          voiceSourceRef.current = null
        }
        setIsSpeaking(false)
        scheduleHandsFreeRestart()
      }

      source.start()
    } catch (error) {
      voiceSourceRef.current = null
      setIsSpeaking(false)
      if (voiceModeRef.current) {
        setError(error instanceof Error ? error.message : 'Audio playback failed.')
      }
      scheduleHandsFreeRestart()
    }
  }

  type WindowWithAudio = Window & {
    webkitAudioContext?: typeof AudioContext
  }

  // A single long-lived AudioContext, created and resumed inside the user's
  // click. Every later reply plays through it, which is what keeps hands-free
  // playback out of the autoplay-policy block.
  const getVoiceAudioContext = (): AudioContext | null => {
    if (typeof window === 'undefined') {
      return null
    }
    if (voiceCtxRef.current) {
      return voiceCtxRef.current
    }
    try {
      const audioWindow = window as WindowWithAudio
      const Ctx = window.AudioContext ?? audioWindow.webkitAudioContext
      if (!Ctx) {
        return null
      }
      voiceCtxRef.current = new Ctx()
      return voiceCtxRef.current
    } catch {
      return null
    }
  }

  const unlockAudio = () => {
    const ctx = getVoiceAudioContext()
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume()
    }
  }

  const stripMarkdownForSpeech = (markdown: string) =>
    markdown
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/^(\s*[-*+]\s+|\s*\d+[.)]\s+)/gm, '')
      .replace(/[*_~>|#]/g, '')
      .replace(/\s+/g, ' ')
      .trim()

  const startListening = () => {
    const speechWindow = window as WindowWithSpeech
    const Recognition = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition

    if (!Recognition) {
      setError('Speech recognition is not supported in this browser.')
      return
    }

    const recognition = new Recognition()
    recognition.lang = 'en-US'
    recognition.continuous = false
    recognition.interimResults = true

    recognition.onresult = (event) => {
      const transcript = Array.from(event.results)
        .map((result) => result[0]?.transcript ?? '')
        .join('')
      setInput(transcript.trim())
    }

    recognition.onend = () => {
      setIsListening(false)
      recognitionRef.current = null
    }

    recognitionRef.current = recognition
    setError('')
    setIsListening(true)
    recognition.start()
  }

  const stopListening = () => {
    recognitionRef.current?.stop()
    recognitionRef.current = null
    setIsListening(false)
  }

  const toggleListening = () => {
    if (isListening) {
      stopListening()
      return
    }

    startListening()
  }

  const MAX_VOICE_TURN_MS = 30000

// On-device Whisper, loaded lazily and only when every server-side provider
// has already failed. Costs $0, keeps audio on the device, needs WebGPU or
// falls back to WASM. Model weights are cached by the browser after first use.
const BROWSER_STT_MODEL = 'onnx-community/whisper-tiny.en'
const browserSttPipelineRef = useRef<{
  transcribe: (
    audio: Float32Array,
    options: Record<string, unknown>,
  ) => Promise<{ text: string }>
  dispose?: () => Promise<void>
} | null>(null)
const browserSttLoadingRef = useRef<Promise<boolean> | null>(null)

async function getBrowserSttPipeline() {
  if (browserSttPipelineRef.current) {
    return browserSttPipelineRef.current
  }
  if (browserSttLoadingRef.current) {
    return (await browserSttLoadingRef.current) ? browserSttPipelineRef.current : null
  }

  browserSttLoadingRef.current = (async () => {
    try {
      const { pipeline, env } = await import('@huggingface/transformers')
      // Keep weights in the browser Cache API rather than the server.
      env.allowLocalModels = false

      const audioWindow = window as Window & {
        navigator?: Navigator & { gpu?: unknown }
      }
      const hasWebGpu = Boolean(audioWindow.navigator?.gpu)
      const device = hasWebGpu ? 'webgpu' : 'wasm'

      const transcriber = await pipeline('automatic-speech-recognition', BROWSER_STT_MODEL, {
        device,
        dtype: hasWebGpu ? 'fp32' : 'q8',
      })

      browserSttPipelineRef.current = transcriber as unknown as {
        transcribe: (audio: Float32Array, options: Record<string, unknown>) => Promise<{ text: string }>
        dispose?: () => Promise<void>
      }
      return true
    } catch {
      return false
    } finally {
      browserSttLoadingRef.current = null
    }
  })()

  return (await browserSttLoadingRef.current) ? browserSttPipelineRef.current : null
}

async function transcribeInBrowser(blob: Blob): Promise<string | null> {
  const transcriber = await getBrowserSttPipeline()
  if (!transcriber) {
    return null
  }

  // Decode whatever the browser recorded into mono float samples.
  const arrayBuffer = await blob.arrayBuffer()
  const audioWindow = globalThis as typeof globalThis & {
    AudioContext?: new () => AudioContext
  }
  const Ctx = audioWindow.AudioContext
  if (!Ctx) {
    return null
  }

  const ctx = new Ctx()
  let mono: Float32Array
  try {
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0))
    const left = decoded.getChannelData(0)
    const channels = decoded.numberOfChannels
    if (channels > 1) {
      const right = decoded.getChannelData(1)
      const mixed = new Float32Array(left.length)
      for (let i = 0; i < left.length; i += 1) {
        mixed[i] = (left[i] + right[i]) / 2
      }
      mono = mixed
    } else {
      mono = left
    }
  } finally {
    void ctx.close()
  }

  const output = await transcriber.transcribe(mono, { language: 'en', task: 'transcribe' })
  const text = (output?.text ?? '')
    .replace(/<\|[^|]*\|>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text || null
}

  const stopVoiceRecording = () => {
    voiceRecorderRef.current?.stop()
    voiceRecorderRef.current = null
    voiceStreamRef.current?.getTracks().forEach((track) => track.stop())
    voiceStreamRef.current = null
    setIsRecordingVoice(false)
  }

  const setVoiceMode = (enabled: boolean) => {
    // Bump the session so any scheduled hands-free restarts from a
    // previous session die instead of reopening the mic behind us.
    voiceSessionRef.current += 1
    if (!enabled) {
      if (isRecordingVoice) {
        // Discard the partial turn — clear chunks before stop() fires onstop.
        voiceChunksRef.current = []
        stopVoiceRecording()
      }
      stopVoicePlayback()
      setIsVoiceMode(false)
      setLiveUserText('')
      setLiveAssistantText('')
      return
    }
    // Entering voice mode — keep the user's selected TTS voice.
    setError('')
    setLiveUserText('')
    setLiveAssistantText('')
    setIsVoiceMode(true)
  }

  const startVoiceTurn = async (): Promise<boolean> => {
    // Mic-press-stops-playback (barge-in).
    if (speakingRef.current) {
      stopVoicePlayback()
    }
    if (recordingRef.current || sendingRef.current) {
      return false
    }

    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      setError('Microphone access was denied.')
      return false
    }

    const recorder = new MediaRecorder(stream)
    voiceChunksRef.current = []
    voiceStreamRef.current = stream
    voiceRecorderRef.current = recorder

    recorder.ondataavailable = (event) => {
      if (event.data.size > 0) {
        voiceChunksRef.current.push(event.data)
      }
    }
    recorder.onstop = () => {
      void finishVoiceTurn()
    }

    setError('')
    setIsRecordingVoice(true)
    recorder.start()
    // Hard cap per turn.
    window.setTimeout(() => {
      if (voiceRecorderRef.current === recorder) {
        stopVoiceRecording()
      }
    }, MAX_VOICE_TURN_MS)
    return true
  }

  const finishVoiceTurn = async () => {
    const chunks = voiceChunksRef.current
    voiceChunksRef.current = []
    voiceRecorderRef.current = null
    voiceStreamRef.current?.getTracks().forEach((track) => track.stop())
    voiceStreamRef.current = null
    setIsRecordingVoice(false)

    const blob = new Blob(chunks, { type: 'audio/webm' })
    if (blob.size === 0) {
      return
    }

    try {
      const form = new FormData()
      form.set('file', new File([blob], 'voice-turn.webm', { type: 'audio/webm' }))
      const response = await fetch(apiUrl('/api/stt'), {
        method: 'POST',
        body: form,
      })
      const payload = (await response.json().catch(() => ({}))) as {
        text?: string
        error?: string
        details?: string[]
      }
      if (!response.ok) {
        throw new Error(
          [payload.error ?? 'Transcription failed.', ...(payload.details ?? [])]
            .filter(Boolean)
            .join(' '),
        )
      }
      const transcript = (payload.text ?? '').trim()
      if (!transcript) {
        setError('Did not catch that — speak again.')
        scheduleHandsFreeRestart()
        return
      }
      setLiveUserText(transcript)
      setLiveAssistantText('')
      await submitChat(transcript)
    } catch (voiceError) {
      // Every server provider failed — try fully local, on-device Whisper.
      try {
        setError('Cloud transcription unavailable — transcribing on-device…')
        const local = await transcribeInBrowser(blob)
        if (local) {
          setLiveUserText(local)
          setLiveAssistantText('')
          setError('')
          await submitChat(local)
          return
        }
        throw voiceError
      } catch {
        setError(voiceError instanceof Error ? voiceError.message : 'Voice turn failed.')
        scheduleHandsFreeRestart()
      }
    }
  }

  const toggleVoiceTurn = () => {
    if (isRecordingVoice) {
      stopVoiceRecording()
      return
    }
    void startVoiceTurn()
  }

  // Hands-free loop: after the AI finishes speaking, reopen the mic
  // automatically. Retries cover the brief sending window; the session
  // guard makes sure a closed room never reopens itself.
  const scheduleHandsFreeRestart = (delayMs = 450) => {
    const session = voiceSessionRef.current
    window.setTimeout(() => {
      void restartHandsFreeLoop(session, 0)
    }, delayMs)
  }

  const restartHandsFreeLoop = async (session: number, attempt: number): Promise<void> => {
    if (session !== voiceSessionRef.current || !voiceModeRef.current) {
      return
    }
    const started = await startVoiceTurn()
    if (!started && attempt < 8 && session === voiceSessionRef.current && voiceModeRef.current) {
      window.setTimeout(() => {
        void restartHandsFreeLoop(session, attempt + 1)
      }, 600)
    }
  }

  const openFilePicker = () => {
    fileInputRef.current?.click()
  }

  const submitChat = async (
    nextMessage?: string,
    baseMessages?: ChatMessage[],
    options?: { compaction?: CompactionState | null },
  ) => {
    const messageText = (nextMessage ?? input).trim()
    if (!messageText || isSending || isLoadingConversation) {
      return
    }
    const history = baseMessages ?? messages

    if (mode === 'agent') {
      if (!agentModelProvider(model)) {
        setError('Select a coding model with tool support for Agent mode.')
        return
      }
      let mcpServers: Record<string, unknown> = {}
      try {
        if ((useWorkspaceAgents || selectedSkills.length || (useMcp && agentMode === 'build')) && !workspace.trim()) {
          setError('Choose a workspace before using instructions, skills or MCP tools.')
          return
        }
        if (useMcp && agentMode === 'build') {
          const parsed = JSON.parse(mcpConfig)
          if (!parsed || typeof parsed.mcpServers !== 'object' || !parsed.mcpServers || Array.isArray(parsed.mcpServers)) throw new Error('Use a JSON object with an mcpServers object.')
          mcpServers = parsed.mcpServers
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Invalid MCP configuration.')
        return
      }
      const nextMessages: ChatMessage[] = [...history, { role: 'user', content: messageText }]
      const agentChatId = chatId || crypto.randomUUID()
      setMessages(nextMessages)
      setInput('')
      setError('')
      setContextNotice('')
      setIsSending(true)
      setIsThinking(true)
      setAgentStatus('Agent working…')
      setLiveAgentPrompt(messageText)
      setAgentClock(Date.now())
      setLiveAgentStatus({ stage: 'starting', tool: null, args: {}, step: 0, startedAt: Date.now() })
      const controller = new AbortController()
      agentAbortRef.current = controller
      const runId = crypto.randomUUID()
      let polling = true
      let progressTimer: number | undefined
      setLiveAgentLog([])
      try {
        if (!chatId) {
          const create = await fetch(apiUrl('/api/conversations'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chatId: agentChatId, title: 'New chat', model, kind: 'agent', workspace }),
          })
          if (!create.ok) throw new Error('Could not create agent chat.')
          setChatId(agentChatId)
          if (sessionUser) window.localStorage.setItem(`bag-v1:active-chat:${sessionUser.id}:agent`, agentChatId)
        }
        const contextResponse = await fetch(apiUrl('/api/agent/context'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId: agentChatId, prompt: messageText }),
        })
        const context = contextResponse.ok ? await contextResponse.json() : { saved: [], past: [] }
        const provider = agentModelProvider(model)!
        const appToken = sessionUser ? window.localStorage.getItem(`bag-v2:app-token:${sessionUser.id}`) ?? '' : ''
        let apiKey =
          provider === 'ollama'
            ? ''
            : provider === 'bagfree'
              ? appToken
              : ''
        if (provider !== 'ollama' && provider !== 'bagfree') {
          const handleResponse = await fetch(apiUrl('/api/agent/key'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider }),
          })
          const handlePayload = handleResponse.ok ? await handleResponse.json() as { handle?: string } : null
          if (!handlePayload?.handle) {
            throw new Error('No saved API key for this provider. Add one in Settings.')
          }
          apiKey = handlePayload.handle
        }
        const helperModelId = helperModel.startsWith('ollama:')
          ? helperModel.slice('ollama:'.length)
          : helperModel
        const helperProvider = helperModel ? agentModelProvider(helperModel) : undefined
        let helperApiKey = ''
        if (helperModel && helperProvider && helperProvider !== 'ollama' && helperProvider !== 'bagfree') {
          const helperHandleResponse = await fetch(apiUrl('/api/agent/key'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider: helperProvider }),
          })
          const helperHandlePayload = helperHandleResponse.ok ? await helperHandleResponse.json() as { handle?: string } : null
          helperApiKey = helperHandlePayload?.handle ?? ''
        } else if (helperProvider === 'bagfree') {
          helperApiKey = appToken
        }
        if (provider === 'bagfree' && !apiKey) {
          throw new Error('No Bag-v2 free token found. Sign in again or regenerate it in Settings.')
        }
        // Ollama expects the bare model name (e.g. "lfm3:latest"), not the
        // picker's "ollama:" prefixed id.
        const agentModel = provider === 'ollama' && model.startsWith('ollama:')
          ? model.slice('ollama:'.length)
          : model
        progressTimer = window.setInterval(() => {
          void fetch(agentServiceUrl(`/agent/progress?runId=${runId}`), { signal: controller.signal })
            .then((r) => (r.ok ? r.json() : null))
            .then((p) => {
              if (!polling || !p) return
              if (Array.isArray(p.log)) {
                setLiveAgentLog(p.log)
                setAgentLog(JSON.stringify(p.log, null, 1))
              }
              if (p.active === false) return
              if (typeof p.stage === 'string') {
                setLiveAgentStatus({
                  stage: p.stage,
                  tool: typeof p.tool === 'string' ? p.tool : null,
                  args: p.args && typeof p.args === 'object' ? p.args : {},
                  step: Number(p.step) || 0,
                  startedAt: typeof p.startedAt === 'number' ? p.startedAt * 1000 : Date.now(),
                })
              }
              if (p.stage === 'tool' && typeof p.tool === 'string') {
                const detail = agentToolSummary(p.tool, p.args)
                setAgentStatus(`Working · ${p.tool}${detail ? ` · ${detail.slice(0, 60)}` : ''}`)
              } else if (p.stage === 'delegating') {
                setAgentStatus('Working · helper agents')
              } else if (p.stage === 'compacting') {
                setAgentStatus('Working · compacting context')
              } else if (p.stage === 'thinking') {
                setAgentStatus(Number(p.step) > 1 ? `Working · step ${Number(p.step)}` : 'Working · thinking')
              } else {
                setAgentStatus('Agent working…')
              }
            })
            .catch(() => {})
        }, 800)
        const response = await fetch(agentServiceUrl('/agent/run'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider,
            apiKey,
            model: agentModel,
            baseUrl: provider === 'bagfree' ? window.location.origin : settings.ollamaBaseUrl || 'http://127.0.0.1:11434',
            proxyUrl: window.location.origin,
            mode: agentMode,
            requireApproval: agentMode === 'build',
            prompt: messageText,
            workspace: workspace || undefined,
            history: history.slice(-16),
            context,
            workspaceOptions: { useAgents: useWorkspaceAgents, skills: selectedSkills },
            mcpServers,
            runId,
            swarm: { enabled: swarmEnabled && Boolean(workspace.trim()), helper: helperModel && helperProvider ? {
              model: helperModelId, provider: helperProvider,
              apiKey: helperApiKey,
            } : undefined },
          }),
          signal: controller.signal,
        })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error || 'Agent request failed.')
        const run: AgentRun = {
          prompt: messageText, reply: payload.reply || (payload.status === 'iter_limit' ? 'Task reached the iteration limit.' : 'Agent finished.'),
          log: Array.isArray(payload.log) ? payload.log : [], status: payload.status || 'done', workspace,
          ...(payload.usage && typeof payload.usage === 'object' ? {
            usage: {
              promptTokens: Number(payload.usage.promptTokens) || 0,
              completionTokens: Number(payload.usage.completionTokens) || 0,
              totalTokens: Number(payload.usage.totalTokens) || 0,
              calls: Number(payload.usage.calls) || 0,
              totalPromptTokens: Number(payload.usage.totalPromptTokens) || 0,
            },
          } : {}),
        }
        if (Array.isArray(payload.compactions) && payload.compactions.length > 0) {
          const summarized = payload.compactions.reduce(
            (sum: number, item: { compactedCount?: number }) => sum + (Number(item?.compactedCount) || 0), 0)
          setContextNotice(`Context compacted — ${summarized} earlier step${summarized === 1 ? '' : 's'} summarized during this run.`)
        }
        setAgentLog(JSON.stringify(run.log, null, 1))
        setAgentStatus(run.status)
        setAgentRuns((prev) => [...prev, run])
        if (workspace) {
          try {
            const filesResponse = await fetch(agentServiceUrl(`/files?workspace=${encodeURIComponent(workspace)}`))
            const filesPayload = await filesResponse.json()
            setAgentFiles(Array.isArray(filesPayload.entries) ? filesPayload.entries : [])
          } catch {}
        }
        const reply = run.reply
        setMessages([...nextMessages, { role: 'assistant', content: reply }])
        setCanvasText(reply)
        try {
          const saved = await fetch(apiUrl('/api/agent/runs'), {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ chatId: agentChatId, model, run }),
          })
          if (!saved.ok) throw new Error('Save failed')
          void syncWorkspace(agentChatId)
        } catch {
          setError('Agent finished, but its history could not be saved.')
        }
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          setAgentStatus('Stopped waiting')
          setAgentRuns((prev) => [...prev, { prompt: messageText, reply: 'Stopped waiting. The local task may still be running.', log: [], status: 'waiting stopped', workspace }])
          return
        }
        setAgentStatus('Unavailable')
        const message = error instanceof Error ? error.message : 'Agent service unavailable.'
        setError(message === 'Failed to fetch' ? 'Could not reach the local Agent service.' : message)
        setMessages(nextMessages)
      } finally {
        polling = false
        if (progressTimer !== undefined) window.clearInterval(progressTimer)
        setLiveAgentLog([])
        setLiveAgentStatus(null)
        setLiveAgentPrompt('')
        setIsSending(false)
        setIsThinking(false)
        void refreshFreeUsage()
      }
      return
    }

    const activeChatId = chatId || crypto.randomUUID()

    const outboundAttachments = attachments
    const nextMessages: ChatMessage[] = [...history, { role: 'user', content: messageText }]
    setMessages(nextMessages)
    setInput('')
    setError('')
    setDocumentNotice('')
    setContextNotice('')
    setIsSending(true)
    setIsThinking(true)
    const effectiveCompaction = options?.compaction !== undefined ? options.compaction : activeCompaction
    const compactionOffset = effectiveCompaction && effectiveCompaction.compactedCount <= history.length
      ? effectiveCompaction.compactedCount
      : 0
    const outboundMessages = compactionOffset > 0 ? nextMessages.slice(compactionOffset) : nextMessages

    try {
      if (!chatId) {
        const createResponse = await fetch(apiUrl('/api/conversations'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chatId: activeChatId, title: 'New chat', model }),
        })
        if (!createResponse.ok) throw new Error('Could not create this chat. Please try again.')
        setChatId(activeChatId)
        if (sessionUser) window.localStorage.setItem(`bag-v1:active-chat:${sessionUser.id}`, activeChatId)
      }
      const response = await fetch(apiUrl('/api/chat'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(isGuest && guestToken ? { Authorization: `Bearer ${guestToken}` } : {}),
        },
        body: JSON.stringify({
          model,
          webSearchEnabled: canUseAdvancedTools && webSearchEnabled,
          userId,
          userEmail: sessionUser?.email ?? '',
          chatId: activeChatId,
          messages: outboundMessages,
          ...(compactionOffset > 0 && effectiveCompaction ? { compactedSummary: effectiveCompaction.summary } : {}),
          attachments: outboundAttachments,
        }),
      })

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string }
        throw new Error(payload.error ?? 'Chat request failed.')
      }

      const compactionHeader = response.headers.get('x-bag-compaction')
      const compactionInfo = compactionHeader ? decodeCompaction(compactionHeader) : null
      if (compactionInfo) {
        const nextCompaction: CompactionState = {
          summary: compactionInfo.summary,
          compactedCount: compactionOffset + compactionInfo.compactedCount,
          before: compactionInfo.before,
          after: compactionInfo.after,
          at: new Date().toISOString(),
        }
        setCompaction(nextCompaction)
        try {
          window.localStorage.setItem(`bag-v2:compaction:${activeChatId}`, JSON.stringify(nextCompaction))
        } catch {
          // Storage may be unavailable; compaction still applies to this session.
        }
        setContextNotice(
          `Context compacted — ${compactionInfo.compactedCount} earlier message${compactionInfo.compactedCount === 1 ? '' : 's'} summarized to free ~${formatTokenCount(Math.max(0, compactionInfo.before - compactionInfo.after))} tokens.`,
        )
      }

      if (!response.body) {
        const payload = (await response.json().catch(() => ({}))) as { reply?: string }
        const reply = payload.reply ?? ''
        setIsThinking(false)
        if (reply) {
          setMessages((current) => [...current, { role: 'assistant', content: reply }])
          if (voiceModeRef.current) {
            setLiveAssistantText(reply)
          }
          setCanvasText(reply)
          const askedFormat = detectDocumentFormat(messageText)
          if (askedFormat) {
            void exportDocument(askedFormat, reply, messageText.split('\n')[0].slice(0, 80))
          }
          // Voice mode: auto-speak every reply.
          if (isVoiceMode) {
            const speech = stripMarkdownForSpeech(reply)
            if (speech) {
              void speak(speech)
            }
          }
        }
        if (outboundAttachments.length > 0) {
          clearAttachments()
        }
        if (sessionUser?.id) {
          void syncWorkspace(activeChatId)
        }
        return
      }

      setMessages((current) => [...current, { role: 'assistant', content: '' }])

      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let assistantText = ''
      let hasFirstChunk = false

      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }

        assistantText += decoder.decode(value, { stream: true })
        if (!hasFirstChunk) {
          hasFirstChunk = true
          setIsThinking(false)
        }

        setMessages((current) =>
          current.map((message, index) => {
            if (index !== current.length - 1 || message.role !== 'assistant') {
              return message
            }

            return {
              ...message,
              content: assistantText,
            }
          }),
        )
        if (voiceModeRef.current) {
          setLiveAssistantText(assistantText)
        }
      }

      assistantText += decoder.decode()
      const finalReply = assistantText.trim()
      setIsThinking(false)

      setMessages((current) =>
        current.map((message, index) => {
          if (index !== current.length - 1 || message.role !== 'assistant') {
            return message
          }

          return {
            ...message,
            content: finalReply,
          }
        }),
      )
      if (voiceModeRef.current) {
        setLiveAssistantText(finalReply)
      }

      if (finalReply) {
        setCanvasText(finalReply)
        const askedFormat = detectDocumentFormat(messageText)
        if (askedFormat) {
          void exportDocument(askedFormat, finalReply, messageText.split('\n')[0].slice(0, 80))
        }
        // Voice mode: auto-speak every reply.
        if (isVoiceMode) {
          const speech = stripMarkdownForSpeech(finalReply)
          if (speech) {
            void speak(speech)
          }
        }
      }

      if (outboundAttachments.length > 0) {
        clearAttachments()
      }

      if (sessionUser?.id) {
        void syncWorkspace(activeChatId)
      }
    } catch (chatError) {
      setIsThinking(false)
      setError(chatError instanceof Error ? chatError.message : 'Something went wrong.')
      // Keep a hands-free voice session alive — reopen the mic so the user can retry by speaking.
      scheduleHandsFreeRestart()
    } finally {
      setIsThinking(false)
      setIsSending(false)
      void refreshFreeUsage()
    }
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    await submitChat()
  }

  const handleComposerKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey) {
      return
    }

    event.preventDefault()
    void submitChat()
  }

  const startEditMessage = (index: number) => {
    if (isSending || isLoadingConversation) return
    setEditingIndex(index)
    setEditingText(messages[index]?.content ?? '')
    setEditingAgentRun(null)
    setEditingAgentText('')
  }

  const cancelEditMessage = () => {
    setEditingIndex(null)
    setEditingText('')
  }

  const saveEditedMessage = async () => {
    if (editingIndex === null || isSending) return
    const index = editingIndex
    const newText = editingText.trim()
    if (!newText) return
    setEditingIndex(null)
    setEditingText('')
    const kept = messages.slice(0, index)
    if (sessionUser?.id && !isGuest && chatId) {
      const response = await fetch(apiUrl(`/api/conversations/${chatId}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepMessages: index }),
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string }
        setError(payload.error || 'Could not edit this message.')
        return
      }
    }
    let nextCompaction = compaction
    if (chatId && compaction && compaction.compactedCount > index) {
      nextCompaction = null
      setCompaction(null)
      try {
        window.localStorage.removeItem(`bag-v2:compaction:${chatId}`)
      } catch {
        // Ignore storage errors.
      }
    }
    setMessages(kept)
    setFeedbackSent(new Set())
    setContextNotice('')
    await submitChat(newText, kept, {
      compaction: nextCompaction && nextCompaction.compactedCount <= kept.length ? nextCompaction : null,
    })
  }

  const revertChatTo = async (index: number) => {
    if (isSending || isLoadingConversation) return
    const keepCount = index + 1
    if (!window.confirm('Revert to this message? Everything after it will be removed.')) return
    if (sessionUser?.id && !isGuest && chatId) {
      const response = await fetch(apiUrl(`/api/conversations/${chatId}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepMessages: keepCount }),
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string }
        setError(payload.error || 'Could not revert this conversation.')
        return
      }
    }
    const kept = messages.slice(0, keepCount)
    setMessages(kept)
    setFeedbackSent(new Set())
    setCanvasText(kept.filter((message) => message.role === 'assistant').at(-1)?.content ?? '')
    if (chatId && compaction && compaction.compactedCount > keepCount) {
      setCompaction(null)
      try {
        window.localStorage.removeItem(`bag-v2:compaction:${chatId}`)
      } catch {
        // Ignore storage errors.
      }
    }
    setContextNotice('')
    setEditingIndex(null)
    setEditingText('')
    if (sessionUser?.id && !isGuest && chatId) void syncWorkspace(chatId)
  }

  const startEditAgentRun = (index: number) => {
    if (isSending) return
    setEditingAgentRun(index)
    setEditingAgentText(agentRuns[index]?.prompt ?? '')
    setEditingIndex(null)
    setEditingText('')
  }

  const saveEditedAgentRun = async () => {
    if (editingAgentRun === null || isSending) return
    const index = editingAgentRun
    const newPrompt = editingAgentText.trim()
    if (!newPrompt) return
    setEditingAgentRun(null)
    setEditingAgentText('')
    const keptRuns = agentRuns.slice(0, index)
    if (sessionUser?.id && !isGuest && chatId) {
      const response = await fetch(apiUrl(`/api/conversations/${chatId}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepRuns: index }),
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string }
        setError(payload.error || 'Could not edit this task.')
        return
      }
    }
    const rebuilt = keptRuns.flatMap((run): ChatMessage[] => [
      { role: 'user', content: run.prompt },
      { role: 'assistant', content: run.reply },
    ])
    setAgentRuns(keptRuns)
    setMessages(rebuilt)
    setAgentLog(keptRuns.length ? JSON.stringify(keptRuns.at(-1)?.log ?? [], null, 1) : '')
    setContextNotice('')
    await submitChat(newPrompt, rebuilt)
  }

  const revertAgentTo = async (index: number) => {
    if (isSending) return
    const keepRuns = index + 1
    if (!window.confirm('Revert to this task? Later tasks will be removed.')) return
    if (sessionUser?.id && !isGuest && chatId) {
      const response = await fetch(apiUrl(`/api/conversations/${chatId}`), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keepRuns }),
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string }
        setError(payload.error || 'Could not revert the agent history.')
        return
      }
    }
    const keptRuns = agentRuns.slice(0, keepRuns)
    const rebuilt = keptRuns.flatMap((run): ChatMessage[] => [
      { role: 'user', content: run.prompt },
      { role: 'assistant', content: run.reply },
    ])
    setAgentRuns(keptRuns)
    setMessages(rebuilt)
    setAgentLog(keptRuns.length ? JSON.stringify(keptRuns.at(-1)?.log ?? [], null, 1) : '')
    setAgentStatus(keptRuns.at(-1)?.status || '')
    setCanvasText(keptRuns.at(-1)?.reply ?? '')
    setContextNotice('')
    setEditingAgentRun(null)
    setEditingAgentText('')
    if (sessionUser?.id && !isGuest && chatId) void syncWorkspace(chatId)
  }

  const handleAttachmentPick = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    if (files.length === 0) {
      return
    }

    for (const file of files) {
      const id = crypto.randomUUID()
      const placeholder: UploadedFile = {
        id,
        name: file.name,
        type: file.type || 'application/octet-stream',
        content: '',
        size: file.size,
        analyzing: ANALYZABLE_EXT.test(file.name),
      }
      setAttachments((current) => [...current, placeholder].slice(-8))
      try {
        if (placeholder.analyzing) {
          const form = new FormData()
          form.append('file', file)
          const response = await fetch(apiUrl('/api/documents/analyze'), { method: 'POST', body: form, headers: isGuest && guestToken ? { Authorization: `Bearer ${guestToken}` } : undefined })
          const payload = (await response.json().catch(() => ({}))) as {
            error?: string; text?: string; format?: string; pages?: number; slides?: number; sheets?: number
          }
          if (!response.ok) throw new Error(payload.error || 'Analysis failed.')
          const meta = [
            payload.format?.toUpperCase(),
            payload.pages ? `${payload.pages} page(s)` : '',
            payload.slides ? `${payload.slides} slide(s)` : '',
            payload.sheets ? `${payload.sheets} sheet(s)` : '',
          ].filter(Boolean).join(', ')
          placeholder.content = `[Analyzed ${meta || 'file'}: ${file.name}]\n${(payload.text || '').slice(0, MAX_ATTACHMENT_CHARS)}`
          placeholder.kind = payload.format
        } else {
          placeholder.content = (await file.text()).slice(0, MAX_ATTACHMENT_CHARS)
          placeholder.kind = 'text'
        }
        placeholder.analyzing = false
        setAttachments((current) => current.map((a) => a.id === id ? { ...placeholder } : a))
      } catch (error) {
        setAttachments((current) => current.filter((a) => a.id !== id))
        setError(error instanceof Error ? `Could not analyze ${file.name}: ${error.message}` : `Unable to read ${file.name}.`)
      }
    }

    event.target.value = ''
  }

  const removeAttachment = (attachmentId: string) => {
    setAttachments((current) => current.filter((attachment) => attachment.id !== attachmentId))
  }

  const clearAttachments = () => {
    setAttachments([])
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const copyMessage = async (content: string) => {
    await navigator.clipboard.writeText(content)
  }

  const copyCanvas = async () => {
    await navigator.clipboard.writeText(canvasText || messages.at(-1)?.content || '')
  }

  const saveBlob = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.click()
    URL.revokeObjectURL(url)
  }

  const downloadBlob = (content: string, filename: string, type: string) => {
    saveBlob(new Blob([content], { type }), filename)
  }

  const downloadTextFile = () => {
    const baseName = normalizeFilename(canvasText.split('\n')[0] ?? 'bag-v2')
    downloadBlob(canvasText || '', `${baseName}.txt`, 'text/plain;charset=utf-8')
  }

  const [documentNotice, setDocumentNotice] = useState('')

  const exportDocument = async (
    format: 'pdf' | 'docx' | 'pptx' | 'xlsx',
    content?: string,
    title?: string,
    notify = true,
  ) => {
    const text = (content ?? canvasText ?? '').trim()
    if (!text && !title) return
    try {
      const response = await fetch(apiUrl('/api/documents/generate'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(isGuest && guestToken ? { Authorization: `Bearer ${guestToken}` } : {}) },
        body: JSON.stringify({
          format,
          title: title || text.split('\n')[0] || 'Bag-v2 Document',
          content: text,
          author: sessionUser?.email || 'Bag-v2',
        }),
      })
      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string }
        throw new Error(payload.error || 'Could not generate the document.')
      }
      const header = response.headers.get('x-bag-document')
      let filename = `Bag-v2 Document.${format}`
      let meta = ''
      if (header) {
        try {
          const parsed = JSON.parse(header) as { filename?: string; pages?: number; slides?: number; sheets?: number }
          if (parsed.filename) filename = parsed.filename
          meta = [parsed.pages ? `${parsed.pages} pages` : '', parsed.slides ? `${parsed.slides} slides` : '',
            parsed.sheets ? `${parsed.sheets} sheets` : ''].filter(Boolean).join(', ')
        } catch {
          // Ignore metadata parse issues.
        }
      }
      saveBlob(await response.blob(), filename)
      if (notify) setDocumentNotice(`Generated ${filename}${meta ? ` (${meta})` : ''} — download started.`)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Document generation failed.')
    }
  }

  /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
     Settings
     ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

  const loadSettings = async (userIdForModels?: string, initialMode: 'chat' | 'agent' = 'chat') => {
    try {
      const response = await fetch(apiUrl('/api/settings'))
      if (response.ok) {
        const payload = (await response.json()) as { settings: Record<string, string> }
        setSettings(payload.settings ?? {})
        // Hydrate local UI state from persisted settings
        if (payload.settings?.ttsModel) setTtsModel(payload.settings.ttsModel)
        if (payload.settings?.webSearchDefault !== undefined) {
          setWebSearchEnabled(payload.settings.webSearchDefault === 'true')
        }
        const savedModel = userIdForModels
          ? window.localStorage.getItem(`bag-v1:model:${userIdForModels}:${initialMode}`)
          : null
        if (initialMode === 'agent') {
          const choices = getAgentModelOptions([...getModelOptions(), ...ollamaModelOptions])
          setModel(choices.find((option) => option.id === savedModel)?.id ?? choices[0]?.id ?? DEFAULT_MODEL)
        } else {
          setModel(savedModel || payload.settings?.defaultModel || DEFAULT_MODEL)
        }
      }
    } catch {
      // Ignore settings load errors
    }
  }

  const saveSetting = async (key: string, value: string) => {
    if (!sessionUser?.id) return
    try {
      const response = await fetch(apiUrl('/api/settings'), {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings: { [key]: value } }),
      })
      if (!response.ok) throw new Error('Save failed')
      setSettings((prev) => {
        const next = { ...prev }
        if (/^apiKey/i.test(key)) {
          const flag = `has${key.charAt(0).toUpperCase()}${key.slice(1)}`
          next[flag] = value ? 'true' : 'false'
          if (value) next[`${key}Masked`] = `••••••••${value.slice(-4)}`
          else delete next[`${key}Masked`]
          delete next[key]
        } else {
          next[key] = value
        }
        return next
      })
      setSettingsNotice('')
    } catch {
      setSettingsNotice('Could not save settings. Please try again.')
    }
  }

  /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
     Feedback
     ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

  const sendFeedback = async (messageIndex: number, rating: 1 | -1) => {
    if (!sessionUser?.id || !chatId || feedbackSent.has(messageIndex)) return

    const result = await createFeedback(sessionUser.id, chatId, messageIndex, rating)
    if (result.ok) {
      setFeedbackSent((prev) => new Set(prev).add(messageIndex))
    }
  }

  /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
     Thread menu: rename / duplicate / delete
     ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

  const openThreadMenu = (threadId: string, x: number, y: number) => {
    setThreadMenuThreadId(threadId)
    setThreadMenuX(Math.max(8, Math.min(x, window.innerWidth - 184)))
    setThreadMenuY(Math.max(8, Math.min(y, window.innerHeight - 132)))
    setThreadMenuOpen(true)
  }

  const closeThreadMenu = () => setThreadMenuOpen(false)

  const handleRenameThread = async (newTitle: string) => {
    if (!threadMenuThreadId) return
    const result = await renameThread(sessionUser!.id, threadMenuThreadId, newTitle)
    if (result.ok) {
      void syncWorkspace()
      closeThreadMenu()
    } else {
      setError(result.error || 'Failed to rename chat.')
    }
  }

  const handleDuplicateThread = async () => {
    if (!threadMenuThreadId) return
    const result = await duplicateThread(sessionUser!.id, threadMenuThreadId)
    if (result.ok && result.threadId) {
      closeThreadMenu()
      await syncWorkspace(result.threadId)
      await loadConversation(result.threadId, mode)
    } else {
      setError(result.error || 'Failed to duplicate chat.')
    }
  }

  const handleDeleteThread = async () => {
    if (!threadMenuThreadId) return
    const result = await deleteThread(sessionUser!.id, threadMenuThreadId)
    if (result.ok) {
      closeThreadMenu()
      if (threadMenuThreadId === chatId) {
        ++conversationRequestRef.current
        setIsLoadingConversation(false)
        setMessages([])
        setInput('')
        setCanvasText('')
        setActiveToolPanel(null)
        setFeedbackSent(new Set())
        const nextThread = threads.find((thread) => thread.id !== threadMenuThreadId && (thread.kind ?? 'chat') === mode)
        if (nextThread) {
          await loadConversation(nextThread.id)
        } else {
          await startNewConversation()
        }
      }
      await syncWorkspace(undefined, undefined, true)
    } else {
      setError(result.error || 'Failed to delete chat.')
    }
  }

  /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
     Export
     ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

  const exportThread = async (format: 'json' | 'markdown' | 'pdf') => {
    if (!sessionUser?.id || !chatId) return
    setIsExporting(true)
    try {
      const response = await fetch(apiUrl(`/api/export/${chatId}?format=${format}`))
      if (!response.ok) throw new Error('Export failed')

      if (format === 'pdf') {
        // PDF is generated client-side from messages
        const payload = await response.json()
        const { messages } = payload as { messages: Array<{ role: string; content: string; model?: string; timestamp?: string }> }
        const { jsPDF } = await import('jspdf')
        const pdf = new jsPDF({ unit: 'pt', format: 'a4' })
        const margin = 42
        const width = pdf.internal.pageSize.getWidth() - margin * 2
        pdf.setFont('times', 'normal')
        pdf.setFontSize(12)
        let cursorY = margin

        pdf.text(`Bag-v2 Conversation Export`, margin, cursorY)
        cursorY += 24
        pdf.text(`Chat ID: ${chatId}`, margin, cursorY)
        cursorY += 16
        pdf.text(`Exported: ${new Date().toISOString()}`, margin, cursorY)
        cursorY += 24

        for (const msg of messages) {
          if (cursorY > pdf.internal.pageSize.getHeight() - margin) {
            pdf.addPage()
            cursorY = margin
          }
          const roleLabel = msg.role === 'user' ? 'You' : 'Bag-v2'
          pdf.text(`${roleLabel} ${msg.model ? `(model: ${msg.model})` : ''}`, margin, cursorY)
          cursorY += 14
          const lines = pdf.splitTextToSize(msg.content, width)
          for (const line of lines as string[]) {
            if (cursorY > pdf.internal.pageSize.getHeight() - margin) {
              pdf.addPage()
              cursorY = margin
            }
            pdf.text(line, margin, cursorY)
            cursorY += 16
          }
          cursorY += 14
        }

        pdf.save(`bag-v2-export-${chatId}.pdf`)
      } else {
        const blob = await response.blob()
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = `bag-v2-export-${chatId}.${format === 'json' ? 'json' : 'md'}`
        anchor.click()
        URL.revokeObjectURL(url)
      }
    } catch (exportError) {
      setError(exportError instanceof Error ? exportError.message : 'Export failed.')
    } finally {
      setIsExporting(false)
    }
  }

  const voicePhase = isRecordingVoice
    ? 'is-listening'
    : isThinking || isSending
      ? 'is-thinking'
      : isSpeaking
        ? 'is-speaking'
        : 'is-idle'
  const voiceStatusText = isRecordingVoice
    ? 'Listening…'
    : isThinking || isSending
      ? 'Thinking…'
      : isSpeaking
        ? 'Speaking — tap to interrupt'
        : error
          ? 'Tap the orb to try again'
          : 'Getting ready…'
  const voiceOrbLabel = isSpeaking
    ? 'Interrupt reply and speak'
    : isRecordingVoice
      ? 'Stop recording and send'
      : 'Start speaking'

  const handleOrbTap = () => {
    unlockAudio()
    if (isSpeaking) {
      stopVoicePlayback()
    }
    void toggleVoiceTurn()
  }

  const enterVoiceRoom = () => {
    if (!canUseAdvancedTools) {
      setError('Sign in to use voice conversation.')
      return
    }
    unlockAudio()
    setVoiceMode(true)
    void startVoiceTurn()
  }

  if (isSessionLoading) {
    return (
      <main className="boot-screen">
        <div className="boot-card">
          <Image src="/Bag-v2.png" alt="Bag-v2" width={40} height={40} priority />
          <LoaderCircle className="spin" size={17} />
          <span>Loading Bag-v2…</span>
        </div>
      </main>
    )
  }

  if (!sessionUser) {
    return (
      <main className="auth-screen">
        <div className="auth-glow" aria-hidden="true" />
        <section className="auth-card">
          <div className="auth-brand">
            <Image src="/Bag-v2.png" alt="Bag-v2" width={64} height={64} priority />
            <h1>Bag-v2</h1>
            <p>One workspace for chat and local agents.</p>
          </div>
          <div className="auth-tabs" role="tablist" aria-label="Authentication">
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'sign-in'}
              className={authMode === 'sign-in' ? 'on' : ''}
              onClick={() => setAuthMode('sign-in')}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMode === 'sign-up'}
              className={authMode === 'sign-up' ? 'on' : ''}
              onClick={() => setAuthMode('sign-up')}
            >
              Sign up
            </button>
          </div>
          <div className="auth-methods" role="tablist" aria-label="Sign-in method">
            <button
              type="button"
              role="tab"
              aria-selected={authMethod === 'code'}
              className={authMethod === 'code' ? 'on' : ''}
              onClick={() => setAuthMethod('code')}
            >
              Email code
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={authMethod === 'password'}
              className={authMethod === 'password' ? 'on' : ''}
              onClick={() => setAuthMethod('password')}
            >
              Password
            </button>
          </div>
          {authMethod === 'code' ? (
            <EmailOTPAuth
              className="auth-form"
              fullWidth
              onSuccess={async (signedInUser) => {
                setSessionUser(signedInUser)
                setUserId(signedInUser.id)
                window.location.reload()
              }}
            />
          ) : (
            <PasswordAuth
              className="auth-form"
              fullWidth
              mode={authMode}
              onSuccess={async (signedInUser) => {
                setSessionUser(signedInUser)
                setUserId(signedInUser.id)
                window.location.reload()
              }}
            />
          )}
          <p className="auth-foot">
            {authMethod === 'password'
              ? authMode === 'sign-up'
                ? 'Create your account with email + password.'
                : 'Use the password you set for this account.'
              : `Passwordless email code · ${authMode === 'sign-up' ? 'New accounts are created on first sign-in.' : 'Your history syncs to this account.'}`}
          </p>
          <button
            type="button"
            className="button button-ghost"
            onClick={() => void enterGuest()}
            disabled={guestBusy}
            style={{ width: '100%', marginTop: 8 }}
          >
            {guestBusy ? 'Starting preview…' : 'Continue as guest — Llama 3.1 8B preview'}
          </button>
          <p className="auth-foot">Guests can chat with Llama 3.1 8B only. Agent mode unlocks after sign-in.</p>
        </section>
      </main>
    )
  }

  return (
    <main className={`app ${isSidebarOpen ? 'sidebar-open' : 'sidebar-collapsed'}`} data-theme={settings.theme ?? 'dark'}>
      {isSidebarOpen && <button className="sidebar-backdrop" type="button" aria-label="Close sidebar" onClick={() => setIsSidebarOpen(false)} />}
      <aside className="sidebar" aria-label="Conversation sidebar">
        <div className="sidebar-top">
          <div className="brand-row">
            <div className="brand-logo" aria-hidden="true">
              <Image src="/Bag-v2.png" alt="" width={30} height={30} priority />
            </div>
            <span className="brand-name">BAG-V2</span>

            <button
              className="icon-btn"
              type="button"
              onClick={() => setIsSidebarOpen(false)}
              aria-label="Hide sidebar"
            >
              <Menu size={16} />
            </button>
          </div>
            <button className="new-chat-btn" type="button" disabled={isSending} onClick={() => {
            void startNewConversation()
            if (window.matchMedia("(max-width: 980px)").matches) setIsSidebarOpen(false)
          }}>
            <Plus size={16} /> New chat
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Workspace">
          <a href="/memory">
            <Brain size={15} /> Memory
          </a>
        </nav>

        <div className="sidebar-scroll">
          <div className="sidebar-label">History</div>
          <label className="history-search">
            <Search size={15} aria-hidden="true" />
            <input value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} placeholder="Search chats" aria-label="Search chats" maxLength={120} />
          </label>
          {isWorkspaceLoading ? (
            <div className="sidebar-empty">Loading conversations…</div>
          ) : historySearch.trim() && searchStatus ? (
            <div className="sidebar-empty" role="status">{searchStatus}</div>
          ) : (historySearch.trim() ? searchResults : threads).filter((thread) => (thread.kind ?? 'chat') === mode).length === 0 ? (
            <div className="sidebar-empty">{historySearch.trim() ? 'No matching chats.' : 'No chats yet. Start a new one.'}</div>
          ) : (
            (historySearch.trim() ? searchResults : threads).filter((thread) => (thread.kind ?? 'chat') === mode).map((thread) => {
              const active = thread.id === chatId
              return (
                <div key={thread.id} className={`thread-row${active ? ' active' : ''}`}>
                  <button
                    type="button"
                    className="thread-link"
                    disabled={isSending}
                    onClick={() => {
                      void loadConversation(thread.id)
                      setHistorySearch('')
                      if (window.matchMedia("(max-width: 980px)").matches) setIsSidebarOpen(false)
                    }}
                  >
                    <span className="thread-title">{thread.title}</span>
                    <span className="thread-preview">{thread.lastMessagePreview || 'No messages yet'}</span>
                  </button>
                  <button
                    type="button"
                    className="thread-more"
                    onClick={(event) => {
                      event.stopPropagation()
                      const rect = event.currentTarget.getBoundingClientRect()
                      openThreadMenu(thread.id, rect.right - 176, rect.bottom + 4)
                    }}
                    aria-label="Thread options"
                  >
                    <MoreHorizontal size={15} />
                  </button>
                </div>
              )
            })
          )}

          <a className="sidebar-memory-link" href="/memory"><Brain size={14} /> Manage memories ({memory.length})</a>
        </div>

        <div className="sidebar-foot">
          <div className="user-chip">
            <span className="avatar" aria-hidden="true">
              {sessionUser.email.slice(0, 1).toUpperCase()}
            </span>
            <span className="user-email" title={sessionUser.email}>
              {sessionUser.email}
            </span>
          </div>
          <button
            className="icon-btn"
            type="button"
            onClick={() => setIsSettingsOpen(true)}
            aria-label="Settings"
            title="Settings"
          >
            <Settings size={16} />
          </button>
          <button
            className="icon-btn"
            type="button"
            aria-label="Sign out"
            title="Sign out"
            onClick={async () => {
              await fetch(apiUrl('/api/auth/logout'), { method: 'POST' })
              window.localStorage.removeItem('bag-v2:guest-token')
              window.location.reload()
            }}
          >
            <LogOut size={16} />
          </button>
        </div>
      </aside>

      <section className="main">
        <header className="topbar">
          {!isSidebarOpen ? (
            <button
              className="icon-btn"
              type="button"
              onClick={() => setIsSidebarOpen(true)}
              aria-label="Show sidebar"
            >
              <Menu size={16} />
            </button>
          ) : null}

          <div className="mode-tabs" role="tablist" aria-label="Mode">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'chat'}
              className={mode === 'chat' ? 'on' : ''}
              disabled={isSending}
              onClick={() => switchMode('chat')}
            >
              <MessageSquare size={14} /> Chat
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'agent'}
              className={mode === 'agent' ? 'on agent' : ''}
              disabled={isSending || !sessionUser || isGuest}
              title={isGuest ? 'Sign in with an account to use Agent mode' : undefined}
              onClick={() => switchMode('agent')}
            >
              <Bot size={14} /> Agent{isGuest ? ' 🔒' : ''}
            </button>
          </div>

          <div className="topbar-spacer" />
          {isGuest ? (
            <span className="helper">Guest preview · Llama 3.1 8B only · sign in for all models + Agent</span>
          ) : null}

          {freeUsage ? (
            <button
              type="button"
              className={`free-usage-pill${freeUsage.enabled ? '' : ' off'}`}
              onClick={() => setIsSettingsOpen(true)}
              title={freeUsage.enabled
                ? `Free tier: ${freeUsage.used} of ${freeUsage.limit} requests ${freeUsage.period === 'hour' ? 'this hour' : 'today'} — ${freeUsage.remaining} remaining`
                : 'Free models are currently disabled'}
            >
              <span className={`free-usage-dot${freeUsage.remaining === 0 ? ' empty' : ''}`} />
              {freeUsage.enabled
                ? `${freeUsage.used}/${freeUsage.limit} free ${freeUsage.period === 'hour' ? 'this hour' : 'today'}`
                : 'Free tier off'}
            </button>
          ) : null}

          <div className="model-picker">
            <button
              className="model-trigger"
              type="button"
              onClick={() => setIsModelMenuOpen((current) => !current)}
              aria-expanded={isModelMenuOpen}
              aria-haspopup="menu"
            >
              <span className="model-trigger-copy">
                <small>{mode === 'agent' ? 'Agent model' : 'Chat model'}</small>
                <strong>{currentModel.label}</strong>
              </span>
              <ChevronDown size={14} />
            </button>

            {isModelMenuOpen ? (
              <div className="model-popover" role="menu">
                {mode === 'agent' && !visibleModelOptions.length ? <p className="helper">Sign in to choose an Agent model.</p> : null}
                {groupedModelOptions.map((group) => (
                  <div key={group.category}>
                    <span className="model-group-label">{group.category}</span>
                    {group.options.map((option) => {
                      const active = option.id === model
                      return (
                        <button
                          key={option.id}
                          type="button"
                          className={`model-item${active ? ' active' : ''}`}
                          onClick={() => {
                            setModel(option.id)
                            if (sessionUser) window.localStorage.setItem(`bag-v1:model:${sessionUser.id}:${mode}`, option.id)
                            setIsModelMenuOpen(false)
                          }}
                          role="menuitemradio"
                          aria-checked={active}
                        >
                          <span className="model-item-copy">
                            <strong>{option.label}</strong>
                            <span>{option.bestFor}</span>
                          </span>
                          {active ? <Check size={15} /> : null}
                        </button>
                      )
                    })}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </header>

        {mode === 'chat' ? (
          <div className="stage">
            <div className="messages">
              {messages.length === 0 ? (
                <div className="hero">
                  <div className="hero-mark" aria-hidden="true">
                    <Image src="/Bag-v2.png" alt="" width={54} height={54} priority />
                  </div>
                  <h2>What are we building?</h2>
                  <p>
                    Ask anything, drop in a file, or switch to Agent to let Bag-v2 work inside a folder on this
                    machine.
                  </p>
                  <div className="hero-prompts">
                    {QUICK_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        className="hero-prompt"
                        type="button"
                        onClick={() => void submitChat(prompt)}
                        disabled={isSending}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}

              {messages.map((message, index) => {
                const isAssistant = message.role === 'assistant'
                const isEditing = editingIndex === index

                return (
                  <article key={`${message.role}-${index}`} className={`message ${message.role}`}>
                    <div className="message-meta">{message.role === 'user' ? 'You' : APP_NAME}</div>
                    {isEditing ? (
                      <div className="inline-edit">
                        <textarea
                          className="textarea inline-edit-input"
                          value={editingText}
                          rows={3}
                          autoFocus
                          onChange={(event) => setEditingText(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && !event.shiftKey) {
                              event.preventDefault()
                              void saveEditedMessage()
                            } else if (event.key === 'Escape') {
                              cancelEditMessage()
                            }
                          }}
                        />
                        <div className="inline-edit-actions">
                          <button
                            type="button"
                            className="button button-primary"
                            disabled={!editingText.trim() || isSending}
                            onClick={() => void saveEditedMessage()}
                          >
                            <Check size={14} /> Save &amp; resend
                          </button>
                          <button
                            type="button"
                            className="button button-ghost"
                            onClick={cancelEditMessage}
                          >
                            <X size={14} /> Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="bubble">{isAssistant ? <AssistantMessage text={message.content} /> : message.content}</div>
                    )}
                    {!isEditing ? (
                      <div className="message-actions">
                        <button
                          type="button"
                          className="message-action"
                          onClick={() => copyMessage(message.content)}
                          aria-label="Copy message"
                          title="Copy"
                        >
                          <Copy size={14} />
                        </button>
                        {isAssistant ? (
                          <>
                            <button
                              type="button"
                              className={`message-action${feedbackSent.has(index) ? ' feedback-sent' : ''}`}
                              onClick={() => sendFeedback(index, 1)}
                              aria-label={feedbackSent.has(index) ? 'Feedback sent — helpful' : 'Helpful reply'}
                              title="Helpful"
                              disabled={feedbackSent.has(index)}
                            >
                              <ThumbsUp size={14} />
                            </button>
                            <button
                              type="button"
                              className={`message-action${feedbackSent.has(index) ? ' feedback-sent' : ''}`}
                              onClick={() => sendFeedback(index, -1)}
                              aria-label={feedbackSent.has(index) ? 'Feedback sent — unhelpful' : 'Unhelpful reply'}
                              title="Unhelpful"
                              disabled={feedbackSent.has(index)}
                            >
                              <ThumbsDown size={14} />
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="message-action"
                            onClick={() => startEditMessage(index)}
                            disabled={isSending || isLoadingConversation}
                            aria-label="Edit and resend message"
                            title="Edit &amp; resend"
                          >
                            <Edit3 size={14} />
                          </button>
                        )}
                        {index < messages.length - 1 ? (
                          <button
                            type="button"
                            className="message-action"
                            onClick={() => void revertChatTo(index)}
                            disabled={isSending || isLoadingConversation}
                            aria-label="Revert conversation to this message"
                            title="Revert to here"
                          >
                            <RotateCcw size={14} />
                          </button>
                        ) : null}
                      </div>
                    ) : null}
                  </article>
                )
              })}

              {isThinking ? (
                <div className="thinking-indicator" aria-live="polite">
                  <LoaderCircle size={15} className="spin" />
                  <span>Thinking with {currentModel.label}…</span>
                </div>
              ) : null}
              <div ref={messagesEndRef} />
            </div>
          </div>
        ) : (
          <div className={`agent-stage${isInspectorOpen ? '' : ' inspector-closed'}`}>
            <div className="agent-timeline">
              <div className="pane-title">Tasks</div>
              {agentRuns.length === 0 ? (
                <div className="agent-empty">
                  <Bot size={24} />
                  <strong>Agent ready</strong>
                  <span>
                    Describe a build task below. Each task shows a clean step timeline, grouped file edits,
                    command output and downloadable documents.
                  </span>
                </div>
              ) : (
                agentRuns.map((run, i) => {
                  if (editingAgentRun === i) {
                    return (
                      <article key={i} className="task-card">
                        <div className="inline-edit">
                          <textarea
                            className="textarea inline-edit-input"
                            value={editingAgentText}
                            rows={3}
                            autoFocus
                            onChange={(event) => setEditingAgentText(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' && !event.shiftKey) {
                                event.preventDefault()
                                void saveEditedAgentRun()
                              } else if (event.key === 'Escape') {
                                setEditingAgentRun(null)
                                setEditingAgentText('')
                              }
                            }}
                          />
                          <div className="inline-edit-actions">
                            <button
                              type="button"
                              className="button button-primary"
                              disabled={!editingAgentText.trim() || isSending}
                              onClick={() => void saveEditedAgentRun()}
                            >
                              <Check size={14} /> Save &amp; rerun
                            </button>
                            <button
                              type="button"
                              className="button button-ghost"
                              onClick={() => {
                                setEditingAgentRun(null)
                                setEditingAgentText('')
                              }}
                            >
                              <X size={14} /> Cancel
                            </button>
                          </div>
                        </div>
                      </article>
                    )
                  }
                  return (
                    <AgentRunCard
                      key={i}
                      run={run}
                      canRevert={i < agentRuns.length - 1}
                      disabled={isSending}
                      onEdit={() => startEditAgentRun(i)}
                      onRevert={() => void revertAgentTo(i)}
                      onCopy={() => copyMessage(run.prompt)}
                    />
                  )
                })
              )}
              {isSending && mode === 'agent' ? (
                <article className="task-live-card" aria-live="polite">
                  <div className="task-live-head">
                    <span className="task-live-dot" />
                    <div className="task-live-title">
                      <strong>{describeAgentStage(liveAgentStatus)}</strong>
                      {liveAgentPrompt ? <p>{liveAgentPrompt}</p> : null}
                    </div>
                    <span className="task-live-clock">
                      {formatElapsedSeconds((agentClock - (liveAgentStatus?.startedAt ?? agentClock)) / 1000)}
                    </span>
                  </div>
                  <div className="task-live-progress">
                    <span>{liveAgentStatus?.step ? `Step ${liveAgentStatus.step}` : 'Starting up'}</span>
                    <span>{liveAgentLog.length} step{liveAgentLog.length === 1 ? '' : 's'}</span>
                  </div>
                  {liveAgentLog.length > 0 ? (
                    <div className="task-activity">
                      {liveAgentLog.slice(-5).map((entry, j) => (
                        <div key={j} className="task-step">
                          <span className="task-step-mark running"><LoaderCircle size={12} className="spin" /></span>
                          <span className="task-step-icon">{entry.tool === 'run_command' ? <Terminal size={13} /> : <FilePenLine size={13} />}</span>
                          <span className="task-step-text">{entry.summary || agentActivityText(entry)}</span>
                        </div>
                      ))}
                    </div>
                  ) : null}
                  {liveAgentStatus?.pendingApproval ? (
                    <div className="approval-card">
                      <strong>Approval needed</strong>
                      <p>{liveAgentStatus.pendingApproval.command || liveAgentStatus.pendingApproval.detail || liveAgentStatus.pendingApproval.action}</p>
                      <div className="approval-actions">
                        <button type="button" onClick={() => { void fetch(agentServiceUrl('/agent/approve'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approvalId: liveAgentStatus.pendingApproval!.approvalId, approved: true }) }) }}>Allow once</button>
                        <button type="button" onClick={() => { void fetch(agentServiceUrl('/agent/approve'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ approvalId: liveAgentStatus.pendingApproval!.approvalId, approved: false }) }) }}>Deny</button>
                      </div>
                    </div>
                  ) : null}
                </article>
              ) : null}
              <div ref={messagesEndRef} />
            </div>

            <aside className="agent-inspector">
              <button className="inspector-toggle" type="button" aria-expanded={isInspectorOpen} onClick={() => setIsInspectorOpen(!isInspectorOpen)}>
                Workspace files &amp; log <ChevronDown size={15} />
              </button>
              {isInspectorOpen && <div className="inspector-content">
              <div className="pane-title">Workspace files</div>
              {agentFiles.length === 0 ? (
                <p className="helper">Run a task to list files here.</p>
              ) : (
                <ul className="agent-files">
                  {agentFiles.map((f) => (
                    <li key={f.name}>
                      <span className="file-name">
                        {f.type === 'dir' ? '▸ ' : '· '}
                        {f.name}
                      </span>
                      <span className="file-size">{f.size ?? ''}</span>
                      {f.type === 'file' ? (
                        <a
                          className="file-download"
                          href={agentServiceUrl(`/download?workspace=${encodeURIComponent(workspace)}&path=${encodeURIComponent(f.name)}`)}
                          download={f.name}
                          title={`Download ${f.name}`}
                          aria-label={`Download ${f.name}`}
                        >
                          <Download size={13} />
                        </a>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
              <div className="pane-title" style={{ marginTop: 10 }}>
                Tool call details
              </div>
              {liveAgentLog.length > 0 ? (
                <ul className="agent-files">
                  {liveAgentLog.slice(-8).map((entry, j) => (
                    <li key={j}><span className="file-name">{entry.tool}</span><span className="file-size"></span><span className="helper">{entry.summary || agentActivityText(entry)}</span></li>
                  ))}
                </ul>
              ) : (agentLog ? <pre className="raw-log">{agentLog}</pre> : <p className="helper">—</p>)}
              </div>}
            </aside>
          </div>
        )}

        <div className="composer-dock">
          <div className="composer-dock-inner">
            <form className="composer" onSubmit={handleSubmit}>
              <input ref={fileInputRef} type="file" className="sr-only" multiple onChange={handleAttachmentPick} />

              {isToolMenuOpen ? (
                <div className="tools-popover">
                  <button
                    className={`tools-popover-item${webSearchEnabled ? ' on' : ''}`}
                    type="button"
                    onClick={() => {
                      setWebSearchEnabled((current) => !current)
                      setIsToolMenuOpen(false)
                    }}
                  >
                    <Search size={16} />
                    <span>
                      <strong>Web search</strong>
                      <small>
                        {webSearchEnabled ? 'Searching the live web for this chat' : 'Ground answers with the web'}
                      </small>
                    </span>
                  </button>
                  <button
                    className="tools-popover-item"
                    type="button"
                    onClick={() => {
                      setActiveToolPanel('canvas')
                      setIsToolMenuOpen(false)
                    }}
                  >
                    <Copy size={16} />
                    <span>
                      <strong>Canvas</strong>
                      <small>Edit, copy, and export the reply</small>
                    </span>
                  </button>
                  <button
                    className="tools-popover-item"
                    type="button"
                    onClick={() => {
                      setIsToolMenuOpen(false)
                      openFilePicker()
                    }}
                  >
                    <Paperclip size={16} />
                    <span>
                      <strong>Upload file</strong>
                      <small>Attach a file to this chat</small>
                    </span>
                  </button>
                </div>
              ) : null}

              {attachments.length > 0 ? (
                <div className="attachment-strip">
                  {attachments.map((attachment) => (
                    <span key={attachment.id} className="attachment-chip">
                      <span>
                        <strong>{attachment.name}</strong>
                        <small>{attachment.analyzing ? 'Analyzing…' : attachment.kind?.toUpperCase() || attachment.type || 'file'}</small>
                      </span>
                      <button
                        type="button"
                        onClick={() => removeAttachment(attachment.id)}
                        aria-label={`Remove ${attachment.name}`}
                      >
                        <X size={13} />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}

              <textarea
                value={input}
                onChange={(event) => setInput(event.target.value)}
                onKeyDown={handleComposerKeyDown}
                placeholder={mode === 'agent' ? 'Describe what to build in the workspace…' : 'Ask Bag-v2 anything…'}
                rows={2}
              />

              <div className="composer-row">
                <button
                  className={`icon-btn${isToolMenuOpen ? ' active' : ''}`}
                  type="button"
                  onClick={() => setIsToolMenuOpen((current) => !current)}
                  aria-label="Tools"
                  aria-expanded={isToolMenuOpen}
                  title="Tools"
                >
                  <Plus size={17} />
                </button>
                <button
                  className="icon-btn"
                  type="button"
                  onClick={openFilePicker}
                  aria-label="Upload file"
                  title="Upload file"
                >
                  <Paperclip size={16} />
                </button>
                <button
                  className={`icon-btn${isListening || isRecordingVoice ? ' active' : ''}`}
                  type="button"
                  onClick={isVoiceMode ? toggleVoiceTurn : toggleListening}
                  aria-label={isVoiceMode ? 'Toggle voice turn' : isListening ? 'Stop dictation' : 'Dictate'}
                  title="Dictate"
                >
                  {isListening || isRecordingVoice ? <MicOff size={16} /> : <Mic size={16} />}
                </button>
                <button
                  className="icon-btn"
                  type="button"
                  onClick={enterVoiceRoom}
                  aria-label="Voice conversation"
                  title="Voice conversation"
                >
                  <AudioLines size={16} />
                </button>
                <button
                  className="icon-btn"
                  type="button"
                  onClick={() => void speak(messages.at(-1)?.content ?? 'Voice is ready.')}
                  disabled={messages.length === 0 || isSpeaking}
                  aria-label="Read last reply"
                  title="Read last reply"
                >
                  <Volume2 size={16} />
                </button>
                <select
                  className="tts-select"
                  value={ttsModel}
                  onChange={(event) => setTtsModel(event.target.value)}
                  aria-label="Voice model"
                  title="Voice model"
                >
                  {TTS_MODEL_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>

                <div className="grow" />

                {webSearchEnabled ? <span className="pill">Web search on</span> : null}

                <button
                  className="send-btn"
                  type="submit"
                  disabled={isSending || isLoadingConversation || input.trim().length === 0}
                  aria-label="Send"
                  title="Send"
                >
                  {isSending ? <LoaderCircle size={17} className="spin" /> : <ArrowUpRight size={18} />}
                </button>
              </div>
            </form>

            {mode === 'agent' ? (
              <div className="agent-bar">
                <div className="agent-bar-controls">
                  <span className={`agent-dot${isSending ? ' running' : ''}`} />
                  <div className="agent-mode-tabs" role="tablist" aria-label="Agent mode">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={agentMode === 'plan'}
                      className={agentMode === 'plan' ? 'on' : ''}
                      onClick={() => setAgentMode('plan')}
                      title="Read-only investigation: lists and reads files, proposes a plan"
                    >
                      Plan
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={agentMode === 'build'}
                      className={agentMode === 'build' ? 'on' : ''}
                      onClick={() => setAgentMode('build')}
                      title="Full tools: reads, writes files and runs commands in the workspace"
                    >
                      Build
                    </button>
                  </div>
                  <span className="agent-bar-label">Workspace</span>
                  <input
                    className="agent-workspace"
                    placeholder="Pick a folder on this machine…"
                    title={workspace || undefined}
                    value={workspace}
                    readOnly={isDesktopShell}
                    onChange={(event) => setWorkspace(event.target.value)}
                  />
                  <button
                    type="button"
                    className="button button-ghost"
                    disabled={isPickingFolder}
                    onClick={() => void pickWorkspaceFolder()}
                    title="Pick a folder on this machine"
                  >
                    <FolderOpen size={14} /> {isPickingFolder ? 'Picking…' : 'Browse…'}
                  </button>
                </div>
                <div className="agent-bar-status">
                  <span className="agent-status-text">{agentStatus || 'idle'}</span>
                  <button
                    type="button"
                    className="button button-danger"
                    disabled={!isSending}
                    onClick={() => agentAbortRef.current?.abort()}
                  >
                    <Square size={12} /> Stop waiting
                  </button>
                </div>
              </div>
            ) : null}

            {mode === 'agent' && (
                <details className="agent-extensions">
                  <summary>Agent instructions, skills &amp; MCP tools</summary>
                  <label><input type="checkbox" checked={useWorkspaceAgents} onChange={e => setUseWorkspaceAgents(e.target.checked)} /> Use workspace AGENTS.md</label>
                  <button type="button" className="button button-ghost" disabled={!workspace.trim()} onClick={async () => {
                    try {
                      const response = await fetch(agentServiceUrl('/agent/resources'), {
                        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({workspace})
                      })
                      const data = await response.json()
                      if (!response.ok) throw new Error(data.error || 'Could not load workspace instructions.')
                      setAgentResources(data)
                      setExtensionNotice('Workspace instructions refreshed.')
                    } catch (e) { setExtensionNotice(e instanceof Error ? e.message : 'Could not load workspace instructions.') }
                  }}>Find workspace skills</button>
                  {agentResources && <div>
                    <p>{agentResources.agents ? 'AGENTS.md found.' : 'No root AGENTS.md found.'}</p>
                    {agentResources.skills.map(path => <label key={path}>
                      <input type="checkbox" checked={selectedSkills.includes(path)} onChange={e =>
                        setSelectedSkills(prev => e.target.checked ? [...prev, path] : prev.filter(p => p !== path))} /> {path}
                    </label>)}
                    {!agentResources.skills.length && <p>No workspace skills found.</p>}
                  </div>}
                  <p>Skills are read from .agents/skills, .codex/skills or skills. Selected instructions apply to the next task.</p>
                  <label><input type="checkbox" checked={useMcp} onChange={e => setUseMcp(e.target.checked)} /> Enable local MCP servers for Build</label>
                  {useMcp && <>
                    <p>Paste an MCP configuration with mcpServers, command and args. Servers run on this computer for each task. Configuration stays in this window.</p>
                    <textarea aria-label="MCP server configuration" value={mcpConfig} onChange={e => setMcpConfig(e.target.value)} spellCheck={false} rows={5} />
                  </>}

                  <label><input type="checkbox" checked={swarmEnabled} onChange={e => setSwarmEnabled(e.target.checked)} /> Allow helper agents in Build</label>
                  {swarmEnabled && <>
                    <label>Helper model
                      <select value={helperModel} onChange={e => setHelperModel(e.target.value)}>
                        <option value="">Same as lead model</option>
                        {getAgentModelOptions(modelOptions).map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
                      </select>
                    </label>
                    <p>Choose a workspace to enable delegation. The lead can delegate up to six tasks, with three helpers running at once. Helpers can edit only their assigned files. Extra model calls may incur charges.</p>
                  </>}
                  {extensionNotice && <p role="status">{extensionNotice}</p>}
                </details>
            )}
            <div className="context-row">
              <div
                className={`context-meter${contextUsage.percent >= 90 ? ' danger' : contextUsage.percent >= 70 ? ' warn' : ''}`}
                role="status"
                title={[
                  `${contextUsage.source === 'measured' ? 'Measured' : 'Estimated'} context usage`,
                  `System prompt: ${formatTokenCount(contextUsage.breakdown.system)} tokens`,
                  ...(contextUsage.breakdown.memory > 0 ? [`Memory: ${formatTokenCount(contextUsage.breakdown.memory)} tokens`] : []),
                  `Conversation: ${formatTokenCount(contextUsage.breakdown.conversation)} tokens`,
                  ...(contextUsage.breakdown.attachments > 0 ? [`Attachments: ${formatTokenCount(contextUsage.breakdown.attachments)} tokens`] : []),
                  `Context window: ${formatTokenCount(contextUsage.window)} tokens · ${contextUsage.percent}% used · ${formatTokenCount(contextUsage.remaining)} left`,
                ].join('\n')}
              >
                <span className="context-meter-label">Context</span>
                <span className="context-meter-bar" aria-hidden="true">
                  <span style={{ width: `${Math.min(100, Math.max(contextUsage.used > 0 ? 2 : 0, contextUsage.percent))}%` }} />
                </span>
                <span className="context-meter-value">
                  {contextUsage.source === 'estimated' ? '~' : ''}{formatTokenCount(contextUsage.used)} / {formatTokenCount(contextUsage.window)} · {contextUsage.percent}%
                </span>
                {activeCompaction ? <span className="context-badge">compacted</span> : null}
                {mode === 'agent' && agentRuns.at(-1)?.log?.some((entry) => entry.tool === 'context_compacted') ? (
                  <span className="context-badge">compacted</span>
                ) : null}
              </div>
              {contextNotice ? <span className="context-notice" role="status">{contextNotice}</span> : null}
            </div>
            <p className={`composer-note${error ? ' error-text' : documentNotice ? ' success-text' : ''}`}>
              {error || documentNotice ||
                (mode === 'agent'
                  ? 'Runs locally in your workspace with the selected model and your BYOK key.'
                  : 'Enter to send · Shift+Enter for a new line')}
            </p>
          </div>
        </div>
      </section>

      {activeToolPanel === 'canvas' ? (
        <aside className="canvas-drawer" aria-label="Canvas">
          <div className="canvas-head">
            <h2>Canvas</h2>
            <button
              className="icon-btn"
              type="button"
              onClick={() => setActiveToolPanel(null)}
              aria-label="Close canvas"
            >
              <X size={16} />
            </button>
          </div>
          <textarea
            ref={canvasRef}
            className="textarea canvas-base"
            value={canvasText}
            onChange={(event) => setCanvasText(event.target.value)}
            placeholder="The latest assistant reply appears here. Edit it freely for letters, code, and documents."
            rows={16}
          />
          <div className="canvas-actions">
            <button className="export-button" type="button" onClick={copyCanvas} disabled={!canvasText.trim()}>
              <Copy size={14} /> Copy
            </button>
            <button className="export-button" type="button" onClick={downloadTextFile} disabled={!canvasText.trim()}>
              <Download size={14} /> TXT
            </button>
            <button className="export-button" type="button" onClick={() => void exportDocument('pdf')} disabled={!canvasText.trim()}>
              <Download size={14} /> PDF
            </button>
            <button className="export-button" type="button" onClick={() => void exportDocument('docx')} disabled={!canvasText.trim()}>
              <Download size={14} /> Word
            </button>
            <button className="export-button" type="button" onClick={() => void exportDocument('pptx')} disabled={!canvasText.trim()}>
              <Download size={14} /> PowerPoint
            </button>
            <button className="export-button" type="button" onClick={() => void exportDocument('xlsx')} disabled={!canvasText.trim()}>
              <Download size={14} /> Excel
            </button>
          </div>
        </aside>
      ) : null}

      {isVoiceMode ? (
        <div className="voice-room" role="dialog" aria-modal="true" aria-label="Voice conversation">
          <div className="voice-room-inner">
            <div className="voice-status" aria-live="polite">
              <span className={`voice-dot ${voicePhase}`} aria-hidden="true" />
              {voiceStatusText}
            </div>
            <button
              type="button"
              className={`voice-orb ${voicePhase}`}
              onClick={handleOrbTap}
              aria-label={voiceOrbLabel}
            >
              <span className="voice-orb-core" aria-hidden="true">
                <Mic size={30} />
              </span>
              <span className="voice-bars" aria-hidden="true">
                <i />
                <i />
                <i />
                <i />
                <i />
              </span>
            </button>
            <div className="voice-live" aria-live="polite">
              {liveUserText ? (
                <p className="voice-heard">
                  <span>You</span>
                  {liveUserText}
                </p>
              ) : (
                <p className="voice-hint">Speak now — your words appear here.</p>
              )}
              {liveAssistantText ? (
                <p className="voice-reply">
                  <span>{APP_NAME}</span>
                  {formatAssistantDisplayText(liveAssistantText)}
                </p>
              ) : null}
            </div>
            {error ? <p className="voice-error">{error}</p> : null}
            <div className="voice-room-actions">
              <button type="button" className="button button-danger voice-end" onClick={() => setVoiceMode(false)}>
                <PhoneOff size={16} /> End
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {threadMenuOpen ? (
        <div
          className="menu-popover"
          style={{ top: threadMenuY, left: threadMenuX }}
          onClick={closeThreadMenu}
        >
          <button
            className="menu-item"
            onClick={(event) => {
              event.stopPropagation()
              const title = window.prompt('Rename chat:')
              if (title !== null && title.trim()) {
                void handleRenameThread(title.trim())
              }
            }}
          >
            <Edit3 size={14} /> Rename
          </button>
          <button
            className="menu-item"
            onClick={(event) => {
              event.stopPropagation()
              void handleDuplicateThread()
              closeThreadMenu()
            }}
          >
            <Copy size={14} /> Duplicate
          </button>
          <button
            className="menu-item danger"
            onClick={(event) => {
              event.stopPropagation()
              if (window.confirm('Delete this chat? This cannot be undone.')) {
                void handleDeleteThread()
              }
              closeThreadMenu()
            }}
          >
            <Trash2 size={14} /> Delete
          </button>
        </div>
      ) : null}

      {isSettingsOpen ? (
        <div className="settings-dialog" onClick={() => setIsSettingsOpen(false)}>
          <div className="settings-card" role="dialog" aria-modal="true" aria-label="Settings" onClick={(event) => event.stopPropagation()}>
            <div className="settings-head">
              <h2>Settings</h2>
              <button
                className="icon-btn"
                type="button"
                onClick={() => setIsSettingsOpen(false)}
                aria-label="Close settings"
              >
                <X size={16} />
              </button>
            </div>

            <div className="settings-body">
              {settingsNotice && <p className="error-message" role="alert">{settingsNotice}</p>}
              <div className="settings-section">
                <div className="settings-section-title">Personalization</div>
                <p className="helper">Saved memories can personalize future chats. Manage or remove them on the Memory page.</p>
                <div className="settings-row">
                  <span className="settings-label">Use and save memories</span>
                  <button type="button" role="switch" aria-label="Use and save memories" aria-checked={settings.memoryEnabled !== 'false'}
                    className={`settings-toggle${settings.memoryEnabled !== 'false' ? ' active' : ''}`}
                    onClick={() => void saveSetting('memoryEnabled', settings.memoryEnabled === 'false' ? 'true' : 'false')}>
                    <span className="settings-toggle-thumb" />
                  </button>
                </div>
                <div className="settings-row">
                  <span className="settings-label">Reference past chats</span>
                  <button type="button" role="switch" aria-label="Reference past chats" aria-checked={settings.referenceChatHistory === 'true'}
                    disabled={settings.memoryEnabled === 'false'}
                    className={`settings-toggle${settings.referenceChatHistory === 'true' ? ' active' : ''}`}
                    onClick={() => void saveSetting('referenceChatHistory', settings.referenceChatHistory === 'true' ? 'false' : 'true')}>
                    <span className="settings-toggle-thumb" />
                  </button>
                </div>
                <p className="helper">When enabled, relevant messages from recent chats may be used in new replies.</p>
                <a className="sidebar-memory-link" href="/memory"><Brain size={14} /> Manage saved memories</a>
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Display</div>
                <div className="settings-row">
                  <span className="settings-label">Theme</span>
                  <select
                    className="settings-select"
                    value={settings.theme ?? 'dark'}
                    onChange={(event) => {
                      void saveSetting('theme', event.target.value)
                    }}
                  >
                    <option value="dark">Dark</option>
                    <option value="system">System</option>
                  </select>
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Defaults</div>
                <div className="settings-row">
                  <span className="settings-label">Default model</span>
                  <select
                    className="settings-select"
                    value={settings.defaultModel ?? DEFAULT_MODEL}
                    onChange={(event) => {
                      void saveSetting('defaultModel', event.target.value)
                      if (mode === 'chat') setModel(event.target.value)
                    }}
                  >
                    {modelOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="settings-row">
                  <span className="settings-label">Web search by default</span>
                  <button
                    type="button"
                    aria-label="Web search by default"
                    className={`settings-toggle${settings.webSearchDefault === 'true' ? ' active' : ''}`}
                    onClick={() => {
                      const next = settings.webSearchDefault !== 'true'
                      void saveSetting('webSearchDefault', next ? 'true' : 'false')
                      setWebSearchEnabled(next)
                    }}
                    role="switch"
                    aria-checked={settings.webSearchDefault === 'true'}
                  >
                    <span className="settings-toggle-thumb" />
                  </button>
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Voice</div>
                <div className="settings-row">
                  <span className="settings-label">TTS model</span>
                  <select
                    className="settings-select"
                    value={settings.ttsModel ?? ttsModel}
                    onChange={(event) => {
                      void saveSetting('ttsModel', event.target.value)
                      setTtsModel(event.target.value)
                    }}
                  >
                    {TTS_MODEL_OPTIONS.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Your API keys (BYOK)</div>
                <p className="helper" style={{ marginBottom: 12 }}>
                  Optional. If set, your key is used for your chats instead of the app key — Chat and Agent
                  mode. Stored in your account settings; never shown to other users.
                </p>
                <div className="settings-row">
                  <span className="settings-label">Provider for new chats</span>
                  <select
                    className="settings-select"
                    value={settings.apiProvider ?? 'openrouter'}
                    onChange={(event) => void saveSetting('apiProvider', event.target.value)}
                  >
                    <option value="openrouter">OpenRouter</option>
                    <option value="openai">OpenAI</option>
                    <option value="ollama">Ollama (local)</option>
                  </select>
                </div>
                {(
                  [
                    ['apiKeyOpenRouter', 'OpenRouter API key'],
                    ['apiKeyOpenAI', 'OpenAI API key'],
                    ['apiKeyNvidia', 'NVIDIA API key'],
                  ] as const
                ).map(([key, label]) => (
                  <div className="settings-row" key={key}>
                    <span className="settings-label">{label}</span>
                    <div className="settings-key-field">
                      <input
                        className="settings-select"
                        type="password"
                        autoComplete="new-password"
                        placeholder={settings[`has${key.charAt(0).toUpperCase()}${key.slice(1)}`] === 'true'
                          ? `Saved (${settings[`${key}Masked`] ?? '••••••••'})`
                          : 'sk-…'}
                        defaultValue=""
                        key={key}
                        onBlur={(event) => {
                          const value = event.target.value.trim()
                          if (value) {
                            void saveSetting(key, value)
                            event.target.value = ''
                          }
                        }}
                      />
                      {settings[`has${key.charAt(0).toUpperCase()}${key.slice(1)}`] === 'true' ? (
                        <button
                          className="settings-key-clear"
                          type="button"
                          onClick={() => void saveSetting(key, '')}
                        >
                          Clear
                        </button>
                      ) : null}
                    </div>
                  </div>
                ))}
                <div className="settings-row">
                  <span className="settings-label">Custom model ID</span>
                  <input
                    className="settings-select"
                    type="text"
                    autoComplete="off"
                    placeholder="e.g. openai/gpt-4o or gpt-4o-mini"
                    defaultValue={settings.customModel ?? ''}
                    key={`custom-${settings.customModel ?? ''}`}
                    onBlur={(event) => {
                      const value = event.target.value.trim()
                      if (value !== (settings.customModel ?? '')) void saveSetting('customModel', value)
                    }}
                  />
                </div>
                <p className="helper">Leave custom model empty to use the model picker above. Keys save when you click away.</p>
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Ollama (local models)</div>
                <p className="helper" style={{ marginBottom: 12 }}>
                  Run models on this machine with Ollama. Added models appear in the model picker under
                  “Ollama” for Chat; models whose Ollama capabilities include tool calling also appear in
                  Agent mode (Plan + Build). No API key needed.
                </p>
                <div className="settings-row">
                  <span className="settings-label">Ollama base URL</span>
                  <input
                    className="settings-select"
                    type="text"
                    autoComplete="off"
                    placeholder="http://127.0.0.1:11434"
                    defaultValue={settings.ollamaBaseUrl ?? ''}
                    key={`ollama-url-${settings.ollamaBaseUrl ?? ''}`}
                    onBlur={(event) => {
                      const value = event.target.value.trim()
                      if (value !== (settings.ollamaBaseUrl ?? '')) void saveSetting('ollamaBaseUrl', value)
                    }}
                  />
                </div>
                <div className="settings-row">
                  <span className="settings-label">Add model</span>
                  <input
                    className="settings-select"
                    type="text"
                    autoComplete="off"
                    placeholder="e.g. llama3.2 or qwen2.5-coder:7b"
                    value={newOllamaModel}
                    onChange={(event) => setNewOllamaModel(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault()
                        void addOllamaModel(newOllamaModel)
                      }
                    }}
                  />
                </div>
                <div className="settings-actions">
                  <button
                    className="export-button"
                    type="button"
                    disabled={!newOllamaModel.trim()}
                    onClick={() => void addOllamaModel(newOllamaModel)}
                  >
                    <Plus size={14} /> Add model
                  </button>
                  <button
                    className="export-button"
                    type="button"
                    onClick={() => void fetchOllamaModels()}
                  >
                    <RefreshCcw size={14} /> Fetch from Ollama
                  </button>
                  {ollamaStatus ? <span className="helper">{ollamaStatus}</span> : null}
                </div>
                {ollamaModelOptions.length > 0 ? (
                  <div className="ollama-list">
                    {ollamaModelOptions.map((option) => (
                      <span className="ollama-chip" key={option.id}>
                        {option.id.slice('ollama:'.length)}
                        {option.supportsTools ? <span className="ollama-tools-badge">Agent</span> : null}
                        <button
                          type="button"
                          aria-label={`Remove ${option.label}`}
                          onClick={() => void removeOllamaModel(option.id.slice('ollama:'.length))}
                        >
                          <X size={12} />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Password</div>
                <p className="helper" style={{ marginBottom: 10 }}>
                  Set a password to sign in without waiting for an email code. Minimum 8 characters.
                </p>
                <div className="settings-row">
                  <span className="settings-label">New password</span>
                  <input
                    className="settings-select"
                    type="password"
                    autoComplete="new-password"
                    placeholder="At least 8 characters"
                    value={newPassword}
                    onChange={(event) => {
                      setNewPassword(event.target.value)
                      setPasswordStatus('')
                    }}
                  />
                </div>
                <div className="settings-actions">
                  <button
                    className="export-button"
                    type="button"
                    disabled={newPassword.length < 8}
                    onClick={async () => {
                      try {
                        const response = await fetch(apiUrl('/api/auth/password'), {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ action: 'set', password: newPassword }),
                        })
                        const payload = await response.json().catch(() => ({}))
                        if (!response.ok) {
                          setPasswordStatus(payload.error || 'Could not save password.')
                          return
                        }
                        setNewPassword('')
                        setPasswordStatus('Password saved.')
                      } catch {
                        setPasswordStatus('Could not save password.')
                      }
                    }}
                  >
                    Save password
                  </button>
                  {passwordStatus ? <span className="helper">{passwordStatus}</span> : null}
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Bag-v2 free access</div>
                <p className="helper" style={{ marginBottom: 10 }}>
                  Your personal Bag-v2 token lets the Agent use free models
                  (including Llama 3.1 8B) without exposing any API key. It is
                  created automatically when you sign in.
                </p>
                <div className="free-usage-card">
                  <div className="free-usage-card-head">
                    <span className="settings-label">Free tier usage</span>
                    {freeUsage ? (
                      <span className="helper">
                        {freeUsage.enabled
                          ? `${freeUsage.used} of ${freeUsage.limit} requests ${freeUsage.period === 'hour' ? 'this hour' : 'today'}`
                          : 'Free models are currently disabled'}
                      </span>
                    ) : (
                      <span className="helper">{sessionUser ? 'Loading…' : 'Sign in to view'}</span>
                    )}
                  </div>
                  {freeUsage?.enabled ? (
                    <>
                      <div
                        className="free-usage-bar"
                        role="progressbar"
                        aria-label="Free tier usage"
                        aria-valuemin={0}
                        aria-valuemax={freeUsage.limit}
                        aria-valuenow={Math.min(freeUsage.used, freeUsage.limit)}
                      >
                        <span
                          className={freeUsage.remaining === 0 ? 'full' : ''}
                          style={{ width: `${Math.min(100, Math.round((freeUsage.used / Math.max(1, freeUsage.limit)) * 100))}%` }}
                        />
                      </div>
                      <p className="helper">
                        {freeUsage.remaining === 0
                          ? 'Limit reached — resets '
                          : `${freeUsage.remaining} remaining — resets `}
                        {new Date(freeUsage.resetsAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' })} UTC
                        {freeUsage.scope === 'guest' ? ' · Guest preview: Llama 3.1 8B only' : ''}
                      </p>
                    </>
                  ) : null}
                  {freeUsage && !freeUsage.enabled ? (
                    <p className="helper">Free models are turned off on this server right now. Add your own API key in Settings for unlimited use.</p>
                  ) : null}
                </div>
                <div className="settings-row">
                  <span className="settings-label">Token</span>
                  <span className="helper">
                    {typeof window !== 'undefined' && sessionUser && !isGuest
                      ? (() => {
                          const stored = window.localStorage.getItem(`bag-v2:app-token:${sessionUser.id}`)
                          return stored ? `${stored.slice(0, 16)}…` : 'Not on this device yet — regenerate below.'
                        })()
                      : 'Sign in to manage your token.'}
                  </span>
                </div>
                <div className="settings-actions">
                  <button
                    className="export-button"
                    type="button"
                    disabled={!sessionUser || isGuest}
                    onClick={async () => {
                      if (!sessionUser) return
                      setFreeTokenStatus('')
                      try {
                        const response = await fetch(apiUrl('/api/auth/app-token'), {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ rotate: true }),
                        })
                        const payload = await response.json().catch(() => ({}))
                        if (!response.ok) {
                          setFreeTokenStatus(payload.error || 'Could not regenerate token.')
                          return
                        }
                        if (payload.token) {
                          window.localStorage.setItem(`bag-v2:app-token:${sessionUser.id}`, payload.token)
                        }
                        setFreeTokenStatus('New token active on this device. Older tokens were revoked.')
                      } catch {
                        setFreeTokenStatus('Could not regenerate token.')
                      }
                    }}
                  >
                    Regenerate token
                  </button>
                  {freeTokenStatus ? <span className="helper">{freeTokenStatus}</span> : null}
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Updates</div>
                <div className="settings-actions">
                  <button
                    className="export-button"
                    onClick={async () => {
                      try {
                        const r = await fetch(agentServiceUrl('/update/check'))
                        const d = await r.json()
                        if (d.updateAvailable) {
                          setSettingsNotice(`Update available: v${d.latest} (you have v${d.current}). Download: ${d.url}`)
                        } else if (d.latest) {
                          setSettingsNotice(`You're on the latest version (v${d.current}).`)
                        } else {
                          setSettingsNotice(d.error || 'Update check failed.')
                        }
                      } catch {
                        setSettingsNotice('Update check needs the local Agent service — use the desktop app, or check GitHub releases.')
                      }
                    }}
                  >
                    <Download size={14} /> Check for updates
                  </button>
                </div>
              </div>

              <div className="settings-section">
                <div className="settings-section-title">Export conversation</div>
                {isExporting ? (
                  <span className="helper">Preparing export…</span>
                ) : (
                  <div className="settings-actions">
                    <button
                      className="export-button"
                      onClick={() => void exportThread('json')}
                      disabled={!chatId}
                    >
                      <Download size={14} /> JSON
                    </button>
                    <button
                      className="export-button"
                      onClick={() => void exportThread('markdown')}
                      disabled={!chatId}
                    >
                      <Download size={14} /> Markdown
                    </button>
                    <button
                      className="export-button"
                      onClick={() => void exportThread('pdf')}
                      disabled={!chatId}
                    >
                      <Download size={14} /> PDF
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  )
}
