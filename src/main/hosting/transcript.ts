import { createHash } from 'node:crypto'
import type { MessagePart } from '../../shared/types'
import type { HostReply } from '../../shared/hosting'
import { getDb } from '../db/database'
import { validateForwardedImages } from '../services/attachments'

// Only transmit display fields, never the model's argument object. Prefer recent
// parts, and omit whole images/diffs rather than sending corrupt partial data.
export function displayParts(
  input: unknown,
  live: boolean,
  budget = { bytes: 5_000_000, nodes: 1000 },
  depth = 0
): MessagePart[] {
  if (!Array.isArray(input) || depth > 3) return []
  const result: MessagePart[] = []
  function image(value: unknown): string | undefined {
    if (typeof value !== 'string' || value.length > budget.bytes - 4096) return
    const mediaType = /^data:(image\/\w+);base64,/.exec(value)?.[1]
    if (!mediaType) return
    try {
      validateForwardedImages([{ dataUrl: value, mediaType }])
      return value
    } catch {
      return
    }
  }
  for (let i = input.length - 1; i >= 0 && budget.nodes > 0 && budget.bytes > 0; i--) {
    const p = input[i] as MessagePart
    if (!p || typeof p !== 'object') continue
    let part: MessagePart
    if ((p.type === 'text' || p.type === 'reasoning') && typeof p.text === 'string') {
      part = { type: p.type, text: p.text.slice(-64000) }
    } else if (p.type === 'image') {
      const dataUrl = image(p.dataUrl)
      if (!dataUrl) continue
      part = {
        type: 'image',
        dataUrl,
        mediaType: dataUrl.slice(5, dataUrl.indexOf(';')),
        name: typeof p.name === 'string' ? p.name.slice(0, 512) : undefined
      }
    } else if (p.type === 'tool' && typeof p.tool === 'string') {
      const state =
        p.state === 'running' && live ? 'running' : p.state === 'done' ? 'done' : 'error'
      part = {
        type: 'tool',
        tool: p.tool.slice(0, 160),
        state,
        cancellable: state === 'running' && !depth && !!p.cancellable
      }
      if (typeof p.title === 'string') part.title = p.title.slice(0, 512)
      if (typeof p.callId === 'string') part.callId = p.callId.slice(0, 512)
      if (typeof p.resultFor === 'string') part.resultFor = p.resultFor.slice(0, 512)
      if (typeof p.subChatId === 'string' && !depth) part.subChatId = p.subChatId
      if (Array.isArray(p.input?.tasks)) part.input = { tasks: [] }
      if (typeof p.output === 'string')
        part.output = p.output.length > 16000 ? '[...]\n' + p.output.slice(-16000) : p.output
      if (p.image) part.image = image(p.image)
      if (
        p.diff &&
        typeof p.diff.path === 'string' &&
        typeof p.diff.before === 'string' &&
        typeof p.diff.after === 'string' &&
        p.diff.before.length + p.diff.after.length < 64000
      ) {
        part.diff = { path: p.diff.path.slice(0, 1024), before: p.diff.before, after: p.diff.after }
      }
    } else continue
    const size = Buffer.byteLength(JSON.stringify(part)) + 2
    if (size > budget.bytes) continue
    budget.nodes--
    budget.bytes -= size
    if (depth < 3 && part.type === 'tool' && p.type === 'tool' && p.children)
      part.children = displayParts(p.children, live, budget, depth + 1)
    result.push(part)
  }
  return result.reverse()
}

export function history(
  id: string,
  previous?: string,
  since = 0,
  summaryLength = 0
): Pick<HostReply, 'historyKey' | 'messages' | 'tokens'> {
  const db = getDb()
  const rows = db
    .prepare(
      `SELECT m.id,m.role,m.created_at AS createdAt,
    (SELECT substr(q.error,1,500) FROM queue q WHERE q.chat_id=m.chat_id AND q.message_id=m.id AND q.state='failed' LIMIT 1) AS failure
    FROM messages m WHERE m.chat_id=? ORDER BY m.created_at DESC,m.rowid DESC LIMIT 100`
    )
    .all(id) as { id: string; role: string; createdAt: number; failure: string | null }[]
  const historyKey = createHash('sha256')
    .update(JSON.stringify([since, summaryLength, rows]))
    .digest('hex')
  if (historyKey === previous) return { historyKey }
  const budget = { bytes: 9_000_000, nodes: 3000 }
  const get = db.prepare(
    'SELECT substr(content,1,32000) AS content,parts FROM messages WHERE id=? AND chat_id=?'
  )
  const messages: NonNullable<HostReply['messages']> = []
  const tokens = {
    messagesTokens: 0,
    toolTokens: 0,
    otherTokens: 0,
    systemTokens: Math.ceil(summaryLength / 4),
    toolDefsTokens: 1100
  }
  for (const row of rows) {
    const raw = get.get(row.id, id) as { content: string; parts: string | null }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw.parts ?? '[]')
    } catch {
      parsed = []
    }
    const parts = displayParts(parsed, false, budget)
    if (row.createdAt > since && Array.isArray(parsed))
      for (const part of parsed) {
        if (part?.type === 'image') tokens.otherTokens += 800
        else if (part?.type === 'tool')
          tokens.toolTokens += Math.ceil((part.output?.length ?? 0) / 4)
        else if (typeof part?.text === 'string')
          tokens.messagesTokens += Math.ceil(part.text.length / 4)
      }
    const attachments: string[] = Array.isArray(parsed)
      ? parsed
          .filter((p) => p?.type === 'image')
          .map((p) => String(p.name || 'image').slice(0, 512))
      : []
    const content = raw.content ?? ''
    budget.bytes -= Buffer.byteLength(JSON.stringify(content))
    messages.push({ ...row, content, parts, attachments })
    if (budget.bytes <= 0) break
  }
  return { historyKey, messages: messages.reverse(), tokens }
}
