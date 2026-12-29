export type ModelOption = {
  id: string
  label: string
  category: string
  description: string
  bestFor: string
  /** Set for local Ollama models: true when Ollama reports tool-calling support. */
  supportsTools?: boolean
  /** Model context window reported by the provider, when known. */
  contextLength?: number | null
}

const MODEL_ID_ALIASES: Record<string, string> = {
  'meta-llama/llama-3.1-8b-instruct:free': 'meta-llama/llama-3.1-8b-instruct',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning': 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  'nvidia/nemotron-3.5-lightning': 'nvidia/nemotron-3.5-lightning:free',
  'nvidia/nemotron-3.5-lightning:free': 'nvidia/nemotron-3.5-lightning:free',
}

export const APP_NAME = 'Bag-v2'
export const DEFAULT_MODEL =
  normalizeModelId(
    process.env.OPENROUTER_DEFAULT_MODEL ??
      process.env.OPENROUTER_MODEL ??
      'meta-llama/llama-3.1-8b-instruct',
  )
// Default voice: an ElevenLabs account voice. ElevenLabs routing is independent
// of the OpenRouter account, so this stays reliable even when OpenRouter
// provider availability shifts between keys. deepgram/flux-tts:free is NOT the
// default because it 404s ("No endpoints found") on the current OpenRouter
// account — its availability is account-specific.
export const DEFAULT_TTS_MODEL = 'elevenlabs/pNInz6obpgDQGcFmaJgB'
export const DEFAULT_STT_MODEL = 'openai/whisper-large-v3-turbo'
export const FALLBACK_STT_MODEL = 'qwen/qwen3-asr-0.6b'

export const SYSTEM_PROMPT = `You are ${APP_NAME}, created by Fred Bagini, Evans Abekah, Randy Lomoko & Joshua Tagoe, a warm, helpful AI assistant.
Think briefly before answering, then respond in a calm, professional, and natural way.
Always present yourself as Bag-v2, no matter which underlying model is selected.
Keep answers direct, useful, and well-structured.
If the user asks for code or product help, give clear steps and mention tradeoffs briefly.
Avoid overexplaining unless the user asks for detail.`

