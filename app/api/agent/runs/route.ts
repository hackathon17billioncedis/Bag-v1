import { NextResponse } from 'next/server'
import { getSessionUserFromRequest } from '@/lib/auth'
import { appendMemoryNote, getAgentRuns, getUserSettings, saveAgentRun, type AgentRun } from '@/lib/persistence'
import { extractMemory } from '@/lib/memory-context'
import { DEFAULT_MODEL } from '@/lib/models'

export async function GET(request: Request) {
  const user = await getSessionUserFromRequest(request)
  if (!user) return NextResponse.json({ error: 'Sign in to view agent history.' }, { status: 401 })
  const id = new URL(request.url).searchParams.get('chatId')?.trim() ?? ''
  const runs = id ? await getAgentRuns(user.id, id) : null
  return runs ? NextResponse.json({ runs }) : NextResponse.json({ error: 'Agent history unavailable.' }, { status: 404 })
}

export async function POST(request: Request) {
  const user = await getSessionUserFromRequest(request)
  if (!user) return NextResponse.json({ error: 'Sign in to save agent history.' }, { status: 401 })
  let body: { chatId?: string; model?: string; run?: Partial<AgentRun> }
  try { body = await request.json() } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
  }
  const run = body.run
  if (typeof body.chatId !== 'string' || !run || typeof run.prompt !== 'string' || !run.prompt.trim() || typeof run.reply !== 'string') {
    return NextResponse.json({ error: 'A chat and run are required.' }, { status: 400 })
  }
  const clean: AgentRun = {
    prompt: run.prompt.slice(0, 20000), reply: run.reply.slice(0, 100000),
    status: typeof run.status === 'string' ? run.status.slice(0, 80) : 'done',
    workspace: typeof run.workspace === 'string' ? run.workspace.slice(0, 1024) : '',
    ...(run.usage && typeof run.usage === 'object' ? {
      usage: {
        promptTokens: Number(run.usage.promptTokens) || 0,
        completionTokens: Number(run.usage.completionTokens) || 0,
        totalTokens: Number(run.usage.totalTokens) || 0,
        calls: Number(run.usage.calls) || 0,
        totalPromptTokens: Number(run.usage.totalPromptTokens) || 0,
      },
    } : {}),
    log: Array.isArray(run.log) ? run.log.slice(0, 150).filter((entry) => entry && typeof entry.tool === 'string').map((entry) => ({
      tool: entry.tool.slice(0, 100),
      ...(typeof entry.step === 'number' ? { step: entry.step } : {}),
      ...(typeof entry.status === 'string' ? { status: entry.status.slice(0, 30) } : {}),
      ...(typeof entry.summary === 'string' ? { summary: entry.summary.slice(0, 400) } : {}),
      ...(typeof entry.preview === 'string' ? { preview: entry.preview.slice(0, 1200) } : {}),
      ...(typeof entry.durationMs === 'number' ? { durationMs: entry.durationMs } : {}),
      args: {
        ...(typeof entry.args?.path === 'string' ? { path: entry.args.path.slice(0, 500) } : {}),
        ...(typeof entry.args?.task === 'string' ? { task: entry.args.task.slice(0, 1000) } : {}),
        ...(typeof entry.args?.command === 'string' ? { command: entry.args.command.slice(0, 500) } : {}),
        ...(typeof entry.args?.query === 'string' ? { query: entry.args.query.slice(0, 300) } : {}),
        ...(typeof entry.args?.pattern === 'string' ? { pattern: entry.args.pattern.slice(0, 300) } : {}),
        ...(typeof entry.args?.glob === 'string' ? { glob: entry.args.glob.slice(0, 200) } : {}),
        ...(typeof entry.args?.count === 'number' ? { count: entry.args.count } : {}),
        ...(typeof entry.args?.messages === 'number' ? { messages: entry.args.messages } : {}),
        ...(typeof entry.args?.before === 'number' ? { before: entry.args.before } : {}),
        ...(typeof entry.args?.after === 'number' ? { after: entry.args.after } : {}),
        ...(Array.isArray(entry.args?.files) ? { files: entry.args.files.filter((f): f is string => typeof f === 'string').slice(0, 30).map(f => f.slice(0, 500)) } : {}),
      },
    })) : [],
  }
  if (!await saveAgentRun(user.id, body.chatId, clean, typeof body.model === 'string' ? body.model : DEFAULT_MODEL)) {
    return NextResponse.json({ error: 'Could not save agent history.' }, { status: 503 })
  }
  const settings = (await getUserSettings(user.id)).settings
  const note = settings.memoryEnabled !== 'false' ? extractMemory(clean.prompt) : null
  if (note) await appendMemoryNote(user.id, {
    id: crypto.randomUUID(), text: note, createdAt: new Date().toISOString(), sourceChatId: body.chatId,
  })
  return NextResponse.json({ ok: true, run: clean })
}
