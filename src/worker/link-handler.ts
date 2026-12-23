// ClickUp links clicked in Orca (`contributes.linkHandlers`, Overhedge build). The worker only says
// whether the link is a task, within Orca's 3 s; the panel opens it on `link.opened`.
import type { OrcaWorkerApi } from 'orca/worker'
import { parseTaskUrl } from '../shared/task-url'

export function registerLinkHandler(orca: Pick<OrcaWorkerApi, 'commands'>): void {
  orca.commands.register('linkHandler.task', (args) => {
    const url = (args as { url?: unknown } | null | undefined)?.url
    return { opened: typeof url === 'string' && parseTaskUrl(url) !== null }
  })
}
