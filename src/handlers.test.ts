import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { PluginCallFields } from '@antumi/plugin-sdk'
import { checkVault } from './handlers.js'

const context = (vaultPath: string): PluginCallFields => ({ settings: { vaultPath } }) as unknown as PluginCallFields

describe('检查知识库文件夹', () => {
  let root: string
  beforeEach(() => { root = mkdtempSync(path.join(os.tmpdir(), 'antumi-vault-check-')) })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('says a folder is ready before 自动归档 exists, and after it exists', async () => {
    const before = await checkVault(undefined, context(root))
    expect(before).toMatchObject({ notice: expect.stringContaining('知识库文件夹可用') })
    expect(before.notice).toContain(`自动归档`)
    mkdirSync(path.join(root, '自动归档'))
    const after = await checkVault(undefined, context(root))
    expect(after).toMatchObject({ notice: expect.stringContaining('知识库文件夹可用') })
  })

  it('asks for a setting when the path is empty, relative, missing or a file', async () => {
    const file = path.join(root, 'note.txt')
    writeFileSync(file, 'x')
    for (const vaultPath of ['', 'relative/path', path.join(root, 'missing'), file]) {
      expect(await checkVault(undefined, context(vaultPath))).toMatchObject({ notice: expect.stringContaining('还没有设置知识库文件夹') })
    }
  })
})
