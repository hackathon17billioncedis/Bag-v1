import { NextResponse } from 'next/server'
import { getSessionUserFromRequest } from '@/lib/auth'
import { getRelevantChatHistory, getUserMemory, getUserSettings } from '@/lib/persistence'
import { memoryContext } from '@/lib/memory-context'

export async function POST(request: Request) {
  const user = await getSessionUserFromRequest(request)
  if (!user) return NextResponse.json({ error: 'Sign in to use agent context.' }, { status: 401 })
  let body: { chatId?: string; prompt?: string }
  try { body = await request.json() } catch {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
  }
  const settings = (await getUserSettings(user.id)).settings
  if (settings.memoryEnabled === 'false') return NextResponse.json({ saved: [], past: [] })
  const [memory, past] = await Promise.all([
    getUserMemory(user.id),
    settings.referenceChatHistory === 'true'
      ? getRelevantChatHistory(user.id, typeof body.chatId === 'string' ? body.chatId : '', typeof body.prompt === 'string' ? body.prompt.slice(0, 20000) : '')
      : Promise.resolve([] as string[]),
  ])
  return NextResponse.json({ saved: memoryContext(memory.items), past })
}
