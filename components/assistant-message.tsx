import { Fragment, type ReactNode } from 'react'

function inlineText(text: string): ReactNode[] {
  const parts = text.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*)/g)
  return parts.map((part, index) => {
    if (part.startsWith('\x60') && part.endsWith('\x60')) return <code key={index}>{part.slice(1, -1)}</code>
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>
    return <Fragment key={index}>{part}</Fragment>
  })
}

/** Render the common formatting used in assistant replies without interpreting HTML. */
export function AssistantMessage({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (/^\s*\x60\x60\x60/.test(line)) {
      const language = line.trim().slice(3).trim()
      const code: string[] = []
      i++
      while (i < lines.length && !/^\s*\x60\x60\x60/.test(lines[i])) code.push(lines[i++])
      if (i < lines.length) i++
      blocks.push(<div className="reply-code" key={i}>
        {language && <div className="reply-code-label">{language}</div>}
        <pre><code>{code.join('\n')}</code></pre>
      </div>)
      continue
    }
    if (!line.trim()) { i++; continue }
    const heading = line.match(/^\s*(#{1,6})\s+(.+)$/)
    if (heading) {
      blocks.push(<div className="reply-heading" key={i}>{inlineText(heading[2])}</div>)
      i++
      continue
    }
    const listPattern = /^\s*(?:([-*+])|(\d+)\.)\s+(.+)$/
    const first = line.match(listPattern)
    if (first) {
      const ordered = Boolean(first[2])
      const start = ordered ? Number(first[2]) : undefined
      const items: ReactNode[] = []
      while (i < lines.length) {
        const match = lines[i].match(listPattern)
        if (!match || Boolean(match[2]) !== ordered) break
        items.push(<li key={i}>{inlineText(match[3])}</li>)
        i++
      }
      blocks.push(ordered ? <ol key={i} start={start}>{items}</ol> : <ul key={i}>{items}</ul>)
      continue
    }
    const paragraph: string[] = [line]
    i++
    while (i < lines.length && lines[i].trim() && !/^\s*(?:\x60\x60\x60|#{1,6}\s)/.test(lines[i]) && !listPattern.test(lines[i])) {
      paragraph.push(lines[i++])
    }
    blocks.push(<p key={i}>{inlineText(paragraph.join('\n'))}</p>)
  }
  return <div className="assistant-message">{blocks}</div>
}
