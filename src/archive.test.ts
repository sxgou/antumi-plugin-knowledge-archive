import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PluginHostError, type PluginEventData, type PluginHostResult } from '@antumi/plugin-sdk'
import { testPlugin } from '@antumi/plugin-sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import manifest from '../manifest.json' with { type: 'json' }
import { ASKED } from './shape.js'
import { SUBDIR } from './vault.js'
import { commands, events, schedules } from './handlers.js'

type Conversation = PluginHostResult<'conversations.get'>['conversation']
type Item = PluginHostResult<'conversations.items'>['items'][number]
type Plugin = ReturnType<typeof testPlugin>

const roots: string[] = []

// A folder the user has pointed the plugin at, with nothing in it yet.
async function folder(obsidian = false): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'knowledge-archive-'))
  roots.push(root)
  if (obsidian) await mkdir(path.join(root, '.obsidian'), { recursive: true })
  return root
}

// What the user's knowledge base holds for the month a turn happened in.
async function filed(root: string): Promise<string> {
  const now = new Date()
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  return readFile(path.join(root, SUBDIR, `${month}.md`), 'utf8')
}

// Whether the plugin has written anything at all, which is how a test says it wrote nothing.
async function written(root: string): Promise<boolean> {
  try {
    await stat(path.join(root, SUBDIR))
    return true
  } catch {
    return false
  }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const chat = (id: string, overrides: Partial<Conversation> = {}): Conversation => ({
  id,
  title: '修登录',
  agent: 'claude',
  profileName: null,
  projects: ['/Users/you/repo/antumi'],
  taskId: null,
  routineId: null,
  state: 'idle',
  lastTurn: 'completed',
  archived: false,
  pinned: false,
  source: null,
  createdAt: 1,
  updatedAt: 1,
  ...overrides
})

// A turn, as the chat shows it: what was asked, what the agent said, and the tool call that went wrong.
const said = '我说的 token 是 sk-abcdefghijklmnopqrstuv，帮我把它加到配置里'

const user = (text: string): Item => ({ id: 'u1', at: 1, kind: 'user', text, truncated: false, images: 0 })
const agent = (text: string, streaming = false): Item => ({ id: 'm1', at: 2, kind: 'assistant', text, truncated: false, streaming })
const tool = (name: string, summary: string, status: 'done' | 'failed' | 'denied' | 'running' | 'interrupted'): Item =>
  ({ id: 't1', at: 3, kind: 'tool', name, summary, status, excerpt: null, truncated: false })
const turn = (id: string, state: 'completed' | 'failed' | 'interrupted' = 'completed'): Item =>
  ({ id, at: 4, kind: 'turn', state, durationMs: 1, failure: null, usage: null })

// A page of history, as the host hands it back: an older turn the user has moved on from, and the one that just
// ended.
const page: Item[] = [
  user('上一条的话'),
  agent('上一条的回复'),
  turn('turn-1'),
  user(said),
  agent('好的，我来加。'),
  tool('Bash', 'pnpm test 失败', 'failed'),
  turn('turn-2')
]

const note = {
  title: '把 token 加进配置',
  scenario: '调试一个代理接口，时好时坏。',
  problems: ['响应时快时慢。'],
  solution: '把上游调用改成串行。',
  result: '稳定了。',
  evidence: ['命令行里搜 calls 的正则。']
}

type Given = {
  settings?: Record<string, string | boolean>
  // What the host has to show, per conversation. A conversation that is not here is one the host does not have.
  chats?: Record<string, { chat?: Partial<Conversation>; page?: Item[] }>
  // A conversation the host hands back a page at a time, oldest page first, and the cursor a page gives points at
  // the page before it. Only a test that wants to check where a turn's words are cut from needs it.
  pages?: Record<string, Item[][]>
  says?: unknown[]
  // Turns an earlier run of the plugin left owed, which is what the host's storage looks like to a new run.
  owed?: Record<string, string[]>
  // Whether the model can be reached, the way an outage or a rate limit looks to a plugin. A test that wants the
  // model to come back mid-test hands over a function instead.
  unavailable?: boolean | (() => boolean)
  // What a read of the conversation is answered with, the way an outage or a rate limit looks to a plugin. A test
  // that wants the host to come back mid-test hands over a function instead.
  refused?: string | (() => string | null)
}

// The plugin as Antumi runs it, with a conversation, a page of its history, and a model that says what it is told to.
function setup(given: Given = {}): Plugin {
  const { chats, says, owed: held, unavailable, pages, refused, ...rest } = given
  const shown = chats ?? { c1: { page } }
  const queue = [...(says ?? [note])]
  const down = typeof unavailable === 'function' ? unavailable : () => unavailable === true
  const no = typeof refused === 'function' ? refused : () => refused ?? null
  const plugin = testPlugin({
    ...rest,
    manifest,
    // The manifest is what the host checks the registration against, so a plugin that leaves one of its three
    // ways out unregistered is refused before it runs.
    events: events(),
    schedules,
    commands,
    answers: {
      'conversations.get': ({ id }) => {
        const code = no()
        if (code) throw new PluginHostError(code, 'the host is not answering')
        const found = shown[id]
        if (!found) throw new PluginHostError('not-found', 'no such conversation')
        return { conversation: chat(id, found.chat) }
      },
      'conversations.items': ({ id, before }) => {
        const code = no()
        if (code) throw new PluginHostError(code, 'the host is not answering')
        const walk = pages?.[id]
        if (walk) {
          const at = before === undefined ? walk.length - 1 : Number(before)
          return { items: walk[at] ?? [], before: at > 0 ? String(at - 1) : null }
        }
        return { items: shown[id]?.page ?? [], before: null }
      },
      'model.ask': () => {
        if (down()) throw new PluginHostError('failed', 'the model is not available')
        const next = queue.shift() ?? note
        return { text: typeof next === 'string' ? next : JSON.stringify(next), truncated: false, model: 'test' }
      }
    }
  })
  for (const [conversationId, turnIds] of Object.entries(held ?? {})) {
    plugin.storage.set(`pending:${conversationId}`, turnIds.map((turnId) => ({ turnId, at: Date.now(), attempts: 0 })))
  }
  return plugin
}

// What the plugin asked the model, as the host saw it.
const asked = (plugin: Plugin): string => JSON.stringify(plugin.calls.find((each) => each.method === 'model.ask')?.params ?? {})

// How many times the model was asked, however many runs the schedule made.
const asks = (plugin: Plugin): number => plugin.calls.filter((each) => each.method === 'model.ask').length

// What the plugin kept of the conversation, which is a turn's id and when it was tried, and nothing else.
const kept = (plugin: Plugin): string => JSON.stringify([...plugin.storage.entries()])

// The turns a conversation is still owed, in the order they were written down.
const owedTurnIds = (plugin: Plugin, conversationId: string): string[] => {
  const held: unknown = plugin.storage.get(`pending:${conversationId}`)
  if (!Array.isArray(held)) return []
  const turns: string[] = []
  for (const mark of held) {
    if (mark && typeof mark === 'object' && !Array.isArray(mark) && typeof mark.turnId === 'string') turns.push(mark.turnId)
  }
  return turns
}

// A turn ending, as the host reports it.
const ended = (outcome = 'completed', conversationId = 'c1'): PluginEventData<'turn.ended'> => ({
  conversationId,
  taskId: null,
  outcome,
  failure: null,
  durationMs: 1,
  usage: null
})

describe('a turn that ended well', () => {
  it('writes the turn down as owed, and asks the model nothing yet', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended())
    // The event's whole job is to write the turn down. Asking the model and writing happen on the schedule's time,
    // so a conversation that ends while another is being written up waits its turn instead of queuing up behind it.
    expect(asks(plugin)).toBe(0)
    expect(await written(root)).toBe(false)
    expect(kept(plugin)).toContain('pending:c1')
    expect(kept(plugin)).toContain('turn-2')
  })

  it('keeps nothing of the conversation but the fact a turn is owed', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended())
    expect(kept(plugin)).toContain('turn-2')
    expect(kept(plugin)).not.toContain(said)
    expect(kept(plugin)).not.toContain('上一条的话')
  })

  it('writes a note under the folder the user pointed the plugin at', async () => {
    const root = await folder(true)
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    expect((await stat(path.join(root, SUBDIR))).isDirectory()).toBe(true)
    const text = await filed(root)
    expect(text.startsWith('---\ntitle: "任务自动归档 · ')).toBe(true)
    expect(text).toContain('# 任务自动归档 · ')
    expect(text).toMatch(/## \d{4}-\d{2}-\d{2} \d{2}:\d{2} · 把 token 加进配置/)
    expect(text).toContain('- 会话：修登录')
    expect(text).toContain('- 项目：antumi')
    expect(text).toContain('- 任务场景：调试一个代理接口，时好时坏。')
    expect(text).toContain('- 遇到的问题：\n  - 响应时快时慢。')
    expect(text).toContain('- 解决过程：把上游调用改成串行。')
    expect(text).toContain('- 结果：稳定了。')
    expect(text).toContain('- 证据：\n  - 命令行里搜 calls 的正则。')
  })

  it('asks for a note, and only for a note', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    // The model is asked to write the note, and nothing else: no agent, no model provider, and no more than a note.
    expect(asked(plugin)).toContain('"maxTokens":2048')
    expect(asked(plugin)).not.toContain('"agent"')
    expect(asked(plugin)).not.toContain('"modelProvider"')
    expect(asked(plugin)).toContain('只输出 JSON')
  })

  it('asks about this turn, and not about the one before it', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    // This turn's own words are asked about, and not the turn before it. The key the user pasted into them is
    // hidden before the model sees them, so what the model is told not to write, it is not told either.
    expect(asked(plugin)).toContain('【用户】我说的 token 是 [已隐藏]，帮我把它加到配置里')
    expect(asked(plugin)).not.toContain('sk-abcdefghijklmnopqrstuv')
    expect(asked(plugin)).not.toContain('上一条的话')
    expect(asked(plugin)).toContain('【失败】Bash: pnpm test 失败')
  })

  it('asks about no message longer than a turn is', async () => {
    const root = await folder()
    const plugin = setup({
      settings: { vaultPath: root },
      chats: { c1: { page: [user('a'.repeat(ASKED.message + 500)), agent('好的，我来加。'), turn('turn-2')] } }
    })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    // The end of a message is where its point is, so what was cut is the beginning, and what is left says so.
    expect(asked(plugin)).toContain(`【用户】…${'a'.repeat(ASKED.message)}`)
    expect(asked(plugin)).not.toContain('a'.repeat(ASKED.message + 500))
  })

  it('asks about no tool call longer than a line is', async () => {
    const root = await folder()
    // The host hands back a summary of at most 500 characters, and the plugin asks about less than that.
    const plugin = setup({
      settings: { vaultPath: root },
      chats: { c1: { page: [user('修一下'), tool('Bash', 'x'.repeat(ASKED.tool + 100), 'failed'), turn('turn-2')] } }
    })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    expect(asked(plugin)).toContain(`【失败】Bash: …${'x'.repeat(ASKED.tool)}`)
    expect(asked(plugin)).not.toContain('x'.repeat(ASKED.tool + 100))
  })

  it('hides a key the model was told not to write, if it wrote one anyway', async () => {
    const root = await folder()
    const plugin = setup({
      settings: { vaultPath: root },
      says: [{ ...note, title: 'sk-abcdefghijklmnopqrstuvwxyz', result: 'sk-abcdefghijklmnopqrstuvwxyz' }]
    })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    const text = await filed(root)
    expect(text).not.toContain('sk-abcdefghijklmnopqrstuvwxyz')
    expect(text).toContain('[已隐藏]')
  })

  it('hides a key in the name of the conversation itself', async () => {
    const root = await folder()
    // A key pasted into a command line often ends up in the name the conversation was given, and the name goes into
    // the note twice over: in the heading's own words and in the line that says which conversation it was.
    const plugin = setup({
      settings: { vaultPath: root },
      chats: { c1: { chat: { title: 'sk-abcdefghijklmnopqrstuv' }, page: [user('修一下'), agent('好了。'), turn('turn-2')] } }
    })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    const text = await filed(root)
    expect(text).toContain('- 会话：[已隐藏]')
    expect(text).not.toContain('sk-abcdefghijklmnopqrstuv')
  })

  it('appends to a note that is already there, and does not change what was in it', async () => {
    const root = await folder()
    const first = setup({ settings: { vaultPath: root } })
    await first.event('turn.ended', ended())
    await first.schedule('retry')
    const before = await filed(root)
    const second = setup({
      settings: { vaultPath: root },
      chats: { c1: { page: [user('再问一句'), agent('又加了一行。'), turn('turn-2')] } },
      says: [{ ...note, title: '又加了一行' }]
    })
    await second.event('turn.ended', ended())
    await second.schedule('retry')
    const after = await filed(root)
    expect(after.startsWith(before)).toBe(true)
    expect(after.slice(before.length)).toContain('## ')
    expect(after).toContain('又加了一行')
  })
})

