'use client'

import { ChangeEvent, FormEvent, KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react'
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
  Search,
  Settings,
  Square,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Volume2,
  X,
} from 'lucide-react'
import Image from 'next/image'
import { EmailOTPAuth } from '@/components/email-otp-auth'
import { PasswordAuth } from '@/components/password-auth'
import { apiUrl } from '@/lib/client-config'
import type { SessionUser } from '@/lib/auth'
import {
  APP_NAME,
  DEFAULT_MODEL,
  DEFAULT_TTS_MODEL,
  getModelOption,
  getModelOptions,
  TTS_MODEL_OPTIONS,
  type ModelOption,
} from '@/lib/models'
import {
  createFeedback,
  renameThread,
  duplicateThread,
  deleteThread,
} from '@/lib/persistence'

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
    .slice(0, 48) || 'bag-v1'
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
  const [chatId, setChatId] = useState('')
  const [threads, setThreads] = useState<ConversationThread[]>([])
  const [memory, setMemory] = useState<MemoryItem[]>([])
  const [isWorkspaceLoading, setIsWorkspaceLoading] = useState(true)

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
  const [mode, setMode] = useState<'chat' | 'agent'>('chat')
  const [workspace, setWorkspace] = useState('')
  const [isDesktopShell, setIsDesktopShell] = useState(false)
  const [isPickingFolder, setIsPickingFolder] = useState(false)
  const [agentMode, setAgentMode] = useState<'plan' | 'build'>('build')
  const [newOllamaModel, setNewOllamaModel] = useState('')
  const [ollamaStatus, setOllamaStatus] = useState('')
  const [agentLog, setAgentLog] = useState('')
  const [agentStatus, setAgentStatus] = useState('')
  const [agentRuns, setAgentRuns] = useState<Array<{ prompt: string; reply: string; log: Array<{ tool: string; args: Record<string, unknown> }>; status: string }>>([])
  const [agentFiles, setAgentFiles] = useState<Array<{ name: string; type: string; size: number | null }>>([])
  const agentAbortRef = useRef<AbortController | null>(null)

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
    return names.map((name) => ({
      id: `ollama:${name}`,
      label: `${name} (Ollama)`,
      category: 'Ollama',
      description: 'Local model served by Ollama on this machine.',
      bestFor: 'Local / private',
    }))
  }, [settings.ollamaModels])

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
    () => (canUseAdvancedTools ? modelOptions : [getModelOption(DEFAULT_MODEL)]),
    [canUseAdvancedTools, modelOptions],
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

  const syncWorkspace = async (nextChatId?: string, nextMessage?: ChatMessage[]) => {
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

      const resolvedChatId = nextChatId ?? payload.activeChatId ?? chatId
      if (resolvedChatId) {
        setChatId(resolvedChatId)
        window.localStorage.setItem(`bag-v1:active-chat:${sessionUser.id}`, resolvedChatId)
      }

      if (Array.isArray(nextMessage) && nextMessage.length > 0) {
        setMessages(nextMessage)
      }
    } catch {
      // Ignore sidebar refresh issues.
    }
  }

  const loadConversation = async (conversationId: string) => {
    if (!sessionUser?.id) {
      return
    }

    setChatId(conversationId)
    setActiveToolPanel(null)
    setError('')

    try {
      const response = await fetch(apiUrl(`/api/history?chatId=${encodeURIComponent(conversationId)}`))
      if (!response.ok) {
        return
      }

      const payload = (await response.json()) as {
        entries?: Array<{ role: 'user' | 'assistant'; content: string }>
      }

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
      // Ignore load errors.
    }
  }

  const startNewConversation = async () => {
    setMessages([])
    setInput('')
    setError('')
    setCanvasText('')
    setActiveToolPanel(null)

    if (!sessionUser?.id) {
      const nextId = crypto.randomUUID()
      setChatId(nextId)
      return
    }

    try {
      const response = await fetch(apiUrl('/api/conversations'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          chatId: crypto.randomUUID(),
          title: 'New chat',
          model,
        }),
      })

      if (!response.ok) {
        throw new Error('Failed to create a new chat.')
      }

      const payload = (await response.json()) as { thread?: ConversationThread }
      const nextId = payload.thread?.id ?? crypto.randomUUID()
      setChatId(nextId)
      await syncWorkspace(nextId, [])
      await loadConversation(nextId)
    } catch (newChatError) {
      setError(newChatError instanceof Error ? newChatError.message : 'Failed to create a new chat.')
    }
  }

  useEffect(() => {
    const tauri = (window as unknown as { __TAURI__?: { core?: { invoke?: unknown } } }).__TAURI__
    setIsDesktopShell(Boolean(tauri?.core?.invoke))
  }, [])

  const pickWorkspaceFolder = async () => {
    setIsPickingFolder(true)
    setError('')
    try {
      const response = await fetch('http://127.0.0.1:8100/pick-folder', {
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
      setError('Folder picker needs the local Agent service (127.0.0.1:8100).')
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
      const payload = (await response.json().catch(() => ({}))) as { models?: string[]; error?: string }
      if (!response.ok) {
        setOllamaStatus(payload.error || 'Could not reach Ollama.')
        return
      }
      const found = payload.models ?? []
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
      setOllamaStatus(`Added ${merged.length - existing.length} new model(s) from Ollama.`)
    } catch {
      setOllamaStatus('Could not reach the Ollama endpoint.')
    }
  }

  useEffect(() => {
    if (!visibleModelOptions.some((option) => option.id === model)) {
      setModel(visibleModelOptions[0]?.id ?? DEFAULT_MODEL)
    }
  }, [model, visibleModelOptions])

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

      const resolvedUserId = resolvedSessionUser?.id || crypto.randomUUID()
      const nextChatId = resolvedSessionUser
        ? window.localStorage.getItem(`bag-v1:active-chat:${resolvedUserId}`) || crypto.randomUUID()
        : crypto.randomUUID()

      if (!cancelled) {
        setUserId(resolvedUserId)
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
          const resolvedThreadId =
            availableThreads.some((thread) => thread.id === nextChatId)
              ? nextChatId
              : payload.activeChatId || availableThreads[0]?.id || nextChatId

          if (!cancelled) {
            setThreads(availableThreads)
            setMemory(availableMemory)
            setChatId(resolvedThreadId)
            window.localStorage.setItem(`bag-v1:active-chat:${resolvedUserId}`, resolvedThreadId)
          }

          if (availableThreads.length === 0) {
            const createResponse = await fetch(apiUrl('/api/conversations'), {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                chatId: resolvedThreadId,
                title: 'New chat',
                model: DEFAULT_MODEL,
              }),
            })

            if (createResponse.ok) {
              const createPayload = (await createResponse.json()) as { thread?: ConversationThread }
              if (createPayload.thread && !cancelled) {
                setThreads([createPayload.thread])
                setChatId(createPayload.thread.id)
                window.localStorage.setItem(
                  `bag-v1:active-chat:${resolvedUserId}`,
                  createPayload.thread.id,
                )
              }
            }
          }

          const historyResponse = await fetch(
            apiUrl(`/api/history?chatId=${encodeURIComponent(resolvedThreadId)}`),
          )
          if (historyResponse.ok) {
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
              await loadSettings()
            }
          }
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

  const submitChat = async (nextMessage?: string) => {
    const messageText = (nextMessage ?? input).trim()
    if (!messageText || isSending) {
      return
    }

    if (mode === 'agent') {
      const nextMessages: ChatMessage[] = [...messages, { role: 'user', content: messageText }]
      setMessages(nextMessages)
      setInput('')
      setError('')
      setIsSending(true)
      setIsThinking(true)
      setAgentStatus('Agent working…')
      const controller = new AbortController()
      agentAbortRef.current = controller
      try {
        const isOllamaModel = model.startsWith('ollama:')
        const provider = isOllamaModel || settings.apiProvider === 'ollama'
          ? 'ollama'
          : settings.apiProvider === 'openai'
            ? 'openai'
            : 'openrouter'
        const apiKey =
          provider === 'ollama'
            ? ''
            : provider === 'openai'
              ? settings.apiKeyOpenAI ?? ''
              : settings.apiKeyOpenRouter ?? ''
        const agentModel = isOllamaModel ? model.slice('ollama:'.length) : model
        const response = await fetch('http://127.0.0.1:8100/agent/run', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider,
            apiKey,
            model: agentModel,
            baseUrl: settings.ollamaBaseUrl || 'http://127.0.0.1:11434',
            mode: agentMode,
            prompt: messageText,
            workspace: workspace || undefined,
          }),
          signal: controller.signal,
        })
        const payload = await response.json()
        setAgentLog(JSON.stringify(payload.log ?? [], null, 1))
        setAgentStatus(payload.status ?? '')
        setAgentRuns((prev) => [{ prompt: messageText, reply: payload.reply || payload.error || '', log: payload.log ?? [], status: payload.status ?? '' }, ...prev])
        if (workspace) {
          try {
            const filesResponse = await fetch(`http://127.0.0.1:8100/files?workspace=${encodeURIComponent(workspace)}`)
            const filesPayload = await filesResponse.json()
            setAgentFiles(Array.isArray(filesPayload.entries) ? filesPayload.entries : [])
          } catch {}
        }
        const reply = payload.reply || payload.error || 'Agent finished.'
        setMessages([...nextMessages, { role: 'assistant', content: reply }])
        setCanvasText(reply)
      } catch {
        setError('Agent service unreachable on 127.0.0.1:8100 — desktop app only (start BagV1.Agent).')
        setMessages([...nextMessages, { role: 'assistant', content: 'Agent service unreachable. Open Bag-v1 Desktop and enable Agent mode there, or start the local agent service.' }])
      } finally {
        setIsSending(false)
        setIsThinking(false)
      }
      return
    }

    const activeChatId = chatId || crypto.randomUUID()
    if (!chatId) {
      setChatId(activeChatId)
    }

    const outboundAttachments = attachments
    const nextMessages: ChatMessage[] = [...messages, { role: 'user', content: messageText }]
    setMessages(nextMessages)
    setInput('')
    setError('')
    setIsSending(true)
    setIsThinking(true)

    try {
      const response = await fetch(apiUrl('/api/chat'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          webSearchEnabled: canUseAdvancedTools && webSearchEnabled,
          userId,
          userEmail: sessionUser?.email ?? '',
          chatId: activeChatId,
          messages: nextMessages,
          attachments: outboundAttachments,
        }),
      })

      if (!response.ok) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string }
        throw new Error(payload.error ?? 'Chat request failed.')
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

  const handleAttachmentPick = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    if (files.length === 0) {
      return
    }

    const nextAttachments: UploadedFile[] = []

    for (const file of files) {
      try {
        const content = await file.text()
        nextAttachments.push({
          id: crypto.randomUUID(),
          name: file.name,
          type: file.type || 'text/plain',
          content: content.slice(0, MAX_ATTACHMENT_CHARS),
          size: file.size,
        })
      } catch {
        setError(`Unable to read ${file.name}.`)
      }
    }

    if (nextAttachments.length > 0) {
      setAttachments((current) => [...current, ...nextAttachments].slice(-8))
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
    const baseName = normalizeFilename(canvasText.split('\n')[0] ?? 'bag-v1')
    downloadBlob(canvasText || '', `${baseName}.txt`, 'text/plain;charset=utf-8')
  }

  const downloadPdfFile = async () => {
    const { jsPDF } = await import('jspdf')
    const pdf = new jsPDF({ unit: 'pt', format: 'a4' })
    const margin = 42
    const width = pdf.internal.pageSize.getWidth() - margin * 2
    const lines = pdf.splitTextToSize(canvasText || '', width)
    let cursorY = margin

    pdf.setFont('times', 'normal')
    pdf.setFontSize(12)
    for (const line of lines as string[]) {
      if (cursorY > pdf.internal.pageSize.getHeight() - margin) {
        pdf.addPage()
        cursorY = margin
      }
      pdf.text(line, margin, cursorY)
      cursorY += 18
    }

    const baseName = normalizeFilename(canvasText.split('\n')[0] ?? 'bag-v1')
    pdf.save(`${baseName}.pdf`)
  }

  const downloadWordFile = async () => {
    const { Document, Packer, Paragraph, TextRun } = await import('docx')
    const doc = new Document({
      sections: [
        {
          properties: {},
          children: (canvasText || '')
            .split('\n')
            .map((line) => new Paragraph({ children: [new TextRun(line || ' ')] })),
        },
      ],
    })

    const blob = await Packer.toBlob(doc)
    const baseName = normalizeFilename(canvasText.split('\n')[0] ?? 'bag-v1')
    saveBlob(blob, `${baseName}.docx`)
  }

  /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
     Settings
     ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

  const loadSettings = async () => {
    if (!sessionUser?.id) return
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
        if (payload.settings?.defaultModel) {
          setModel(payload.settings.defaultModel)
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
      if (response.ok) {
        setSettings((prev) => ({ ...prev, [key]: value }))
      }
    } catch {
      // Ignore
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
    setThreadMenuX(x)
    setThreadMenuY(y)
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
      await loadConversation(result.threadId)
    } else {
      setError(result.error || 'Failed to duplicate chat.')
    }
  }

  const handleDeleteThread = async () => {
    if (!threadMenuThreadId) return
    const result = await deleteThread(sessionUser!.id, threadMenuThreadId)
    if (result.ok) {
      closeThreadMenu()
      void syncWorkspace()
      // If the deleted thread was active, start a new one
      if (threadMenuThreadId === chatId) {
        await startNewConversation()
      }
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

        pdf.text(`Bag-v1 Conversation Export`, margin, cursorY)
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
          const roleLabel = msg.role === 'user' ? 'You' : 'Bag-v1'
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

        pdf.save(`bag-v1-export-${chatId}.pdf`)
      } else {
        const blob = await response.blob()
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = `bag-v1-export-${chatId}.${format === 'json' ? 'json' : 'md'}`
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
          <Image src="/Bag-v1.png" alt="Bag-v1" width={40} height={40} priority />
          <LoaderCircle className="spin" size={17} />
          <span>Loading Bag-v1…</span>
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
            <Image src="/Bag-v1.png" alt="Bag-v1" width={64} height={64} priority />
            <h1>Bag-v1</h1>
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
              onSuccess={async (signedInUser) => {
                setSessionUser(signedInUser)
                setUserId(signedInUser.id)
                window.location.reload()
              }}
            />
          )}
          <p className="auth-foot">
            Passwordless email code · {authMode === 'sign-up' ? 'New accounts are created on first sign-in.' : 'Your history syncs to this account.'}
          </p>
        </section>
      </main>
    )
  }

  return (
    <main className={`app ${isSidebarOpen ? 'sidebar-open' : 'sidebar-collapsed'}`} data-theme={settings.theme ?? 'dark'}>
      <aside className="sidebar" aria-label="Conversation sidebar">
        <div className="sidebar-top">
          <div className="brand-row">
            <div className="brand-logo" aria-hidden="true">
              <Image src="/Bag-v1.png" alt="" width={30} height={30} priority />
            </div>
            <span className="brand-name">Bag-v1, created by Fred Bagini, Evans Abekah, Randy Lomoko &amp; Joshua Tagoe</span>
            <button
              className="icon-btn"
              type="button"
              onClick={() => setIsSidebarOpen(false)}
              aria-label="Hide sidebar"
            >
              <Menu size={16} />
            </button>
          </div>
          <button className="new-chat-btn" type="button" onClick={() => void startNewConversation()}>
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
          {isWorkspaceLoading ? (
            <div className="sidebar-empty">Loading conversations…</div>
          ) : threads.length === 0 ? (
            <div className="sidebar-empty">No chats yet. Start a new one.</div>
          ) : (
            threads.map((thread) => {
              const active = thread.id === chatId
              return (
                <div key={thread.id} className={`thread-row${active ? ' active' : ''}`}>
                  <button
                    type="button"
                    className="thread-link"
                    onClick={() => void loadConversation(thread.id)}
                  >
                    <span className="thread-title">{thread.title}</span>
                    <span className="thread-preview">{thread.lastMessagePreview || 'No messages yet'}</span>
                  </button>
                  <button
                    type="button"
                    className="thread-more"
                    onClick={(event) => {
                      event.stopPropagation()
                      openThreadMenu(thread.id, event.clientX, event.clientY)
                    }}
                    aria-label="Thread options"
                  >
                    <MoreHorizontal size={15} />
                  </button>
                </div>
              )
            })
          )}

          <div className="sidebar-label">Memory</div>
          {memory.length === 0 ? (
            <div className="sidebar-empty">No saved notes yet.</div>
          ) : (
            memory.map((item) => (
              <div key={item.id} className="memory-note">
                <strong>{item.text}</strong>
                <small>{new Date(item.createdAt).toLocaleDateString()}</small>
              </div>
            ))
          )}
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
              onClick={() => setMode('chat')}
            >
              <MessageSquare size={14} /> Chat
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'agent'}
              className={mode === 'agent' ? 'on agent' : ''}
              onClick={() => setMode('agent')}
            >
              <Bot size={14} /> Agent
            </button>
          </div>

          <div className="topbar-spacer" />

          <div className="model-picker">
            <button
              className="model-trigger"
              type="button"
              onClick={() => setIsModelMenuOpen((current) => !current)}
              aria-expanded={isModelMenuOpen}
              aria-haspopup="menu"
            >
              <span className="model-trigger-copy">
                <small>Model</small>
                <strong>{currentModel.label}</strong>
              </span>
              <ChevronDown size={14} />
            </button>

            {isModelMenuOpen ? (
              <div className="model-popover" role="menu">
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
                    <Image src="/Bag-v1.png" alt="" width={54} height={54} priority />
                  </div>
                  <h2>What are we building?</h2>
                  <p>
                    Ask anything, drop in a file, or switch to Agent to let Bag-v1 work inside a folder on this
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
                const displayContent = isAssistant
                  ? formatAssistantDisplayText(message.content)
                  : message.content

                return (
                  <article key={`${message.role}-${index}`} className={`message ${message.role}`}>
                    <div className="message-meta">{message.role === 'user' ? 'You' : APP_NAME}</div>
                    <div className="bubble">{displayContent}</div>
                    <div className="message-actions">
                      <button
                        type="button"
                        className="message-action"
                        onClick={() => copyMessage(message.content)}
                        aria-label="Copy message"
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
                            disabled={feedbackSent.has(index)}
                          >
                            <ThumbsUp size={14} />
                          </button>
                          <button
                            type="button"
                            className={`message-action${feedbackSent.has(index) ? ' feedback-sent' : ''}`}
                            onClick={() => sendFeedback(index, -1)}
                            aria-label={feedbackSent.has(index) ? 'Feedback sent — unhelpful' : 'Unhelpful reply'}
                            disabled={feedbackSent.has(index)}
                          >
                            <ThumbsDown size={14} />
                          </button>
                        </>
                      ) : null}
                    </div>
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
          <div className="agent-stage">
            <div className="agent-timeline">
              <div className="pane-title">Tasks</div>
              {agentRuns.length === 0 ? (
                <div className="agent-empty">
                  <Bot size={24} />
                  <strong>Agent ready</strong>
                  <span>
                    Describe a build task below. Tool calls, edits, and command output will appear here as
                    cards.
                  </span>
                </div>
              ) : (
                agentRuns.map((run, i) => (
                  <article key={i} className="agent-run">
                    <div className="agent-run-prompt">{run.prompt}</div>
                    {run.log.length > 0 ? (
                      <div className="agent-run-tools">
                        {run.log.map((call, j) => (
                          <div key={j} className="agent-tool">
                            <span className="agent-tool-name">{call.tool}</span>
                            <span className="agent-tool-args">
                              {JSON.stringify(call.args).slice(0, 180)}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                    {run.reply ? <div className="agent-run-reply">{run.reply}</div> : null}
                    <div className="agent-run-status">{run.status || 'done'}</div>
                  </article>
                ))
              )}
              <div ref={messagesEndRef} />
            </div>

            <aside className="agent-inspector">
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
                    </li>
                  ))}
                </ul>
              )}
              <div className="pane-title" style={{ marginTop: 10 }}>
                Raw log
              </div>
              <pre className="raw-log">{agentLog || '—'}</pre>
            </aside>
          </div>
        )}

        <div className="composer-dock">
          <div className="composer-dock-inner">
            {mode === 'agent' ? (
              <div className="agent-bar">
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
                <span className="agent-status-text">{agentStatus || 'idle'}</span>
                <button
                  type="button"
                  className="button button-danger"
                  disabled={!isSending}
                  onClick={() => agentAbortRef.current?.abort()}
                >
                  <Square size={12} /> Stop
                </button>
              </div>
            ) : null}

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
                        <small>{attachment.type || 'file'}</small>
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
                placeholder={mode === 'agent' ? 'Describe what to build in the workspace…' : 'Ask Bag-v1 anything…'}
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
                  disabled={isSending || input.trim().length === 0}
                  aria-label="Send"
                  title="Send"
                >
                  {isSending ? <LoaderCircle size={17} className="spin" /> : <ArrowUpRight size={18} />}
                </button>
              </div>
            </form>

            <p className={`composer-note${error ? ' error-text' : ''}`}>
              {error ||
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
            <button className="export-button" type="button" onClick={downloadPdfFile} disabled={!canvasText.trim()}>
              <Download size={14} /> PDF
            </button>
            <button className="export-button" type="button" onClick={downloadWordFile} disabled={!canvasText.trim()}>
              <Download size={14} /> Word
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
          <div className="settings-card" onClick={(event) => event.stopPropagation()}>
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
                      setModel(event.target.value)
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
                  <div
                    className={`settings-toggle${settings.webSearchDefault === 'true' ? ' active' : ''}`}
                    onClick={() => {
                      const next = settings.webSearchDefault !== 'true'
                      void saveSetting('webSearchDefault', next ? 'true' : 'false')
                      setWebSearchEnabled(next)
                    }}
                    role="switch"
                    aria-checked={settings.webSearchDefault === 'true'}
                  >
                    <div className="settings-toggle-thumb" />
                  </div>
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
                    <input
                      className="settings-select"
                      type="password"
                      autoComplete="off"
                      placeholder={settings[key] ? '•••••••• (saved)' : 'sk-…'}
                      defaultValue={settings[key] ?? ''}
                      key={`${key}-${settings[key] ?? ''}`}
                      onBlur={(event) => {
                        const value = event.target.value.trim()
                        if (value && value !== settings[key]) void saveSetting(key, value)
                      }}
                    />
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
                  “Ollama” for both Chat and Agent mode. No API key needed.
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
                <div className="settings-section-title">Updates</div>
                <div className="settings-actions">
                  <button
                    className="export-button"
                    onClick={async () => {
                      try {
                        const r = await fetch('http://127.0.0.1:8100/update/check')
                        const d = await r.json()
                        if (d.updateAvailable) {
                          setError(`Update available: v${d.latest} (you have v${d.current}). Download: ${d.url}`)
                        } else if (d.latest) {
                          setError(`You're on the latest version (v${d.current}).`)
                        } else {
                          setError(d.error || 'Update check failed.')
                        }
                      } catch {
                        setError('Update check needs the local Agent service — use the desktop app, or check GitHub releases.')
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
