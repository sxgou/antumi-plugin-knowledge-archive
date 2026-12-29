import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SUBDIR, vault, type Vault } from './vault.js'
import { note, write } from './note.js'

const roots: string[] = []

// A folder the user has pointed the plugin at, with nothing in it yet.
async function folder(obsidian = false): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'knowledge-note-'))
  roots.push(root)
  if (obsidian) await mkdir(path.join(root, '.obsidian'), { recursive: true })
  return root
}

// The folder the plugin was pointed at, as the plugin sees it.
async function pointed(root: string): Promise<Vault> {
  const vaultAt = await vault({ vaultPath: root })
  if (!vaultAt) throw new Error(`the test set a folder that is not one: ${root}`)
  return vaultAt
}

async function filed(root: string, at: number): Promise<string> {
  return readFile(path.join(root, SUBDIR, `${month(at)}.md`), 'utf8')
}

function month(at: number): string {
  const date = new Date(at)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// The day a turn is written about, and the conversation it was had in.
const day = new Date(2026, 11, 29, 14, 5).getTime()

const turn = (title: string, projects: string[] = []): { title: string; projects: string[] } => ({ title, projects })

const fields = {
  title: '修登录',
  scenario: '调试一个代理接口，时好时坏。',
  problems: ['响应时快时慢。'],
  solution: '把上游调用改成串行。',
  result: '稳定了。',
  evidence: ['命令行里搜 calls 的正则。']
}

describe('a note a turn is written into', () => {
  it('is the month the turn happened in, under the folder the user set', async () => {
    const root = await folder()
    expect(note(await pointed(root), day)).toBe(path.join(root, SUBDIR, '2026-12.md'))
  })

  it('makes that folder, and opens an Obsidian vault with the frontmatter and the heading', async () => {
    const root = await folder(true)
    await write(await pointed(root), turn('修登录', ['antumi']), fields, day)
    const text = await filed(root, day)
    // An Obsidian vault's own index reads a note's frontmatter, so a note there is titled by it.
    expect(text.startsWith('---\ntitle: "任务自动归档 · 2026-12"\ntags:\n  - 任务自动归档\n---\n')).toBe(true)
    expect(text).toContain('# 任务自动归档 · 2026-12')
    expect(text).toContain('## 2026-12-29 14:05 · 修登录')
    expect(text).toContain('- 会话：修登录')
    expect(text).toContain('- 项目：antumi')
    expect(text).toContain('- 任务场景：调试一个代理接口，时好时坏。')
    expect(text).toContain('- 遇到的问题：\n  - 响应时快时慢。')
    expect(text).toContain('- 解决过程：把上游调用改成串行。')
    expect(text).toContain('- 结果：稳定了。')
    expect(text).toContain('- 证据：\n  - 命令行里搜 calls 的正则。')
  })

  it('opens a folder that is not an Obsidian vault with the heading alone', async () => {
    const root = await folder()
    await write(await pointed(root), turn('修登录', ['antumi']), fields, day)
    const text = await filed(root, day)
    // No index reads frontmatter here, so a note is titled by its heading and nothing is written that no one reads.
    expect(text.startsWith('# 任务自动归档 · 2026-12\n')).toBe(true)
    expect(text).not.toContain('title: "任务自动归档')
    expect(text).toContain('## 2026-12-29 14:05 · 修登录')
    expect(text).toContain('- 任务场景：调试一个代理接口，时好时坏。')
  })

  it('leaves out a field that said nothing', async () => {
    const root = await folder()
    await write(await pointed(root), turn('问路'), {
      title: '问路',
      scenario: '',
      problems: [],
      solution: '',
      result: '',
      evidence: []
    }, day)
    const text = await filed(root, day)
    expect(text).toContain('## 2026-12-29 14:05 · 问路')
    expect(text).toContain('- 会话：问路')
    expect(text).not.toContain('- 项目：')
    expect(text).not.toContain('- 任务场景：')
    expect(text).not.toContain('- 遇到的问题：')
    expect(text).not.toContain('- 解决过程：')
    expect(text).not.toContain('- 结果：')
    expect(text).not.toContain('- 证据：')
  })

  it('appends to a note that is already there, and does not change what was in it', async () => {
    const root = await folder()
    await write(await pointed(root), turn('修登录'), fields, day)
    const before = await filed(root, day)
    await write(await pointed(root), turn('改密码', ['plugin']), { ...fields, title: '改密码', result: '好了。' }, day + 60_000)
    const after = await filed(root, day)
    // What was there stays a note of its own, and the new turn is added under it.
    expect(after.startsWith(before)).toBe(true)
    expect(after.slice(before.length)).toContain('## 2026-12-29 14:06 · 改密码')
    expect(after).toContain('- 项目：plugin')
  })

  it('leaves a note the user wrote themselves alone', async () => {
    const root = await folder()
    await mkdir(path.join(root, SUBDIR), { recursive: true })
    await writeFile(path.join(root, SUBDIR, '2026-12.md'), '# 我自己写的\n\n一句话。\n', 'utf8')
    await write(await pointed(root), turn('修登录'), fields, day)
    const text = await filed(root, day)
    expect(text.startsWith('# 我自己写的\n\n一句话。\n')).toBe(true)
    expect(text).toContain('## 2026-12-29 14:05 · 修登录')
  })

  it('adds to a note that is there but empty, rather than opening it again', async () => {
    const root = await folder()
    await mkdir(path.join(root, SUBDIR), { recursive: true })
    await writeFile(path.join(root, SUBDIR, '2026-12.md'), '', 'utf8')
    await write(await pointed(root), turn('修登录'), fields, day)
    const text = await filed(root, day)
    // An empty note is still a note that is there, so nothing opens it a second time: the turn is added under it.
    expect(text.startsWith('## 2026-12-29 14:05 · 修登录')).toBe(true)
    expect(text).not.toContain('# 任务自动归档 · 2026-12')
  })

  it('leaves a note it cannot read alone, rather than writing over it', async () => {
    const root = await folder()
    await mkdir(path.join(root, SUBDIR), { recursive: true })
    const file = path.join(root, SUBDIR, '2026-12.md')
    await writeFile(file, '# 我自己写的\n\n一句话。\n', 'utf8')
    await chmod(file, 0o000)
    try {
      // A note the plugin cannot read is not a note it may write over: what is there stays, and the turn stays owed.
      await expect(write(await pointed(root), turn('修登录'), fields, day)).rejects.toThrow()
    } finally {
      await chmod(file, 0o600)
    }
    expect(await filed(root, day)).toBe('# 我自己写的\n\n一句话。\n')
  })
})