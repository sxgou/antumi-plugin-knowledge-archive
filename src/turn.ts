import path from 'node:path'
import type { PluginHostClient, PluginHostResult } from '@antumi/plugin-sdk'
import { ASKED, clip, redact } from './shape.js'

// The turn that just ended, as the chat shows it: what was asked, what the agent said, and the tool calls
// that failed on the way. The host hands a conversation's history back newest last, a page at a time, and hands
// back the cursor for the page before it.

const PAGE = 100
// A conversation can run to years, and a turn the user has moved on from is looked for by paging back to it.
// A turn not found in this many pages is left alone rather than looked for forever.
const PAGES = 10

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
    out.push({ role: item.kind, text: clip(redact(text), ASKED.message) })
  }
  return out
}

// The problems the turn ran into, the way the chat shows them: a tool call that failed or was refused, and
// why. Only what the user could see go wrong, and only a few of them.
function problems(items: readonly Item[]): Turn['problems'] {
  const out: Turn['problems'] = []
  for (const item of items) {
    if (item.kind !== 'tool' || (item.status !== 'failed' && item.status !== 'denied')) continue
    const summary = clip(redact([item.summary, item.excerpt ?? ''].join(' ').trim()), ASKED.tool)
    if (!summary || out.some((seen) => seen.summary === summary)) continue
    out.push({ tool: item.name, summary })
    if (out.length >= 5) break
  }
  return out
}

// The heading of a note, read from the conversation rather than from the turn: a name, and the folders it ran in.
const heading = (conversation: Conversation): Pick<Turn, 'title' | 'projects'> => ({
  title: redact(conversation.title),
  projects: [...new Set(conversation.projects.map((project) => path.basename(project)).filter(Boolean))]
})

// One page of a conversation's history, and the cursor for the page before it. There is no cursor once the
// oldest page has been read, which is how a caller knows to stop.
async function page(host: PluginHostClient, conversationId: string, before?: string): Promise<{ items: readonly Item[]; before: string | null }> {
  const result = await host.call('conversations.items', { id: conversationId, limit: PAGE, ...(before ? { before } : {}) })
  return { items: result.items, before: result.before }
}

// The turn the user is looking at, which is the one that ended last. A conversation with no settled turn has
// nothing to write up, and reading its whole history to find out would be no way to find out.
export async function latestCompletedTurnId(host: PluginHostClient, conversationId: string): Promise<string | null> {
  const { items } = await page(host, conversationId)
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (!item) continue
    if (item.kind === 'turn' && item.state === 'completed') return item.id
  }
  return null
}

// What one turn was. A turn the user has moved on from is found by paging back to it, so a note is written up
// for the turn that is owed rather than for whichever turn is latest now.
export async function readTurn(host: PluginHostClient, conversationId: string, turnId?: string): Promise<Turn | null> {
  const { conversation } = await host.call('conversations.get', { id: conversationId })
  if (unreadable(conversation)) return null

  const write = (id: string, items: readonly Item[]): Turn => ({
    id,
    ...heading(conversation),
    messages: said(items),
    problems: problems(items)
  })

  if (!turnId) {
    const { items } = await page(host, conversationId)
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]
      if (!item) continue
      if (item.kind === 'turn' && item.state === 'completed') return write(item.id, segment(items, index))
    }
    return null
  }

  // A turn's own words run from the marker of the turn before it to this one's, and that marker is not always on
  // the page the turn began on: a page can end between a turn's last message and its marker. So an older page is
  // read and joined in front, up to the same limit, until there is a marker to run from.
  let before: string | null = null
  let items: readonly Item[] = []
  let at = -1
  for (let walked = 0; walked < PAGES; walked++) {
    const pageOf = await page(host, conversationId, before ?? undefined)
    // An older page goes in front of what has been read so far, since history comes back newest last.
    items = [...pageOf.items, ...items]
    const here = items.findIndex((item) => item?.kind === 'turn' && item.id === turnId)
    if (here >= 0) {
      // The turn is here, and what came before it is the turn that closed before this one.
      at = here
      // Where this turn's words start was read on a page already read, so nothing earlier is read.
      if (items.slice(0, here).some((item) => item?.kind === 'turn')) break
    }
    if (!pageOf.before) {
      // The oldest page has been read, so there is nothing earlier to read.
      break
    }
    before = pageOf.before
  }
  // The turn that was found is written up from what was read even when the reading ran out of pages before its
  // beginning was found: a note about the part of the turn that was read is worth more than no note at all, and
  // only a turn whose id was never read back is dropped.
  return at < 0 ? null : write(turnId, segment(items, at))
}