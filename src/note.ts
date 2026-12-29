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

// A turn is written into the note for the month it happened in. The folder is made if the user has not made it
// yet, and a note that already exists is appended to rather than rewritten.
export async function write(vault: Vault, turn: Turn, fields: Fields, at: number): Promise<string> {
  await mkdir(vault.dir, { recursive: true })
  const file = note(vault, at)
  const block = paragraph(turn, fields, at)
  let before = ''
  try {
    before = await readFile(file, 'utf8')
  } catch {
    // A note that does not exist yet is one this plugin is the first to write.
  }
  if (!before) {
    await writeFile(file, `${opening(vault, `${TITLE} · ${month(at)}`)}\n${block}\n`)
    return file
  }
  await appendFile(file, `${before.endsWith('\n') ? '' : '\n'}\n${block}\n`)
  return file
}