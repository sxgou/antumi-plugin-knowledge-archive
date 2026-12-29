import { PluginHostError, type PluginCallFields, type PluginHostClient } from '@antumi/plugin-sdk'
import { answer } from './answer.js'
import { prompt } from './prompt.js'
import { write } from './note.js'
import { vault } from './vault.js'
import * as state from './state.js'
import { readTurn } from './turn.js'

// One turn, end to end: read what was said, ask Antumi's small-task model to make a note of it, and write it
// into the user's knowledge base. What happens when any of that fails is decided here, and never by throwing at
// the host: a plugin that fails five times in a row is paused, and the user's notes are not worth that.

const MAX_TOKENS = 2_048

// A turn the host would not show, or one that has already had its way with, is left alone.
export async function archive(host: PluginHostClient, settings: PluginCallFields['settings'], conversationId: string, turnId?: string): Promise<boolean> {
  const folder = await vault(settings)
  if (!folder) return false
  let turn
  try {
    turn = await readTurn(host, conversationId, turnId)
  } catch (error) {
    // Only a permanent reason to give up on a turn clears what was owed: a conversation the host no longer has, or
    // one it will not show. A host that is down, or rate-limited, says nothing about the turn itself, so the turn
    // stays owed and the next run of the schedule tries again.
    if (turnId && error instanceof PluginHostError && error.code === 'not-found') await state.forget(host, conversationId, turnId)
    return false
  }
  if (!turn) {
    // If a specific turn was asked for but not found, clear the pending mark.
    if (turnId) await state.forget(host, conversationId, turnId)
    return false
  }
  // A turn already had its way with is not asked about again, however it ended.
  if ((await state.filed(host, conversationId)).includes(turn.id)) {
    // Clear any pending mark for this turn.
    if (turnId) await state.forget(host, conversationId, turnId)
    return false
  }
  // Record the try before any slow host call: a call that hits the host's limit or a crash then
  // leaves a pending mark instead of losing the turn, and the retry schedule picks it up later.
  if (!(await state.attempt(host, conversationId, turn.id))) return false
  let asked
  try {
    // The model is asked to answer as data about the conversation, never as the conversation's own model:
    // what it returns is a note, or nothing.
    asked = await host.call('model.ask', { prompt: prompt(turn), maxTokens: MAX_TOKENS })
  } catch {
    // The model could not be reached, was refused, or the call was cut off. The turn stays owed.
    return false
  }
  const fields = answer(asked.text)
  if (!fields) {
    // The model had nothing to say, or said it in a way that could not be read. Either way there is no note,
    // and asking again would only ask again. Record as processed.
    await state.settle(host, conversationId, turn.id)
    return false
  }
  try {
    await write(folder, turn, fields, Date.now())
  } catch {
    // The pending mark from the attempt stays, so the retry schedule writes it later.
    return false
  }
  await state.settle(host, conversationId, turn.id)
  return true
}

// Every turn the plugin still owes a note for, one at a time, since a turn that went unfiled is a turn
// the user will look for later.
export async function owed(host: PluginHostClient, settings: PluginCallFields['settings'], options?: { signal?: AbortSignal; budgetMs?: number }): Promise<number> {
  const budgetMs = options?.budgetMs ?? 35_000
  const started = Date.now()
  let wrote = 0
  const turns = await state.owedTurns(host)
  for (const { conversationId, turnId } of turns) {
    // Check if we've run out of time or been cancelled before starting the next turn.
    if (options?.signal?.aborted || Date.now() - started >= budgetMs) break
    if (await archive(host, settings, conversationId, turnId)) wrote += 1
  }
  return wrote
}