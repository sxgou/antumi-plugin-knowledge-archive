import { access, constants, stat } from 'node:fs/promises'
import path from 'node:path'
import type { PluginCallFields } from '@antumi/plugin-sdk'

// Where a note goes, what kind of folder it is, and whether a note may be written there at all. The folder is the
// one the user set, and nothing outside it is touched: a setting that is missing, relative, or not a folder is not
// one to write into.

export const SUBDIR = '自动归档'

// The folder Obsidian keeps its own settings in, and so tells a vault apart from a folder of plain Markdown.
const OBSIDIAN = '.obsidian'

export type Vault = {
  // The folder the user set, absolute.
  root: string
  // The folder notes are filed under, inside it.
  dir: string
  // Whether the folder is an Obsidian vault, whose own index reads a note's frontmatter.
  obsidian: boolean
}

const absolute = (value: unknown): string | null => {
  if (typeof value !== 'string') return null
  const root = value.trim()
  if (!root) return null
  return path.isAbsolute(root) ? path.normalize(root) : null
}

// An Obsidian vault is a folder with its own settings in it, which is what tells it apart from a folder of plain
// Markdown notes: only the former has an index reading a note's frontmatter.
async function hasObsidian(root: string): Promise<boolean> {
  try {
    const entry = await stat(path.join(root, OBSIDIAN))
    return entry.isDirectory()
  } catch {
    return false
  }
}

// What the user set has to be a folder that exists, and one this plugin may write in. Anything else means the
// turn is left alone rather than written somewhere the user did not ask for.
export async function vault(settings: PluginCallFields['settings']): Promise<Vault | null> {
  const root = absolute(settings.vaultPath)
  if (!root) return null
  try {
    const entry = await stat(root)
    if (!entry.isDirectory()) return null
  } catch {
    return null
  }
  return { root, dir: path.join(root, SUBDIR), obsidian: await hasObsidian(root) }
}

// Whether a note may be written there now: the folder has to exist and take a write.
export async function writable(root: string): Promise<boolean> {
  try {
    await access(root, constants.W_OK)
    return true
  } catch {
    return false
  }
}

// The folder the user set, and one that may take a write right now. A folder that is not set, or that cannot take a
// write, is not one to wait on, so nothing is written down as owed for it.
export async function usable(settings: PluginCallFields['settings']): Promise<Vault | null> {
  const folder = await vault(settings)
  if (!folder) return null
  // 自动归档 子目录还没建时它自己说不了可不可写，这时看根目录；已经建了则看真正要写入的目录。
  const archiveExists = await stat(folder.dir).then((entry) => entry.isDirectory(), () => false)
  return (await writable(archiveExists ? folder.dir : folder.root)) ? folder : null
}