export const MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'openrouter/free',
    label: 'OpenRouter Free Router',
    category: 'OpenRouter',
    description: 'Free auto-router that picks a working free model — verified live 2026-11-08.',
    bestFor: 'Always-available free chat',
  },
  {
    id: 'recursive/flint-v1.1:free',
    label: 'Recursive Flint v1.1 (Free)',
    category: 'OpenRouter',
    description: 'Free Flint model via OpenRouter — verified live 2026-11-08.',
    bestFor: 'General chat & reasoning',
  },
  {
    id: 'liquid/lfm-3-1.7b:free',
    label: 'Liquid LFM 3 1.7B (Free)',
    category: 'OpenRouter',
    description: 'Free lightweight Liquid model via OpenRouter — verified live 2026-12-26.',
    bestFor: 'Fast general chat',
  },
  {
    id: 'meta-llama/llama-3.1-8b-instruct',
    label: 'Llama 3.1 8B',
    category: 'Llama',
    description: 'Strong general-purpose model.',
    bestFor: 'Balanced everyday chat',
  },
  {
    id: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    label: 'Nemotron 3 Nano Omni (Free)',
    category: 'NVIDIA',
    description: 'Free Nemotron Nano reasoning via OpenRouter — verified.',
    bestFor: 'Reasoning & coding',
  },
  {
    id: 'nvidia/nemotron-3.5-lightning:free',
    label: 'Nemotron 3.5 Lightning (Free)',
    category: 'NVIDIA',
    description: 'Free fast Nemotron via OpenRouter — verified.',
    bestFor: 'Fast general chat',
  },
  {
    id: 'nvidia/nemotron-3.5-super-vl:free',
    label: 'Nemotron 3.5 Super VL (Free)',
    category: 'NVIDIA',
    description: 'Free Nemotron Super VL via OpenRouter — verified live 2026-11-08.',
    bestFor: 'Multimodal reasoning',
  },
  {
    id: 'mistralai/mistral-nemo',
    label: 'Mistral Nemo',
    category: 'Mistral',
    description: 'Strong all-rounder from Mistral.',
    bestFor: 'Reasoning and chat',
  },
  {
    id: 'mistralai/mistral-small-24b-instruct-2501',
    label: 'Mistral Small 24B 2501',
    category: 'Mistral',
    description: 'Useful for balanced quality.',
    bestFor: 'Balanced responses',
  },
  {
    id: 'mistralai/mistral-small-3.2-24b-instruct',
    label: 'Mistral Small 3.2 24B',
    category: 'Mistral',
    description: 'Newer Mistral instruction model.',
    bestFor: 'General assistant work',
  },
  {
    id: 'qwen/qwen3-235b-a22b-2507',
    label: 'Qwen3 235B A22B 2507',
    category: 'Qwen',
    description: 'Very large Qwen option.',
    bestFor: 'Maximum capability',
  },
  {
    id: 'nvidia/nemotron-3-super-120b-a12b',
    label: 'Nemotron-3 Super 120B',
    category: 'NVIDIA',
    description: 'NVIDIA flagship MoE with 1M context.',
    bestFor: 'Agentic reasoning & coding',
  },
  {
    id: 'deepseek-ai/deepseek-v3.2',
    label: 'DeepSeek V3.2',
    category: 'NVIDIA',
    description: 'State-of-the-art 685B reasoning LLM.',
    bestFor: 'Reasoning & coding',
  },
  {
    id: 'minimaxai/minimax-m2.7',
    label: 'MiniMax M2.7',
    category: 'NVIDIA',
    description: '230B MoE strong on coding & reasoning.',
    bestFor: 'Coding & office tasks',
  },
  {
    id: 'z-ai/glm-5.1',
    label: 'GLM 5.1',
    category: 'NVIDIA',
    description: 'Zhipu flagship, agentic & multilingual.',
    bestFor: 'Agentic tasks & multilingual chat',
  },
  {
    id: 'moonshotai/kimi-k2.5',
    label: 'Kimi K2.5',
    category: 'NVIDIA',
    description: '1T MoE with 100K context.',
    bestFor: 'Long-context reasoning',
  },
  {
    id: 'meta/llama-4-maverick',
    label: 'Llama 4 Maverick',
    category: 'NVIDIA',
    description: 'Meta latest open multimodal model.',
    bestFor: 'General-purpose chat & reasoning',
  },
  {
    id: 'google/gemma-4-31b-it',
    label: 'Gemma 4 31B IT',
    category: 'NVIDIA',
    description: 'Google Gemma 4, agentic & efficient.',
    bestFor: 'Agentic tasks & general chat',
  },
]

