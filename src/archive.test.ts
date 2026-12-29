import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PluginHostError, type PluginEventData, type PluginHostResult } from '@antumi/plugin-sdk'
import { testPlugin, type TestPluginOptions } from '@antumi/plugin-sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import manifest from '../manifest.json' with { type: 'json' }
import { ASKED } from './shape.js'
import { SUBDIR } from './vault.js'
import { commands, events, schedules } from './handlers.js'

type Conversation = PluginHostResult<'conversations.get'>['conversation']
type Item = PluginHostResult<'conversations.items'>['items'][number]

const roots: string[] = []

// A folder the user has pointed the plugin at, with nothing in it yet.
async function folder(obsidian = false): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'knowledge-archive-'))
  roots.push(root)
  if (obsidian) await mkdir(path.join(root, '.obsidian'), { recursive: true })
  return root
}

async function filed(root: string): Promise<string> {
  const now = new Date()
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  return readFile(path.join(root, SUBDIR, `${month}.md`), 'utf8')
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

const chat = (overrides: Partial<Conversation> = {}): Conversation => ({
  id: 'c1',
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
const turn = (state: 'completed' | 'failed' | 'interrupted', id = 'turn-1'): Item =>
  ({ id, at: 4, kind: 'turn', state, durationMs: 1, failure: null, usage: null })

const page = [user('上一条的话'), agent('上一条的回复'), turn('completed'), user(said), agent('好的，我来加。'), tool('Bash', 'pnpm test 失败', 'failed'), turn('completed')]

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
  chat?: Partial<Conversation>
  page?: Item[]
  says?: unknown[]
  // Whether the model can be reached, the way an outage or a rate limit looks to a plugin. A test that wants the
  // model to come back mid-test hands over a function instead.
  unavailable?: boolean | (() => boolean)
}

// The plugin as Antumi runs it, with a conversation, a page of its history, and a model that says what it is told to.
function setup(given: Given = {}): ReturnType<typeof testPlugin> {
  const { chat: conversation, page: history, says, unavailable, ...rest } = given
  const queue = [...(says ?? [note])]
  const down = typeof unavailable === 'function' ? unavailable : () => unavailable === true
  return testPlugin({
    ...rest,
    manifest,
    // The manifest is what the host checks the registration against, so a plugin that leaves one of its three
    // ways out unregistered is refused before it runs.
    events: events(),
    schedules,
    commands,
    answers: {
      'conversations.get': ({ id }) => {
        if (id !== 'c1') throw new PluginHostError('not-found', 'no such conversation')
        return { conversation: chat(conversation) }
      },
      'conversations.items': () => ({ items: history ?? page, before: null }),
      'model.ask': () => {
        if (down()) throw new PluginHostError('failed', 'the model is not available')
        const next = queue.shift() ?? note
        return { text: typeof next === 'string' ? next : JSON.stringify(next), truncated: false, model: 'test' }
      }
    }
  })
}

// What the plugin asked the model, as the host saw it.
const asked = (plugin: ReturnType<typeof testPlugin>): string =>
  JSON.stringify(plugin.calls.find((each) => each.method === 'model.ask')?.params ?? {})

// What the plugin kept of the conversation, which is a turn's id and when it was tried, and nothing else.
const kept = (plugin: ReturnType<typeof testPlugin>): string => JSON.stringify([...plugin.storage.entries()])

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
  it('writes a note under the folder the user pointed the plugin at', async () => {
    const root = await folder(true)
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended())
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
    expect(asked(plugin)).toContain(said)
    expect(asked(plugin)).not.toContain('上一条的话')
    expect(asked(plugin)).toContain('【失败】Bash: pnpm test 失败')
  })

  it('asks about no message longer than a turn is', async () => {
    const root = await folder()
    const plugin = setup({
      settings: { vaultPath: root },
      page: [user('a'.repeat(ASKED.message + 500)), agent('好的，我来加。'), turn('completed')]
    })
    await plugin.event('turn.ended', ended())
    // The end of a message is where its point is, so what was cut is the beginning, and what is left says so.
    expect(asked(plugin)).toContain(`【用户】…${'a'.repeat(ASKED.message)}`)
    expect(asked(plugin)).not.toContain('a'.repeat(ASKED.message + 500))
  })

  it('asks about no tool call longer than a line is', async () => {
    const root = await folder()
    // The host hands back a summary of at most 500 characters, and the plugin asks about less than that.
    const plugin = setup({
      settings: { vaultPath: root },
      page: [user('修一下'), tool('Bash', 'x'.repeat(ASKED.tool + 100), 'failed'), turn('completed')]
    })
    await plugin.event('turn.ended', ended())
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
    const text = await filed(root)
    expect(text).not.toContain('sk-abcdefghijklmnopqrstuvwxyz')
    expect(text).toContain('[已隐藏]')
  })

  it('keeps nothing of the conversation but the fact a turn is owed', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended())
    expect(kept(plugin)).toContain('turn-1')
    expect(kept(plugin)).not.toContain(said)
    expect(kept(plugin)).not.toContain('上一条的话')
  })

  it('appends to a note that is already there, and does not change what was in it', async () => {
    const root = await folder()
    const first = setup({ settings: { vaultPath: root } })
    await first.event('turn.ended', ended())
    const before = await filed(root)
    const second = setup({
      settings: { vaultPath: root },
      page: [user('再问一句'), agent('又加了一行。'), turn('completed', 'turn-2')],
      says: [{ ...note, title: '又加了一行' }]
    })
    await second.event('turn.ended', ended())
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
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('leaves a turn that was interrupted alone', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended('interrupted'))
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('does not write up a conversation the user has archived', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, chat: { archived: true } })
    await plugin.event('turn.ended', ended())
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('does not write up a conversation another product holds read-only', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, chat: { readOnly: true } })
    await plugin.event('turn.ended', ended())
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('leaves a conversation the host does not have alone', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended('completed', 'c-nope'))
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('leaves a conversation with no settled turn alone', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, page: [user(said), agent('好的，我来加。')] })
    await plugin.event('turn.ended', ended())
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(0)
    await expect(filed(root)).rejects.toThrow()
  })

  it('does not write a turn up twice', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.event('turn.ended', ended())
    const before = await filed(root)
    await plugin.event('turn.ended', ended())
    // The turn that just ended again is the one already had its way with, so nothing is asked about a second time.
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(1)
    expect(await filed(root)).toBe(before)
  })
})

