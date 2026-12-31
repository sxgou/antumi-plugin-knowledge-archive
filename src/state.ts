import type { PluginHostClient } from '@antumi/plugin-sdk'

// What has been filed and what is still owed, in the plugin's own storage. A plugin's backend is a short-lived
// process the host starts per call, so nothing here is remembered in memory: it is written down, or it is
// forgotten.
//
// Only metadata is written down. A turn's id, when it was last tried, and how many times — never a word of the
// conversation itself, which the host can hand back again at any time.
//
// A turn is owed a note until a note comes of it, or until it has been tried enough. A list that has run out is
// dropped rather than left empty, so a conversation the plugin has given up on is not read again.
//
// Nothing here decides whether a turn is worth another try: the event asks about the turn that just ended, and the
// schedule asks about whatever is still owed. This only keeps track of who is owed what.

// How many times a turn is tried before it is left to the user, and how long a mark is worth acting on.
const ATTEMPTS = 3
const AGE = 7 * 24 * 60 * 60 * 1000
const KEEP = 200

type Mark = { turnId: string; at: number; attempts: number }

const FILED = 'done:'
const OWED = 'pending:'

async function read(host: PluginHostClient, key: string): Promise<Mark[]> {
  const value = await host.storage.get(key)
  if (!Array.isArray(value)) return []
  const now = Date.now()
  const marks: Mark[] = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const { turnId, at, attempts } = item as Record<string, unknown>
    // A mark too old to act on owes nothing, and a mark that is not one of ours is nothing at all.
    if (typeof turnId !== 'string' || typeof at !== 'number' || now - at >= AGE) continue
    marks.push({ turnId, at, attempts: typeof attempts === 'number' ? attempts : 1 })
  }
  return marks
}

// A list that has run out is not an empty list, it is no list, so nothing is read back for a conversation the
// plugin has nothing owed for.
async function put(host: PluginHostClient, key: string, marks: Mark[]): Promise<void> {
  if (!marks.length) {
    await host.storage.delete(key)
    return
  }
  await host.storage.set(key, marks.slice(-KEEP))
}

const owedKey = (conversationId: string): string => OWED + conversationId
const filedKey = (conversationId: string): string => FILED + conversationId

// Record a turn as owed, before any model call.
export async function owe(host: PluginHostClient, conversationId: string, turnId: string): Promise<void> {
  const held = await read(host, owedKey(conversationId))
  const rest = held.filter((mark) => mark.turnId !== turnId)
  await put(host, owedKey(conversationId), [...rest, { turnId, at: Date.now(), attempts: 0 }])
}

// The turns the plugin still owes a note for, across all conversations, up to a limit.
//
// A limit rather than all of them, on the turns and on the keys alike: reading a key costs a host call, and a run
// that spent the calls the host allows on reading would have none left to write notes with.
export async function owedTurns(host: PluginHostClient, limit = 4): Promise<Array<{ conversationId: string; turnId: string }>> {
  if (limit <= 0) return []
  const out: Array<{ conversationId: string; turnId: string }> = []
  // A key past this many is no key left to read this run, so what it holds is owed on the next one.
  for (const key of (await host.storage.keys(OWED)).slice(0, limit * 2)) {
    const conversationId = key.slice(OWED.length)
    if (!conversationId) continue
    const marks = await read(host, key)
    // A key whose marks have all gone out of date holds nothing a note could come of, and it still takes up one of
    // the keys a run reads before it reaches the conversations that are. So it is dropped, and the next run reads
    // past it.
    if (!marks.length) {
      await host.storage.delete(key)
      continue
    }
    for (const mark of marks) {
      out.push({ conversationId, turnId: mark.turnId })
      // One conversation holding many owed turns does not get the whole run: the rest waits for the next one.
      if (out.length >= limit) return out
    }
  }
  return out
}

// The turns this conversation has had its way with, whether a note came of them or not.
export async function filed(host: PluginHostClient, conversationId: string): Promise<string[]> {
  return (await read(host, filedKey(conversationId))).map((mark) => mark.turnId)
}

// A turn is settled: a note was written, or the model said there was nothing to write. Either way it is not owed
// another, and the conversation comes off the list.
export async function settle(host: PluginHostClient, conversationId: string, turnId: string): Promise<void> {
  const kept = (await read(host, filedKey(conversationId))).filter((mark) => mark.turnId !== turnId)
  await put(host, filedKey(conversationId), [...kept, { turnId, at: Date.now(), attempts: 1 }])
  await forget(host, conversationId, turnId)
}

// A turn is no longer owed, and nothing was recorded as filed: the model had nothing to say about it, or said it
// in a way that could not be read.
export async function forget(host: PluginHostClient, conversationId: string, turnId: string): Promise<void> {
  const kept = (await read(host, owedKey(conversationId))).filter((mark) => mark.turnId !== turnId)
  await put(host, owedKey(conversationId), kept)
}

// A try starts: count it and keep the turn owed before asking the model, so a call cut off mid-way
// (the host's call limit, a crash, a timeout) still leaves it for the retry schedule. false: tried enough.
export async function attempt(host: PluginHostClient, conversationId: string, turnId: string): Promise<boolean> {
  const held = await read(host, owedKey(conversationId))
  const tried = (held.find((mark) => mark.turnId === turnId)?.attempts ?? 0) + 1
  const rest = held.filter((mark) => mark.turnId !== turnId)
  if (tried > ATTEMPTS) {
    await put(host, owedKey(conversationId), rest)
    return false
  }
  await put(host, owedKey(conversationId), [...rest, { turnId, at: Date.now(), attempts: tried }])
  return true
}