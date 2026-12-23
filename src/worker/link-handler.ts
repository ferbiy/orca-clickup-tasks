// ClickUp links clicked in Orca (`contributes.linkHandlers`, Overhedge build). Orca waits 3 s for the
// answer, so nothing here asks ClickUp: the panel loads the task.
import type { OrcaWorkerApi } from 'orca/worker'
import { parseTaskUrl } from '../shared/task-url'
import { respond } from './handlers'
import type { PanelPoster } from './ports'
import type { PendingTaskStore } from './stores/pending-task-store'

export function registerLinkHandler(
  orca: Pick<OrcaWorkerApi, 'commands' | 'panels'>,
  deps: { pending: PendingTaskStore; post: PanelPoster; log: (message: string) => void }
): void {
  orca.commands.register('linkHandler.task', async (args, { signal }) => {
    const url = (args as { url?: unknown } | null | undefined)?.url
    const ref = typeof url === 'string' ? parseTaskUrl(url) : null
    if (!ref) return { opened: false }
    // For a panel Orca mounts only after this answer; an open one hears the post.
    await deps.pending.put(ref)
    if (signal.aborted) return { opened: false }
    deps.post('task.open', ref)
    return { opened: true }
  })
  orca.panels.handle('task.takePending', () => respond(deps.log, 'task.takePending', () => deps.pending.take()))
}
