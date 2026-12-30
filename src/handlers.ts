import { stat } from 'node:fs/promises'
import type { PluginCallFields, PluginCommandResult, PluginEventOf, PluginScheduleHandler } from '@antumi/plugin-sdk'
import { owed } from './archive.js'
import * as state from './state.js'
import { latestCompletedTurnId } from './turn.js'
import { SUBDIR, usable, vault, writable } from './vault.js'

// The three ways in, and what each is for.
//
// An event is the moment a turn ends, and the only turn worth archiving is one that ended well. A schedule is
// the turn that was owed a note and did not get one. A command is the user asking whether the folder is set up.
//
// None of them throw at the host: a plugin that fails five times in a row is paused, and a note that did not
// get written is not worth that.

const say = (line: string): void => {
  process.stderr.write(`${line}\n`)
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function events() {
  return {
    async 'turn.ended'(event: PluginEventOf<'turn.ended'>, context: PluginCallFields): Promise<void> {
      // A turn that went badly has nothing to archive yet: what the user asked for did not happen.
      if (event.data.outcome !== 'completed') return
      try {
        // A folder that is not set, or that cannot take a write, is not one to write down a turn for: the mark would
        // come to nothing, and marks that pile up cost the host calls the schedule would need to clear them.
        if (!(await usable(context.settings))) return
        // Find the turn's id, record it as owed, and return immediately. The actual archiving happens in the
        // schedule, which has a time budget and can process multiple turns without missing any.
        const turnId = await latestCompletedTurnId(context.host, event.data.conversationId)
        if (turnId) await state.owe(context.host, event.data.conversationId, turnId)
      } catch (error) {
        say(`knowledge-archive: ${message(error)}`)
      }
    }
  }
}

export const schedules: Record<string, PluginScheduleHandler> = {
  async retry(context: PluginCallFields): Promise<void> {
    try {
      const wrote = await owed(context.host, context.settings, { signal: context.signal })
      if (wrote) say(`knowledge-archive: 补记了 ${wrote} 个对话的归档`)
    } catch (error) {
      say(`knowledge-archive: ${message(error)}`)
    }
  }
}

export async function checkVault(_args: Record<string, unknown> | undefined, context: PluginCallFields): Promise<PluginCommandResult> {
  const folder = await vault(context.settings)
  if (!folder) return { notice: '还没有设置知识库文件夹：请在设置里填写知识库或笔记仓库的绝对路径。' }
  // 自动归档 子目录还没建时检查根目录；已经建了则检查真正要写入的目录。
  const archiveExists = await stat(folder.dir).then((entry) => entry.isDirectory(), () => false)
  const checked = archiveExists ? folder.dir : folder.root
  if (!(await writable(checked))) return { notice: `知识库文件夹不可写：${checked}` }
  return { notice: `知识库文件夹可用：${folder.root}（笔记会写在 ${SUBDIR} 里）` }
}

export const commands: Record<string, (args: Record<string, unknown> | undefined, context: PluginCallFields) => Promise<PluginCommandResult>> = { checkVault }