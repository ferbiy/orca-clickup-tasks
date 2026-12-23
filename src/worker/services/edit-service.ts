// Every panel write to a task or its comments (Phase 8a/8b). A write sends its own field and answers
// what ClickUp confirmed about it; the task is never fetched again afterwards.
import { PluginError } from '../../shared/errors'
import type {
  Checklist,
  ChecklistAction,
  CommentInput,
  Person,
  PostedComment,
  SavedTask,
  SubtaskRef,
  TaskPatch,
  TextGuard
} from '../../shared/model'
import type { Clock } from '../ports'
import type { CacheStore } from '../stores/cache-store'
import type { AuthService } from './auth-service'
import type { TaskService } from './task-service'

export interface EditServiceDeps {
  auth: AuthService
  tasks: TaskService
  cache: CacheStore
  clock: Clock
  /** Members and Space tags are re-fetched after this long. Default 1 hour. */
  pickerMaxAgeMs?: number
}

export class EditService {
  private readonly pickerMaxAgeMs: number

  constructor(private readonly deps: EditServiceDeps) {
    this.pickerMaxAgeMs = deps.pickerMaxAgeMs ?? 60 * 60_000
  }

  /**
   * Writes the patch. With `guard` the task is fetched first; when the guarded text is no longer what
   * the panel saw, someone else changed it: 'conflict' and nothing is written.
   */
  async patch(taskId: string, patch: TaskPatch, guard?: TextGuard): Promise<SavedTask> {
    const tracker = await this.deps.auth.tracker()
    if (guard) {
      const current = await this.deps.tasks.get(taskId)
      const changed =
        (guard.name !== undefined && guard.name !== current.name) ||
        (guard.markdownDescription !== undefined && guard.markdownDescription !== current.description)
      // Both: other edits also move updatedAt, and ClickUp may store markdown slightly differently.
      if (changed && current.updatedAt !== guard.updatedAt) {
        throw new PluginError('conflict', 'This task changed in ClickUp. It was reloaded; your text is kept.')
      }
    }
    const saved = await tracker.updateTask(taskId, patch)
    await this.deps.tasks.wrote(taskId, patch, patch.assignees?.add.length ? await this.deps.cache.knownPeople() : [])
    return saved
  }

  /** With `spaceId`, a tag ClickUp just created joins that Space's cached tags. */
  async tag(taskId: string, name: string, action: 'add' | 'remove', spaceId: string | null = null): Promise<{ ok: true }> {
    const tracker = await this.deps.auth.tracker()
    if (action === 'add') await tracker.addTag(taskId, name)
    else await tracker.removeTag(taskId, name)
    await this.deps.tasks.wrote(taskId, {})
    if (action === 'add' && spaceId !== null) {
      const now = this.deps.clock()
      const cached = await this.deps.cache.readSpaceTags(spaceId, now, this.pickerMaxAgeMs)
      if (cached && !cached.some((t) => t.toLowerCase() === name.toLowerCase())) {
        await this.deps.cache.writeSpaceTags(spaceId, now, [...cached, name].sort((a, b) => a.localeCompare(b)))
      }
    }
    return { ok: true as const }
  }

  async checklist(taskId: string, action: ChecklistAction): Promise<Checklist | null> {
    const tracker = await this.deps.auth.tracker()
    const saved = await tracker.checklist(taskId, action)
    await this.deps.tasks.wrote(taskId, {})
    return saved
  }

  /** Creates a subtask in `listId`, the parent's List. */
  async createSubtask(taskId: string, listId: string, name: string): Promise<SubtaskRef> {
    await this.deps.tasks.assertList(listId)
    const tracker = await this.deps.auth.tracker()
    const created = await tracker.createSubtask(listId, taskId, name)
    await this.deps.tasks.wrote(taskId, {})
    return created
  }

  /** Who can see a List, cached for the picker window: per Space, or per List in a private Space. */
  async members(at: { listId: string; spaceId: string | null }, refresh: boolean): Promise<Person[]> {
    const { tracker, teamId } = await this.deps.auth.session()
    const now = this.deps.clock()
    const listKey = `list:${at.listId}`
    const spaceKey = at.spaceId === null ? listKey : `space:${at.spaceId}`
    if (!refresh) {
      for (const key of new Set([spaceKey, listKey])) {
        const cached = await this.deps.cache.readMembers(key, now, this.pickerMaxAgeMs)
        if (cached) return cached
      }
    }
    const { people, perList } = await tracker.listMembers(teamId, at)
    await this.deps.cache.writeMembers(perList ? listKey : spaceKey, now, people)
    return people
  }

  /** Tag names of a Space, cached for the picker window. */
  async spaceTags(spaceId: string, refresh: boolean): Promise<string[]> {
    const tracker = await this.deps.auth.tracker()
    const now = this.deps.clock()
    if (!refresh) {
      const cached = await this.deps.cache.readSpaceTags(spaceId, now, this.pickerMaxAgeMs)
      if (cached) return cached
    }
    const tags = await tracker.listSpaceTags(spaceId)
    await this.deps.cache.writeSpaceTags(spaceId, now, tags)
    return tags
  }

  async addComment(taskId: string, comment: CommentInput): Promise<PostedComment> {
    return (await this.deps.auth.tracker()).addComment(taskId, comment)
  }

  async replyComment(commentId: string, comment: CommentInput): Promise<PostedComment> {
    return (await this.deps.auth.tracker()).replyComment(commentId, comment)
  }

  async editComment(
    commentId: string,
    edit: { text?: string; assigneeId?: string | null; resolved?: boolean }
  ): Promise<{ ok: true }> {
    const tracker = await this.deps.auth.tracker()
    await tracker.editComment(commentId, edit)
    return { ok: true as const }
  }

  async deleteComment(commentId: string): Promise<{ ok: true }> {
    const tracker = await this.deps.auth.tracker()
    await tracker.deleteComment(commentId)
    return { ok: true as const }
  }
}