export const TTS_MODEL_OPTIONS: ModelOption[] = [
  {
    id: 'fish-audio/s2.1-pro-free:free',
    label: 'S2.1 Pro Free (Free)',
    category: 'TTS',
    description: 'Free Fish Audio multilingual voice via OpenRouter.',
    bestFor: 'Multilingual voice output',
  },
  {
    id: 'elevenlabs/pNInz6obpgDQGcFmaJgB',
    label: 'Adam (ElevenLabs) — Default',
    category: 'TTS',
    description: 'Deep, conversational male voice. Independent of OpenRouter routing.',
    bestFor: 'Everyday hands-free conversation',
  },
  {
    id: 'elevenlabs/hpp4J3VqNfWAUOO0d1Us',
    label: 'Bella (ElevenLabs)',
    category: 'TTS',
    description: 'Professional, bright, warm. Middle-aged female, American.',
    bestFor: 'Warm professional narration',
  },
  {
    id: 'elevenlabs/CwhRBWXzGAHq8TQ4Fs17',
    label: 'Roger (ElevenLabs)',
    category: 'TTS',
    description: 'Laid-back, casual, resonant. Middle-aged male, American.',
    bestFor: 'Casual conversational voice',
  },
  {
    id: 'elevenlabs/EXAVITQu4vr4xnSDxMaL',
    label: 'Sarah (ElevenLabs)',
    category: 'TTS',
    description: 'Mature, reassuring, confident. Young female, American.',
    bestFor: 'Reassuring assistant voice',
  },
  {
    id: 'elevenlabs/FGY2WhTYpPnrIDTdsKH5',
    label: 'Laura (ElevenLabs)',
    category: 'TTS',
    description: 'Enthusiast, quirky attitude. Young female, American.',
    bestFor: 'Playful energetic voice',
  },
  {
    id: 'elevenlabs/IKne3meq5aSn9XLyUdCD',
    label: 'Charlie (ElevenLabs)',
    category: 'TTS',
    description: 'Deep, confident, energetic. Young male, Australian.',
    bestFor: 'Bold youthful voice',
  },
  {
    id: 'elevenlabs/JBFqnCBsd6RMkjVDRZzb',
    label: 'George (ElevenLabs)',
    category: 'TTS',
    description: 'Warm, captivating storyteller. Middle-aged male, British.',
    bestFor: 'Storytelling voice',
  },
  {
    id: 'elevenlabs/N2lVS1w4EtoT3dr4eOWO',
    label: 'Callum (ElevenLabs)',
    category: 'TTS',
    description: 'Husky trickster. Middle-aged male, American.',
    bestFor: 'Character voice',
  },
  {
    id: 'elevenlabs/SAz9YHcvj6GT2YYXdXww',
    label: 'River (ElevenLabs)',
    category: 'TTS',
    description: 'Relaxed, neutral, informative. Middle-aged, American.',
    bestFor: 'Neutral informative voice',
  },
  {
    id: 'elevenlabs/SOYHLrjzK2X1ezoPC6cr',
    label: 'Harry (ElevenLabs)',
    category: 'TTS',
    description: 'Fierce warrior. Young male, American.',
    bestFor: 'Dramatic voice',
  },
  {
    id: 'elevenlabs/TX3LPaxmHKxFdv7VOQHJ',
    label: 'Liam (ElevenLabs)',
    category: 'TTS',
    description: 'Energetic, social media creator. Young male, American.',
    bestFor: 'Upbeat creator voice',
  },
  {
    id: 'elevenlabs/Xb7hH8MSUJpSbSDYk0k2',
    label: 'Alice (ElevenLabs)',
    category: 'TTS',
    description: 'Clear, engaging educator. Middle-aged female, British.',
    bestFor: 'Educational voice',
  },
  {
    id: 'elevenlabs/XrExE9yKIg1WjnnlVkGX',
    label: 'Matilda (ElevenLabs)',
    category: 'TTS',
    description: 'Knowledgeable, professional. Middle-aged female, American.',
    bestFor: 'Professional voice',
  },
  {
    id: 'elevenlabs/bIHbv24MWmeRgasZH58o',
    label: 'Will (ElevenLabs)',
    category: 'TTS',
    description: 'Relaxed optimist. Young male, American.',
    bestFor: 'Friendly casual voice',
  },
  {
    id: 'elevenlabs/cgSgspJ2msm6clMCkdW9',
    label: 'Jessica (ElevenLabs)',
    category: 'TTS',
    description: 'Playful, bright, warm. Young female, American.',
    bestFor: 'Cheerful voice',
  },
  {
    id: 'elevenlabs/cjVigY5qzO86Huf0OWal',
    label: 'Eric (ElevenLabs)',
    category: 'TTS',
    description: 'Smooth, trustworthy. Middle-aged male, American.',
    bestFor: 'Trustworthy narrator',
  },
  {
    id: 'elevenlabs/iP95p4xoKVk53GoZ742B',
    label: 'Chris (ElevenLabs)',
    category: 'TTS',
    description: 'Charming, down-to-earth. Middle-aged male, American.',
    bestFor: 'Down-to-earth voice',
  },
  {
    id: 'elevenlabs/nPczCjzI2devNBz1zQrb',
    label: 'Brian (ElevenLabs)',
    category: 'TTS',
    description: 'Deep, resonant and comforting. Middle-aged male, American.',
    bestFor: 'Deep comforting voice',
  },
  {
    id: 'elevenlabs/onwK4e9ZLuTAKqWW03F9',
    label: 'Daniel (ElevenLabs)',
    category: 'TTS',
    description: 'Steady broadcaster. Middle-aged male, British.',
    bestFor: 'Broadcast voice',
  },
  {
    id: 'elevenlabs/pFZP5JQG7iQjIQuC4Bku',
    label: 'Lily (ElevenLabs)',
    category: 'TTS',
    description: 'Velvety actress. Middle-aged female, British.',
    bestFor: 'Elegant voice',
  },
  {
    id: 'elevenlabs/pNInz6obpgDQGcFmaJgB',
    label: 'Adam (ElevenLabs)',
    category: 'TTS',
    description: 'Dominant, firm. Middle-aged male, American.',
    bestFor: 'Authoritative voice',
  },
  {
    id: 'elevenlabs/pqHfZKP75CvOlQylNhV4',
    label: 'Bill (ElevenLabs)',
    category: 'TTS',
    description: 'Wise, mature, balanced. Old male, American.',
    bestFor: 'Wise narrator voice',
  },
]

