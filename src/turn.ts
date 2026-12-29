import path from 'node:path'
import type { PluginHostClient, PluginHostResult } from '@antumi/plugin-sdk'
import { ASKED, clip } from './shape.js'

// The turn that just ended, as the chat shows it: what was asked, what the agent said, and the tool calls
// that failed on the way. The host hands items back newest last.

const PAGE = 100

type Item = PluginHostResult<'conversations.items'>['items'][number]
type Conversation = PluginHostResult<'conversations.get'>['conversation']

export type Turn = {
  id: string
  title: string
  projects: string[]
  messages: { role: 'user' | 'assistant'; text: string }[]
  problems: { tool: string; summary: string }[]
}

// A conversation the user has archived, or one another product holds read-only, is not ours to write up. A
// task conversation the user can still read is, however it came to be.
const unreadable = (conversation: Conversation): boolean => conversation.archived === true || conversation.readOnly === true

// A turn's own words run from the marker of the turn before it to this one's, so a page of history left in
// the same reply is never mistaken for what this turn settled on.
function segment(items: readonly Item[], end: number): readonly Item[] {
  for (let index = end - 1; index >= 0; index--) {
    const item = items[index]
    if (item && item.kind === 'turn') return items.slice(index + 1, end)
  }
  return items.slice(0, end)
}

// A reply still streaming is the agent's thinking rather than what it settled on, and an empty message is the
// agent saying nothing, so neither is a turn's words.
function said(items: readonly Item[]): Turn['messages'] {
  const out: Turn['messages'] = []
  for (const item of items) {
    if (item.kind !== 'user' && item.kind !== 'assistant') continue
    if (item.kind === 'assistant' && item.streaming) continue
    const text = item.text.trim()
    if (!text) continue
    out.push({ role: item.kind, text: clip(text, ASKED.message) })
  }
  return out
}

// The problems the turn ran into, the way the chat shows them: a tool call that failed or was refused, and
// why. Only what the user could see go wrong, and only a few of them.
function problems(items: readonly Item[]): Turn['problems'] {
  const out: Turn['problems'] = []
  for (const item of items) {
    if (item.kind !== 'tool' || (item.status !== 'failed' && item.status !== 'denied')) continue
    const summary = clip([item.summary, item.excerpt ?? ''].join(' ').trim(), ASKED.tool)
    if (!summary || out.some((seen) => seen.summary === summary)) continue
    out.push({ tool: item.name, summary })
    if (out.length >= 5) break
  }
  return out
}

export async function readTurn(host: PluginHostClient, conversationId: string): Promise<Turn | null> {
  const { conversation } = await host.call('conversations.get', { id: conversationId })
  if (unreadable(conversation)) return null
  const { items } = await host.call('conversations.items', { id: conversationId, limit: PAGE })
  // The turn that just ended is the last one the host has settled, whatever came of it.
  let last: Item | undefined
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (!item) continue
    if (item.kind === 'turn' && item.state === 'completed') {
      last = item
      break
    }
  }
  if (!last) return null
  const own = segment(items, items.indexOf(last))
  return {
    id: last.id,
    title: conversation.title,
    projects: [...new Set(conversation.projects.map((project) => path.basename(project)).filter(Boolean))],
    messages: said(own),
    problems: problems(own)
  }
}