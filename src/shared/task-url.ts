// The one parser of ClickUp task links: /t/<id>, /<team>/t/<id> and /t/<team>/<CUSTOM-ID>.
// No Orca, no Node.

/** A task named by a link. `taskId` may be a Custom Task ID (`isCustomTaskId`), unique only within a Workspace. */
export interface TaskUrlRef {
  taskId: string
  /** The Workspace (team) id in the link; null when it has none. */
  teamId: string | null
}

const TASK_URL_RE = /(?<![\w.-])(?:https:\/\/)?app\.clickup\.com\/(?:(\d+)\/)?t\/([\w-]+(?:\/[\w-]+)*)/g

/** `DEV-42`: only these have a hyphen, ClickUp's own ids are letters and digits. */
export function isCustomTaskId(id: string): boolean {
  return /^\w+(?:-\w+)+$/.test(id)
}

function refOf(team: string | undefined, path: string): TaskUrlRef | null {
  const segments = path.split('/')
  const teamFirst = segments.length > 1 && /^\d+$/.test(segments[0]!)
  const taskId = teamFirst ? segments.at(-1)! : segments[0]!
  if (!isCustomTaskId(taskId) && !/^[A-Za-z0-9]+$/.test(taskId)) return null
  return { taskId, teamId: teamFirst ? segments[0]! : team ?? null }
}

/** Every ClickUp task link in a text, in order. */
export function findTaskUrls(text: string): TaskUrlRef[] {
  return [...text.matchAll(TASK_URL_RE)].flatMap((m) => refOf(m[1], m[2]!) ?? [])
}

/** The task a whole https URL names (query and fragment ignored), or null when it is not a task link. */
export function parseTaskUrl(url: string): TaskUrlRef | null {
  const [match] = url.matchAll(TASK_URL_RE)
  if (!match || match.index !== 0 || !url.startsWith('https://')) return null
  return /^\/?(?:[?#]|$)/.test(url.slice(match[0].length)) ? refOf(match[1], match[2]!) : null
}

/** The link ClickUp opens for a task. */
export function taskUrl({ taskId, teamId }: TaskUrlRef): string {
  return `https://app.clickup.com/t/${teamId && isCustomTaskId(taskId) ? `${teamId}/` : ''}${taskId}`
}