const ALLOWED_MODEL_IDS = new Set(MODEL_OPTIONS.map((model) => model.id))

export function getModelOptions() {
  const envModels = process.env.OPENROUTER_MODELS
    ?.split(',')
    .map((model) => model.trim())
    .filter((model) => Boolean(model) && ALLOWED_MODEL_IDS.has(normalizeModelId(model)))

  if (!envModels?.length) {
    return MODEL_OPTIONS
  }

  const defaultsById = new Map(MODEL_OPTIONS.map((model) => [model.id, model]))

  const fromEnv = envModels
    .map((modelId) => defaultsById.get(normalizeModelId(modelId)) ?? getModelOption(modelId))
    .filter(Boolean) as ModelOption[]

  const nvidiaModels = MODEL_OPTIONS.filter((model) => model.category === 'NVIDIA')
  const seenIds = new Set(fromEnv.map((m) => m.id))

  return [...fromEnv, ...nvidiaModels.filter((m) => !seenIds.has(m.id))]
}

export function getModelOption(modelId: string) {
  const normalizedId = normalizeModelId(modelId)
  return MODEL_OPTIONS.find((model) => model.id === normalizedId) ?? MODEL_OPTIONS[0]
}

export function normalizeModelId(modelId: string) {
  return MODEL_ID_ALIASES[modelId] ?? modelId
}

// Curated for coding and native function calling on the indicated provider.
// Endpoint availability still depends on the provider and account.
// Local Ollama models are also eligible for Agent when Ollama reports the
// "tools" capability for them (see getAgentModelOptions).
const AGENT_MODEL_PROVIDERS: Record<string, 'openrouter' | 'nvidia' | 'bagfree'> = {
  'qwen/qwen3-235b-a22b-2507': 'openrouter',
  'mistralai/mistral-small-3.2-24b-instruct': 'openrouter',
  'nvidia/nemotron-3-super-120b-a12b': 'nvidia',
  'minimaxai/minimax-m2.7': 'nvidia',
  // Bag-v2 free access: runs through the /api/free-chat proxy with the
  // user's app token; the real OpenRouter key stays server-side.
  'meta-llama/llama-3.1-8b-instruct': 'bagfree',
}

export type AgentModelProvider = 'openrouter' | 'nvidia' | 'bagfree' | 'ollama'

export function agentModelProvider(id: string): AgentModelProvider | undefined {
  const normalized = normalizeModelId(id)
  if (normalized.startsWith('ollama:')) {
    return 'ollama'
  }
  return AGENT_MODEL_PROVIDERS[normalized]
}

export function getAgentModelOptions(options: ModelOption[]) {
  return options.filter((option) => {
    const provider = agentModelProvider(option.id)
    if (!provider) return false
    // Local Ollama models only join Agent mode when Ollama reports tool calling.
    if (provider === 'ollama') return option.supportsTools === true
    return true
  })
}