describe('when the model cannot be reached', () => {
  it('writes nothing, and keeps only the fact that a turn is owed', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, unavailable: true })
    await plugin.event('turn.ended', ended())
    await expect(filed(root)).rejects.toThrow()
    expect(kept(plugin)).toContain('pending:c1')
    expect(kept(plugin)).not.toContain(said)
    expect(kept(plugin)).not.toContain('上一条的话')
  })

  it('writes nothing when what came back is not a note', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, says: ['抱歉，我无法完成。'] })
    await plugin.event('turn.ended', ended())
    await expect(filed(root)).rejects.toThrow()
    // The model had something to say and said it in a way that could not be read, so the turn is not owed again.
    expect(kept(plugin)).not.toContain('pending:c1')
  })

  it('writes nothing when the model had nothing to say', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, says: [JSON.stringify({ skip: true, reason: '只是打了个招呼' })] })
    await plugin.event('turn.ended', ended())
    await expect(filed(root)).rejects.toThrow()
    expect(kept(plugin)).not.toContain('pending:c1')
  })

  it('never writes the conversation itself when the note could not be written', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, unavailable: true })
    await plugin.event('turn.ended', ended())
    // Nothing of the conversation is on disk, and nothing of it is in the plugin's own storage either.
    expect(kept(plugin)).not.toContain(said)
    const dir = path.join(root, SUBDIR)
    await expect(readFile(path.join(dir, '2026-12.md'), 'utf8')).rejects.toThrow()
  })
})

describe('the retry', () => {
  it('writes what was owed, and says so', async () => {
    const root = await folder()
    let down = true
    const plugin = setup({ settings: { vaultPath: root }, unavailable: () => down })
    await plugin.event('turn.ended', ended())
    expect(kept(plugin)).toContain('pending:c1')
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(1)

    down = false
    await plugin.schedule('retry')
    // The turn still owed is read again, and this time a note comes of it.
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(2)
    expect(await filed(root)).toContain('把 token 加进配置')
    expect(kept(plugin)).toContain('done:c1')
  })

  it('leaves a turn alone once it has been tried enough', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root }, unavailable: () => true })
    await plugin.event('turn.ended', ended())
    for (let tryAt = 0; tryAt < 4; tryAt++) await plugin.schedule('retry')
    // Three tries without a note, and the turn is left to the user rather than asked about again: however often
    // the schedule runs, no fourth ask is made.
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(3)
    expect(kept(plugin)).not.toContain('pending:c1')
  })

  it('says nothing when there is nothing owed', async () => {
    const root = await folder()
    const plugin = setup({ settings: { vaultPath: root } })
    await plugin.schedule('retry')
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(0)
    await expect(filed(root)).rejects.toThrow()
  })
})

describe('a folder that is not one to write into', () => {
  it('leaves the turn alone when no folder is set', async () => {
    const plugin = setup({})
    await plugin.event('turn.ended', ended())
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(0)
  })

  it('leaves the turn alone when the folder is a file', async () => {
    const root = await folder()
    const file = path.join(root, 'not-a-folder')
    await writeFile(file, '', 'utf8')
    const plugin = setup({ settings: { vaultPath: file } })
    await plugin.event('turn.ended', ended())
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(0)
  })

  it('leaves the turn alone when the folder is gone', async () => {
    const plugin = setup({ settings: { vaultPath: path.join(os.tmpdir(), 'knowledge-archive-nope', 'nothing') } })
    await plugin.event('turn.ended', ended())
    expect(plugin.calls.filter((each) => each.method === 'model.ask')).toHaveLength(0)
  })
})