describe('a turn that is not worth a note', () => {
  it('leaves a turn that went badly alone', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended('failed'))
    // A turn that went badly has nothing to archive yet: what the user asked for did not happen.
    expect(kept(plugin)).not.toContain('pending:c1')
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('leaves a turn that was interrupted alone', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended('interrupted'))
    expect(kept(plugin)).not.toContain('pending:c1')
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('does not write up a conversation the user has archived', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, chats: { c1: { chat: { archived: true } } } })
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('does not write up a conversation another product holds read-only', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, chats: { c1: { chat: { readOnly: true } } } })
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('leaves a conversation the host does not have alone', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, owed: { 'c-gone': ['turn-1'] } })
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('leaves a conversation with no settled turn alone', async () => {
    const root = await folder()
    const plugin = setup({
      settings: { vaultPath: root },
      chats: { c1: { page: [user(said), agent('好的，我来加。')] } }
    })
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('does not write a turn up twice', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    const before = await filed(root)
    await plugin.schedule('retry')
    // The turn that is owed was the one that just had its way with, so nothing is asked about a second time.
    expect(asks(plugin)).toBe(1)
    expect(await filed(root)).toBe(before)
  })
})

describe('when the model cannot be reached', () => {
  it('writes nothing, and keeps only the fact that a turn is owed', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, unavailable: true })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    await expect(filed(root)).rejects.toThrow()
    expect(kept(plugin)).toContain('pending:c1')
    expect(kept(plugin)).not.toContain(said)
    expect(kept(plugin)).not.toContain('上一条的话')
  })

  it('never writes the conversation itself when the note could not be written', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, unavailable: true })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    // Nothing of the conversation is on disk, and nothing of it is in the plugin's own storage either.
    expect(kept(plugin)).not.toContain(said)
    await expect(readFile(path.join(root, SUBDIR, '2026-12.md'), 'utf8')).rejects.toThrow()
  })

  it('leaves a turn alone when what came back could not be read as a note', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, says: ['抱歉，我无法完成。'] })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(1)
    await expect(filed(root)).rejects.toThrow()
    // The model had something to say and said it in a way that could not be read, so there is no note and nothing
    // to ask about again: the turn is settled, not owed.
    expect(kept(plugin)).toContain('done:c1')
    expect(kept(plugin)).not.toContain('pending:c1')
  })

  it('does not ask about a turn the model had nothing to say about', async () => {
    const root = await folder()
    const plugin = setup({
      settings: { vaultPath: root },
      says: [JSON.stringify({ skip: true, reason: '只是打了个招呼' })]
    })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    // The model had its say and had nothing to write, so the turn is settled. Asking again on the next run would
    // only ask again, every few minutes, until the mark ran out of days.
    expect(asks(plugin)).toBe(1)
    expect(kept(plugin)).toContain('done:c1')
    expect(kept(plugin)).not.toContain('pending:c1')
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(1)
  })
})

