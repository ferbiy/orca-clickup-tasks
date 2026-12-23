// Editing on Orca's Tasks page (host feature `detail-edit`, Overhedge build): what a detail adds to be
// editable, and the operations the page sends to `taskSource.clickup.action`. The contract is Orca's
// docs/reference/plugin-authoring.md › "Editing a task". Writes go through EditService like the
// panel's: one ClickUp request each, and the task is not fetched again.
import { commentMarkdown, formatDateInput, parseDateInput } from '../../shared/edit'
import { PluginError } from '../../shared/errors'
import { priorityLabel } from '../../shared/display'
import type { CommentCursor, Person, Priority, TaskComment, TaskDetail } from '../../shared/model'
import type { AuthService } from '../services/auth-service'
import type { EditService } from '../services/edit-service'
import type { TaskService } from '../services/task-service'
import { clamp } from './items'

export const DETAIL_EDIT_FEATURE = 'detail-edit'

/** The page's own limits; an answer outside them is refused there. */
const VALUES_MAX = 100
const OPTIONS_MAX = 2000
const VALUE_MAX = 256
const COMMENT_MAX = 16_000
/** Places remembered from opened tasks. */
const PLACES_MAX = 200

/** ClickUp's own priority colours. */
const PRIORITIES: { value: Priority; color: string }[] = [
  { value: 'urgent', color: '#f50000' },
  { value: 'high', color: '#f8ae00' },
  { value: 'normal', color: '#6fddff' },
  { value: 'low', color: '#d8d8d8' }
]

export interface FieldOption {
  value: string
  label: string
  color?: string
}

export interface DueValue {
  date: string
  time?: string
}

export interface DetailEdit {
  fields: { tags: FieldOption[]; assignees: FieldOption[]; priority: FieldOption | null; due: DueValue | null }
  edit: {
    tags: { scope?: string; create: boolean }
    assignees: { scope: string }
    priority: { options: FieldOption[]; clearable: boolean }
    due: Record<string, never>
    comments: { add: boolean }
  }
}

export interface SourceComment {
  id: string
  author?: string
  bodyMarkdown: string
  createdAt?: string
  replyCount?: number
}

/** A ClickUp tag has no id: its name is both. Names the page cannot carry are left out. */
function tagOptions(names: readonly string[], max: number): FieldOption[] {
  return names.filter((n) => n !== '' && n.length <= VALUE_MAX).slice(0, max).map((n) => ({ value: n, label: n }))
}

function peopleOptions(people: readonly Person[], max: number): FieldOption[] {
  return people.slice(0, max).map((p) => ({ value: p.id, label: clamp(p.name || p.id, VALUE_MAX) }))
}

function priorityOption(value: Priority): FieldOption {
  const known = PRIORITIES.find((p) => p.value === value)
  return { value, label: priorityLabel(value) ?? value, ...(known ? { color: known.color } : {}) }
}

function dueValue(ms: number | null): DueValue | null {
  const [date, time] = formatDateInput(ms).split(' ')
  return date ? { date, ...(time ? { time } : {}) } : null
}

/** The detail's values and what may change; from the task already fetched, no request. */
export function detailEdit(task: TaskDetail): DetailEdit {
  return {
    fields: {
      tags: tagOptions(task.tags, VALUES_MAX),
      assignees: peopleOptions(task.assignees, VALUES_MAX),
      priority: task.priority ? priorityOption(task.priority) : null,
      due: dueValue(task.dueDate)
    },
    edit: {
      tags: { ...(task.spaceId ? { scope: `space:${task.spaceId}` } : {}), create: true },
      // Per List: in a private Space a List can be shared with people outside it.
      assignees: { scope: `list:${task.list.id}` },
      priority: { options: PRIORITIES.map((p) => priorityOption(p.value)), clearable: true },
      due: {},
      comments: { add: true }
    }
  }
}

export function toSourceComment(comment: TaskComment): SourceComment {
  const text = comment.text.trim() === '' ? '_No text. Open the task in ClickUp to see it._' : commentMarkdown(clamp(comment.text, COMMENT_MAX))
  return {
    id: comment.id,
    ...(comment.author?.name ? { author: clamp(comment.author.name, VALUE_MAX) } : {}),
    bodyMarkdown: text,
    ...(comment.createdAt > 0 ? { createdAt: new Date(comment.createdAt).toISOString() } : {}),
    ...(comment.replyCount > 0 ? { replyCount: comment.replyCount } : {})
  }
}

/** `<start>:<start_id>`, ClickUp's own pair. */
function parseCommentCursor(value: unknown): CommentCursor | undefined {
  if (value === undefined) return undefined
  const match = typeof value === 'string' ? /^(\d{1,16}):(\S{1,128})$/.exec(value) : null
  if (!match) throw new PluginError('invalid_input', 'Bad comment cursor; open the comments again.')
  return { start: Number(match[1]), startId: match[2]! }
}

