import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { month, stamp, type Fields } from './shape.js'
import type { Vault } from './vault.js'

// What a note says, and how it gets there. A note is the user's, in the user's folder, so what is written here
// only ever adds: a note that exists is appended to, and nothing already in it is changed, moved or removed.

const TITLE = '任务自动归档'

type Turn = { title: string; projects: string[] }

// One turn, one block: what was done, what got in the way, how it ended, and where the evidence is. An empty
// field is left out rather than written as a line that says nothing.
function paragraph(turn: Turn, fields: Fields, at: number): string {
  const lines = [`## ${stamp(at)} · ${fields.title}`]
  lines.push(`- 会话：${turn.title}`)
  if (turn.projects.length) lines.push(`- 项目：${turn.projects.join('、')}`)
  if (fields.scenario) lines.push(`- 任务场景：${fields.scenario}`)
  if (fields.problems.length) {
    lines.push('- 遇到的问题：')
    for (const problem of fields.problems) lines.push(`  - ${problem}`)
  }
  if (fields.solution) lines.push(`- 解决过程：${fields.solution}`)
  if (fields.result) lines.push(`- 结果：${fields.result}`)
  if (fields.evidence.length) {
    lines.push('- 证据：')
    for (const evidence of fields.evidence) lines.push(`  - ${evidence}`)
  }
  return lines.join('\n')
}

// What a note opens with, and only when it is first written. An Obsidian vault's own index reads a note's frontmatter,
// so an Obsidian vault is opened with one; a folder of plain Markdown is opened with the heading alone.
function opening(vault: Vault, name: string): string {
  return `${vault.obsidian ? `---\ntitle: "${name}"\ntags:\n  - ${TITLE}\n---\n\n` : ''}# ${name}\n`
}

// The note a turn's words are filed under, by the month they were said.
export function note(vault: Vault, at: number): string {
  return path.join(vault.dir, `${month(at)}.md`)
}

// What a note holds now, or nothing when it is not there yet. A note that is there but cannot be read is not
// nothing: the error is passed on, so the turn stays owed rather than its note being written over.
async function read(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

// A turn is written into the note for the month it happened in. The folder is made if the user has not made it
// yet, and a note that is already there — one the user wrote in themselves, or one this plugin wrote last month —
// is added to rather than rewritten.
export async function write(vault: Vault, turn: Turn, fields: Fields, at: number): Promise<string> {
  await mkdir(vault.dir, { recursive: true })
  const file = note(vault, at)
  const block = paragraph(turn, fields, at)
  const before = await read(file)
  if (before === null) {
    // 'wx' rather than a plain write, so a note that appears between reading and writing is not written over.
    await writeFile(file, `${opening(vault, `${TITLE} · ${month(at)}`)}\n${block}\n`, { flag: 'wx' })
    return file
  }
  // A blank line keeps this turn off whatever was there before. A note with nothing in it needs no such line.
  const gap = before.length ? `${before.endsWith('\n') ? '' : '\n'}\n` : ''
  await appendFile(file, `${gap}${block}\n`)
  return file
}