describe('when the host will not answer', () => {
  it('keeps a turn owed when the host would not answer for it', async () => {
    const root = await folder()
    let down = true
    const plugin = setup({ settings: { vaultPath: root }, owed: { c1: ['turn-1'] }, refused: () => (down ? 'failed' : null) })
    await plugin.schedule('retry')
    // A host that will not answer says nothing about the turn itself, so the turn is not given up on: what was owed
    // stays owed, and the next run of the schedule tries again.
    expect(asks(plugin)).toBe(0)
    expect(kept(plugin)).toContain('pending:c1')
    await expect(filed(root)).rejects.toThrow()

    down = false
    await plugin.schedule('retry')
    // The turn still owed is read again, and this time a note comes of it.
    expect(asks(plugin)).toBe(1)
    expect(await filed(root)).toContain('把 token 加进配置')
    expect(kept(plugin)).toContain('done:c1')
  })

  it('gives up on a conversation the host will not show', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, owed: { 'c-gone': ['turn-1'] }, refused: () => 'not-found' })
    await plugin.schedule('retry')
    // A conversation the host will not show is not coming back, so what was owed for it is given up on rather than
    // asked about again every few minutes until the mark ran out of days.
    expect(asks(plugin)).toBe(0)
    expect(kept(plugin)).not.toContain('pending:c-gone')
    await expect(filed(root)).rejects.toThrow()
  })
})