function requireText(value: unknown, what: string, max: number): string {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '' || text.length > max) throw new PluginError('invalid_input', `${what} must have 1 to ${max} characters.`)
  return text
}

function requirePersonId(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{1,20}$/.test(value)) throw new PluginError('invalid_input', 'Not a ClickUp member.')
  return value
}

function requirePriority(value: unknown): Priority | null {
  if (value === null) return null
  const known = PRIORITIES.find((p) => p.value === value)
  if (!known) throw new PluginError('invalid_input', 'Not a ClickUp priority.')
  return known.value
}

function requireDue(value: unknown) {
  if (value === null) return null
  const v = (typeof value === 'object' ? value : {}) as { date?: unknown; time?: unknown }
  const text = v.time === undefined ? String(v.date) : `${String(v.date)} ${String(v.time)}`
  const parsed = /^\d{4}-/.test(text) ? parseDateInput(text, 0) : 'invalid'
  if (parsed === 'invalid' || parsed === null) throw new PluginError('invalid_input', 'Not a date.')
  return parsed
}

type Place = { listId: string; spaceId: string | null }

export interface DetailEditDeps {
  auth: Pick<AuthService, 'state'>
  tasks: Pick<TaskService, 'get' | 'comments' | 'assertList'>
  edit: Pick<EditService, 'patch' | 'tag' | 'members' | 'spaceTags' | 'addComment'>
}

export class DetailEditService {
  /** Where opened tasks live, so an edit checks the List without fetching the task again. */
  private readonly places = new Map<string, Place>()

  constructor(private readonly deps: DetailEditDeps) {}

  remember(task: TaskDetail): void {
    this.places.delete(task.id)
    this.places.set(task.id, { listId: task.list.id, spaceId: task.spaceId })
    const oldest = this.places.keys().next().value
    if (this.places.size > PLACES_MAX && oldest !== undefined) this.places.delete(oldest)
  }

  /** The task's List, refused when it is not (or no longer) one of the chosen ones. */
  private async place(taskId: string): Promise<Place> {
    if (!this.places.has(taskId)) this.remember(await this.deps.tasks.get(taskId, { reuse: true }))
    const place = this.places.get(taskId)
    if (!place) throw new PluginError('not_found', 'Open the task again.')
    await this.deps.tasks.assertList(place.listId)
    return place
  }

  /** Runs one operation of the page; `args` are the command's untrusted arguments. */
  async run(taskId: string, operation: string, args: Record<string, unknown>): Promise<unknown> {
    const { edit, tasks } = this.deps
    const place = await this.place(taskId)
    switch (operation) {
      case 'tags.options':
        return { options: place.spaceId ? tagOptions(await edit.spaceTags(place.spaceId, false), OPTIONS_MAX) : [] }
      case 'tags.add':
        await edit.tag(taskId, requireText(args.value, 'A tag', VALUE_MAX), 'add', place.spaceId)
        return {}
      case 'tags.remove':
        await edit.tag(taskId, requireText(args.value, 'A tag', VALUE_MAX), 'remove')
        return {}
      case 'assignees.options':
        return { options: peopleOptions(await edit.members(place, false), OPTIONS_MAX) }
      case 'assignees.add':
        await edit.patch(taskId, { assignees: { add: [requirePersonId(args.value)], remove: [] } })
        return {}
      case 'assignees.remove':
        await edit.patch(taskId, { assignees: { add: [], remove: [requirePersonId(args.value)] } })
        return {}
      case 'priority.set':
        await edit.patch(taskId, { priority: requirePriority(args.value) })
        return {}
      case 'due.set':
        await edit.patch(taskId, { dueDate: requireDue(args.due) })
        return {}
      case 'comments.list': {
        const page = await tasks.comments(taskId, parseCommentCursor(args.cursor))
        return {
          comments: page.comments.slice(0, 100).map(toSourceComment),
          ...(page.next ? { nextCursor: `${page.next.start}:${page.next.startId}` } : {})
        }
      }
      case 'comments.add': {
        const text = requireText(args.text, 'A comment', COMMENT_MAX)
        const [posted, state] = await Promise.all([edit.addComment(taskId, { text, mentions: [] }), this.deps.auth.state()])
        return {
          comment: {
            id: posted.id,
            ...(state.user?.name ? { author: clamp(state.user.name, VALUE_MAX) } : {}),
            bodyMarkdown: commentMarkdown(text),
            ...(posted.createdAt ? { createdAt: new Date(posted.createdAt).toISOString() } : {})
          }
        }
      }
      default:
        throw new PluginError('invalid_input', `Unknown action “${operation}”.`)
    }
  }
}