describe('the retry', () => {
  it('writes what was owed, and says so', async () => {
    const root = await folder()
    let down = true
    const plugin = setup({ settings: { vaultPath: root }, unavailable: () => down })
    await plugin.event('turn.ended', ended())
    await plugin.schedule('retry')
    expect(kept(plugin)).toContain('pending:c1')
    expect(asks(plugin)).toBe(1)

    down = false
    await plugin.schedule('retry')
    // The turn still owed is read again, and this time a note comes of it.
    expect(asks(plugin)).toBe(2)
    expect(await filed(root)).toContain('把 token 加进配置')
    expect(kept(plugin)).toContain('done:c1')
  })

  it('asks about the turn that is owed, and not about the one that ended since', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, owed: { c1: ['turn-1'] } })
    // The user kept chatting after turn-1 was written down, so the conversation's latest turn is turn-2 now. The
    // schedule goes by the id it wrote down rather than by whichever turn is latest now, or turn-1 would never get
    // its note and would be asked about again every few minutes until the mark ran out of days.
    await plugin.schedule('retry')
    expect(asked(plugin)).toContain('上一条的话')
    expect(asked(plugin)).toContain('上一条的回复')
    expect(asked(plugin)).not.toContain(said)
    expect(await filed(root)).toContain('把 token 加进配置')
    expect(kept(plugin)).toContain('done:c1')
    expect(kept(plugin)).not.toContain('pending:c1')
  })

  it('reads a turn whose words run onto an earlier page', async () => {
    const root = await folder()
    const plugin = setup({
      settings: { vaultPath: root },
      owed: { c1: ['turn-1'] },
      // A page can end between a turn's last message and its marker, so the marker a turn is looked up by is not
      // always on the page the turn's words are on.
      pages: {
        c1: [
          [user('更早的提问'), agent('更早的回复')],
          [turn('turn-1')],
          [user('最新的问题'), agent('最新的回复'), turn('turn-2')]
        ]
      }
    })
    await plugin.schedule('retry')
    // The page the marker is on is read back for the words it holds, and the pages before it are read too rather
    // than the turn being cut where the page ends. What came after the turn is not asked about.
    expect(asked(plugin)).toContain('更早的提问')
    expect(asked(plugin)).toContain('更早的回复')
    expect(asked(plugin)).not.toContain('最新的问题')
    expect(asked(plugin)).not.toContain('最新的回复')
    expect(await filed(root)).toContain('把 token 加进配置')
    expect(kept(plugin)).toContain('done:c1')
  })

  it('leaves a turn alone once it has been tried enough', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, unavailable: () => true })
    await plugin.event('turn.ended', ended())
    for (let run = 0; run < 4; run++) await plugin.schedule('retry')
    // Three tries without a note, and the turn is left to the user rather than asked about again: however often
    // the schedule runs, no fourth ask is made.
    expect(asks(plugin)).toBe(3)
    expect(kept(plugin)).not.toContain('pending:c1')
  })

  it('works through more than one conversation that is owed in one run', async () => {
    const root = await folder()
    const plugin = setup({
      settings: { vaultPath: root },
      chats: {
        c1: { page: [user('第一条会话的话'), agent('第一条会话的回复。'), turn('turn-1')] },
        c2: { page: [user('第二条会话的话'), agent('第二条会话的回复。'), turn('turn-9')] }
      },
      says: [
        { ...note, title: '第一条会话的笔记' },
        { ...note, title: '第二条会话的笔记' }
      ]
    })
    await plugin.event('turn.ended', ended('completed', 'c1'))
    await plugin.event('turn.ended', ended('completed', 'c2'))
    // Both turns were written down before either was asked about, and one run of the schedule goes through them
    // all rather than leaving the second conversation's turn for the next few minutes.
    expect(asks(plugin)).toBe(0)
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(2)
    const text = await filed(root)
    expect(text).toContain('第一条会话的笔记')
    expect(text).toContain('第二条会话的笔记')
  })

  it('writes up a few turns at a time, and leaves the rest for the next run', async () => {
    const root = await folder()
    const plugin = setup({
      settings: { vaultPath: root },
      chats: {
        c1: { page: [user('第一句提问'), agent('第一句回复。'), turn('turn-1')] },
        c2: { page: [user('第二句提问'), agent('第二句回复。'), turn('turn-2')] },
        c3: { page: [user('第三句提问'), agent('第三句回复。'), turn('turn-3')] },
        c4: { page: [user('第四句提问'), agent('第四句回复。'), turn('turn-4')] },
        c5: { page: [user('第五句提问'), agent('第五句回复。'), turn('turn-5')] },
        c6: { page: [user('第六句提问'), agent('第六句回复。'), turn('turn-6')] }
      },
      owed: { c1: ['turn-1'], c2: ['turn-2'], c3: ['turn-3'], c4: ['turn-4'], c5: ['turn-5'], c6: ['turn-6'] },
      says: [
        { ...note, title: '第一句的笔记' },
        { ...note, title: '第二句的笔记' },
        { ...note, title: '第三句的笔记' },
        { ...note, title: '第四句的笔记' },
        { ...note, title: '第五句的笔记' },
        { ...note, title: '第六句的笔记' }
      ]
    })
    await plugin.schedule('retry')
    // One run writes up a few turns rather than all of them: a run that went on past the host's limit of calls per
    // call could run out after a note was written and before it was marked filed, and write the same turn a second
    // time on the next run. What is left is owed, and the next run picks it up.
    expect(asks(plugin)).toBe(4)
    const text = await filed(root)
    expect(text).toContain('第一句的笔记')
    expect(text).toContain('第四句的笔记')
    expect(text).not.toContain('第五句的笔记')
    expect(owedTurnIds(plugin, 'c4')).toEqual([])
    expect(owedTurnIds(plugin, 'c5')).toEqual(['turn-5'])

    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(6)
    expect(await filed(root)).toContain('第五句的笔记')
    expect(await filed(root)).toContain('第六句的笔记')
    expect(owedTurnIds(plugin, 'c5')).toEqual([])
  })

  it('writes up a few turns one conversation is owed at a time', async () => {
    const root = await folder()
    const plugin = setup({
      settings: { vaultPath: root },
      pages: {
        c1: [
          [user('第一句提问'), agent('第一句回复。'), turn('turn-1')],
          [user('第二句提问'), agent('第二句回复。'), turn('turn-2')],
          [user('第三句提问'), agent('第三句回复。'), turn('turn-3')],
          [user('第四句提问'), agent('第四句回复。'), turn('turn-4')],
          [user('第五句提问'), agent('第五句回复。'), turn('turn-5')],
          [user('第六句提问'), agent('第六句回复。'), turn('turn-6')]
        ]
      },
      owed: { c1: ['turn-1', 'turn-2', 'turn-3', 'turn-4', 'turn-5', 'turn-6'] },
      says: [
        { ...note, title: '第一句的笔记' },
        { ...note, title: '第二句的笔记' },
        { ...note, title: '第三句的笔记' },
        { ...note, title: '第四句的笔记' },
        { ...note, title: '第五句的笔记' },
        { ...note, title: '第六句的笔记' }
      ]
    })
    await plugin.schedule('retry')
    // One conversation holding many owed turns does not get the whole run: a few are written up and the rest waits
    // for the next run, rather than one conversation taking the run's whole time.
    expect(asks(plugin)).toBe(4)
    expect(owedTurnIds(plugin, 'c1')).toEqual(['turn-5', 'turn-6'])
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(6)
    expect(owedTurnIds(plugin, 'c1')).toEqual([])
  })

  it('writes up what was read when a turn runs past the pages a read walks back through', async () => {
    const root = await folder()
    // A conversation older than the pages a read will walk back through, and one whose turn markers are only on the
    // newest page: the beginning of the turn was never on a page that was read.
    const walk: Item[][] = Array.from({ length: 12 }, (_, page) => [user(`第${page}页的提问`), agent(`第${page}页的回复。`)])
    walk[11] = [user('最新页提问'), agent('最新页回复。'), turn('turn-1')]
    const plugin = setup({ settings: { vaultPath: root }, owed: { c1: ['turn-1'] }, pages: { c1: walk } })
    await plugin.schedule('retry')
    // A turn whose beginning ran past the pages a read walks back through is written up from what was read rather than
    // dropped: a note about the part of the turn that was read is worth more than no note at all, and only a turn
    // whose id was never read back is dropped.
    expect(asks(plugin)).toBe(1)
    expect(asked(plugin)).toContain('最新页回复')
    expect(asked(plugin)).toContain('第2页的回复')
    expect(asked(plugin)).not.toContain('第0页的回复')
    expect(asked(plugin)).not.toContain('第1页的回复')
    expect(await filed(root)).toContain('把 token 加进配置')
    expect(kept(plugin)).toContain('done:c1')
    expect(owedTurnIds(plugin, 'c1')).toEqual([])
  })

  it('drops the records that have gone out of date, and writes up the turn that is still owed', async () => {
    const root = await folder()
    const plugin = setup({
      settings: { vaultPath: root },
      chats: { 'z-new': { page: [user('新会话的提问'), agent('新会话的回复。'), turn('turn-1')] } }
    })
    // Eight records that have gone out of date, and one that is still owed, sorted the way the host hands keys back.
    const gone = 8 * 24 * 60 * 60 * 1000
    for (let index = 0; index < 8; index++) {
      await plugin.storage.set(`pending:old-${index}`, [{ turnId: `turn-old-${index}`, at: Date.now() - gone, attempts: 0 }])
    }
    await plugin.storage.set('pending:z-new', [{ turnId: 'turn-1', at: Date.now(), attempts: 0 }])
    await plugin.schedule('retry')
    // A record out of date holds nothing a note could come of, so it is dropped rather than read again on the next
    // run, and the keys a run reads are keys a note could come of.
    expect(asks(plugin)).toBe(0)
    expect(kept(plugin)).not.toContain('pending:old-')
    expect(kept(plugin)).toContain('pending:z-new')

    await plugin.schedule('retry')
    // The conversation that was behind the out-of-date records is owed on the run after them, rather than waiting
    // on a record that will never come right.
    expect(asks(plugin)).toBe(1)
    expect(await filed(root)).toContain('把 token 加进配置')
    expect(owedTurnIds(plugin, 'z-new')).toEqual([])
    expect(kept(plugin)).toContain('done:z-new')
  })

  it('says nothing when there is nothing owed', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(0)
    await expect(filed(root)).rejects.toThrow()
  })
})

describe('a folder that is not one to write into', () => {
  // A folder that is not set, or that cannot take a write, is not one to write a turn down for: the mark would come to
  // nothing, and marks that pile up cost the host calls the schedule would need to clear them.
  it('writes nothing down when no folder is set', async () => {
    const plugin = setup({})
    await plugin.event('turn.ended', ended())
    expect(kept(plugin)).not.toContain('pending:')
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(0)
  })

  it('writes nothing down when the folder is a file', async () => {
    const root = await folder()
    const file = path.join(root, 'not-a-folder')
    await writeFile(file, '', 'utf8')
    const plugin = setup({ settings: { vaultPath: file } })
    await plugin.event('turn.ended', ended())
    expect(kept(plugin)).not.toContain('pending:')
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(0)
  })

  it('writes nothing down when the folder is gone', async () => {
    const plugin = setup({ settings: { vaultPath: path.join(os.tmpdir(), 'knowledge-archive-nope', 'nothing') } })
    await plugin.event('turn.ended', ended())
    expect(kept(plugin)).not.toContain('pending:')
    await plugin.schedule('retry')
    expect(asks(plugin)).toBe(0)
  })

  it('writes nothing down when the folder cannot be written', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await chmod(root, 0o500)
    try {
      await plugin.event('turn.ended', ended())
      expect(kept(plugin)).not.toContain('pending:')
      await plugin.schedule('retry')
      expect(asks(plugin)).toBe(0)
    } finally {
      await chmod(root, 0o700)
    }
  })

  it('leaves what was owed alone while the folder cannot be written, and writes it once it can', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, owed: { c1: ['turn-1'] } })
    await chmod(root, 0o500)
    try {
      await plugin.schedule('retry')
      // A folder that cannot take a write is not one to spend a try on: what was owed for it stays owed rather than
      // used up on a turn that could not be written.
      expect(asks(plugin)).toBe(0)
      expect(owedTurnIds(plugin, 'c1')).toEqual(['turn-1'])
    } finally {
      await chmod(root, 0o700)
    }
    await plugin.schedule('retry')
    // The folder is back, and the turn still owed is read again, so a note comes of it.
    expect(asks(plugin)).toBe(1)
    expect(await filed(root)).toContain('把 token 加进配置')
    expect(kept(plugin)).toContain('done:c1')
    expect(owedTurnIds(plugin, 'c1')).toEqual([])
  })
})