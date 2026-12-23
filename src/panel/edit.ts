// Panel edit actions (Phase 8a + 8b): the only panel code that writes tasks, checklists,
// subtasks and comments. Every write shows at once, queues on one chain, and undoes only its own
// change when ClickUp refuses it. No write fetches the task again.
import { read, set, update } from 'orca'
import { toErrorShape } from '../shared/errors'
import { applyPeopleDelta, applyTaskPatch, onDay, parseDateInput, parseDuration, parseTaskRef } from '../shared/edit'
import { pickDoneStatus, pickOpenStatus } from '../shared/status-pick'
import type {
  Checklist,
  ChecklistAction,
  CommentInput,
  EditableField,
  Person,
  PostedComment,
  Priority,
  TaskComment,
  TaskDetail,
  TaskPatch,
  TextGuard
} from '../shared/model'
import { call, isOpen, MESSAGES, messageFor, patchRows, reloadTask } from './api'
import * as s from './state'

const NO_PERMISSION = 'No permission in ClickUp. The field is now read-only.'
// ── Task editing (Phase 8a) ───────────────────────────────────────────────

export function isLocked(taskId: string, field: EditableField): boolean {
  return (read(s.locked)[taskId] ?? []).includes(field)
}

/** 'forbidden' on a write: the field locks (controls render disabled) and a warning shows. */
function lockField(taskId: string, field: EditableField): void {
  update(s.locked, (all) => {
    const current = all[taskId] ?? []
    return current.includes(field) ? all : { ...all, [taskId]: [...current, field] }
  })
  set(s.editing, null)
  set(s.notice, { tone: 'warning', text: NO_PERMISSION })
}

/** Opens a field's editor with its current value as the draft. */
export function startEdit(field: string, draft: string, key?: string): void {
  const taskId = read(s.detail)?.task?.id ?? ''
  set(s.editing, { taskId, field, draft, error: null, ...(key !== undefined ? { key } : {}) })
}

export function patchEditingDraft(draft: string): void {
  update(s.editing, (e) => (e ? { ...e, draft, error: null } : e))
}

export function cancelEdit(): void {
  set(s.editing, null)
}

export function setDescriptionTab(tab: 'write' | 'preview'): void {
  set(s.descriptionTab, tab)
}

/** Appends a markdown snippet to the description draft (the toolbar buttons). */
export function appendDescriptionSnippet(snippet: string): void {
  update(s.editing, (e) => (e && e.field === 'description' ? { ...e, draft: `${e.draft}${snippet}` } : e))
}

export function openPicker(kind: s.PickerState['kind'], commentId?: string): void {
  const taskId = read(s.detail)?.task?.id ?? ''
  set(s.picker, { taskId, kind, query: '', ...(commentId !== undefined ? { commentId } : {}) })
  if (kind === 'assignees' || kind === 'watchers' || kind === 'mention' || kind === 'replyMention' || kind === 'commentAssignee') {
    void loadMembers(false)
  }
}

export function patchPickerQuery(query: string): void {
  update(s.picker, (p) => (p ? { ...p, query } : p))
}

export function closePicker(): void {
  set(s.picker, null)
}

/** Who can see the open task's List; the worker caches them for an hour. */
export async function loadMembers(refresh: boolean): Promise<void> {
  const task = read(s.detail)?.task
  if (!task) return
  const listId = task.list.id
  if (read(s.membersLoading) === listId || (!refresh && read(s.members)?.listId === listId)) return
  set(s.membersLoading, listId)
  set(s.pickerError, null)
  try {
    set(s.members, { listId, people: await call('tasks.members', { listId, spaceId: task.spaceId, refresh }) })
  } catch (error) {
    set(s.pickerError, messageFor(error))
  } finally {
    update(s.membersLoading, (id) => (id === listId ? null : id))
  }
}

/** The people a picker may offer for `task`, or null while they are not loaded. */
export function membersFor(task: TaskDetail): Person[] | null {
  const loaded = read(s.members)
  return loaded?.listId === task.list.id ? loaded.people : null
}

/** The open task's Space tags; the worker caches them for an hour. */
export async function loadSpaceTags(refresh: boolean): Promise<void> {
  const spaceId = read(s.detail)?.task?.spaceId
  if (!spaceId || read(s.spaceTagsLoading) === spaceId) return
  if (!refresh && read(s.spaceTags)?.spaceId === spaceId) return
  set(s.spaceTagsLoading, spaceId)
  set(s.pickerError, null)
  try {
    set(s.spaceTags, { spaceId, tags: await call('tasks.spaceTags', { spaceId, refresh }) })
  } catch (error) {
    set(s.pickerError, messageFor(error))
  } finally {
    update(s.spaceTagsLoading, (id) => (id === spaceId ? null : id))
  }
}

/** Loads the choices of a picker restored open with the panel. */
export function resumePickers(taskId: string): void {
  if (read(s.picker)?.taskId === taskId) void loadMembers(false)
  if (read(s.editing)?.taskId === taskId && read(s.editing)?.field === 'tags') void loadSpaceTags(false)
}

// One write at a time: an answer must land before the next request leaves.
let saveChain: Promise<unknown> = Promise.resolve()

function startSaving(field: EditableField): void {
  update(s.saving, (all) => [...all, field])
}

/** Ends one write of `field`; another one may still be queued. */
function endSaving(field: EditableField): void {
  update(s.saving, (all) => {
    const at = all.indexOf(field)
    return at < 0 ? all : [...all.slice(0, at), ...all.slice(at + 1)]
  })
}

function changeTask(taskId: string, change: (task: TaskDetail) => TaskDetail): void {
  update(s.detail, (d) => (d && d.taskId === taskId && d.task ? { ...d, task: change(d.task) } : d))
}

/** Whether the open editor is the one that sends `field` (its own error line shows the failure). */
function isEditorOf(editing: s.EditingState | null, field: EditableField): boolean {
  if (!editing || field === 'tags') return false
  if (field === 'checklists') return /^(checklist|item)/.test(editing.field)
  return editing.field === field || (field === 'subtasks' && editing.field === 'subtaskNew')
}

interface TaskWrite<T> {
  field: EditableField
  /** The change as it shows at once. */
  apply: (task: TaskDetail) => TaskDetail
  /** Takes back only this change. */
  undo: (task: TaskDetail) => TaskDetail
  send: () => Promise<T>
  /** The task once ClickUp accepted; default: `apply` again, in case the task reloaded meanwhile. */
  confirm?: (task: TaskDetail, answer: T) => TaskDetail
}

function writeTask<T>(w: TaskWrite<T>): void {
  const taskId = read(s.detail)?.task?.id
  if (!taskId) return
  startSaving(w.field)
  update(s.fieldErrors, ({ [w.field]: _old, ...rest }) => rest)
  update(s.editing, (e) => (e ? { ...e, error: null } : e))
  changeTask(taskId, w.apply)
  saveChain = saveChain.then(async () => {
    try {
      const answer = await w.send()
      if (!isOpen(taskId)) return
      changeTask(taskId, (task) => (w.confirm ? w.confirm(task, answer) : w.apply(task)))
      const task = read(s.detail)?.task
      if (task) patchRows(task)
      if (isEditorOf(read(s.editing), w.field)) set(s.editing, null)
    } catch (error) {
      if (!isOpen(taskId)) return
      changeTask(taskId, w.undo)
      const { code } = toErrorShape(error)
      if (code === 'forbidden') return lockField(taskId, w.field)
      if (code === 'conflict') {
        // The draft stays open; the task reloads underneath it (reloadTask clears the notice, so it goes last).
        void reloadTask()
        set(s.notice, { tone: 'warning', text: MESSAGES.conflict })
        return
      }
      if (isEditorOf(read(s.editing), w.field)) update(s.editing, (e) => (e ? { ...e, error: messageFor(error) } : e))
      else update(s.fieldErrors, (all) => ({ ...all, [w.field]: messageFor(error) }))
    } finally {
      endSaving(w.field)
    }
  })
}

/** The TaskDetail fields a patch key changes, to put them back. */
const PATCHED = {
  name: 'name', markdownDescription: 'description', status: 'status', priority: 'priority', dueDate: 'dueDate',
  startDate: 'startDate', timeEstimateMs: 'timeEstimateMs', parentId: 'parentId'
} as const

/** Sends one field's patch. `undo` is needed only where edits of a field can overlap (people). */
export function saveTask(patch: TaskPatch, field: EditableField, people: Person[] = [], undo?: TaskWrite<unknown>['undo']): void {
  const before = read(s.detail)?.task
  if (!before) return
  const statuses = read(s.detail)?.statuses ?? []
  const apply = (task: TaskDetail) => applyTaskPatch(task, patch, { statuses, people })
  const restored = Object.fromEntries(
    Object.keys(patch).flatMap((key) => (key in PATCHED ? [[PATCHED[key as keyof typeof PATCHED], before[PATCHED[key as keyof typeof PATCHED]]]] : []))
  )
  // Only the long text fields are checked against someone else's edit; the others are plain writes.
  const guard: TextGuard | null =
    patch.name === undefined && patch.markdownDescription === undefined
      ? null
      : {
          updatedAt: before.updatedAt,
          ...(patch.name === undefined ? {} : { name: before.name }),
          ...(patch.markdownDescription === undefined ? {} : { markdownDescription: before.description })
        }
  writeTask({
    field,
    apply,
    undo: undo ?? ((task) => ({ ...task, ...restored })),
    send: () => call('tasks.patch', { taskId: before.id, patch, ...(guard ? { guard } : {}) }),
    confirm: (task, saved) => ({
      ...apply(task),
      updatedAt: saved.updatedAt ?? task.updatedAt,
      ...(patch.markdownDescription !== undefined && saved.description !== null ? { description: saved.description } : {})
    })
  })
}

/** Title editing: Enter or Save sends it; the same name just closes. */
export function saveName(): void {
  const e = read(s.editing)
  const task = read(s.detail)?.task
  if (!e || e.field !== 'name' || !task) return
  const name = e.draft.trim()
  if (name === '') {
    update(s.editing, (x) => (x ? { ...x, error: 'Name is required.' } : x))
    return
  }
  if (name.length > 1024) {
    update(s.editing, (x) => (x ? { ...x, error: 'Name is longer than 1024 characters.' } : x))
    return
  }
  if (name === task.name) return cancelEdit()
  saveTask({ name }, 'name')
}

/** Description Save; the same markdown just closes. */
export function saveDescription(): void {
  const e = read(s.editing)
  const task = read(s.detail)?.task
  if (!e || e.field !== 'description' || !task) return
  if (e.draft.length > 16_000) {
    update(s.editing, (x) => (x ? { ...x, error: 'Description is longer than 16 000 characters.' } : x))
    return
  }
  if (e.draft === task.description) return cancelEdit()
  saveTask({ markdownDescription: e.draft }, 'description')
}

export function pickStatus(name: string): void {
  const task = read(s.detail)?.task
  if (!task || name === task.status.name) return
  saveTask({ status: name }, 'status')
}

export function pickPriority(value: string): void {
  const task = read(s.detail)?.task
  if (!task) return
  const priority = value === 'none' ? null : (value as Priority)
  if (priority === task.priority) return
  saveTask({ priority }, 'priority')
}

/** A date row's Save: parses the draft ('' clears) then sends the DateValue patch. */
export function saveDate(field: 'dueDate' | 'startDate'): void {
  const e = read(s.editing)
  const task = read(s.detail)?.task
  if (!e || e.field !== field || !task) return
  const value = parseDateInput(e.draft, Date.now())
  if (value === 'invalid') {
    update(s.editing, (x) => (x ? { ...x, error: 'Try 2026-08-01, today, tomorrow, +7d or +2w.' } : x))
    return
  }
  const current = field === 'dueDate' ? task.dueDate : task.startDate
  if ((value?.at ?? null) === current) return cancelEdit()
  saveTask(field === 'dueDate' ? { dueDate: value } : { startDate: value }, field)
}

/** Opens a date row's picker on the month of its date. */
export function openDate(field: 'dueDate' | 'startDate', draft: string): void {
  set(s.dateMonth, null)
  startEdit(field, draft)
}

/** Shows another month in the date picker. */
export function showMonth(year: number, month: number): void {
  const first = new Date(year, month, 1)
  set(s.dateMonth, { year: first.getFullYear(), month: first.getMonth() })
}

/** One press in the date picker: a day, a preset ('today', '+1w') or '' to clear. Closes the picker and saves. */
export function pickDate(field: 'dueDate' | 'startDate', choice: string | { year: number; month: number; day: number }): void {
  const task = read(s.detail)?.task
  if (!task) return
  const current = task[field]
  const value = typeof choice === 'string' ? parseDateInput(choice, Date.now()) : onDay(choice.year, choice.month, choice.day, current)
  if (value === 'invalid') return
  cancelEdit()
  if ((value?.at ?? null) === current) return
  saveTask(field === 'dueDate' ? { dueDate: value } : { startDate: value }, field)
}

export function saveEstimate(): void {
  const e = read(s.editing)
  const task = read(s.detail)?.task
  if (!e || e.field !== 'timeEstimate' || !task) return
  const ms = parseDuration(e.draft)
  if (ms === 'invalid') {
    update(s.editing, (x) => (x ? { ...x, error: 'Try 90m, 1h 30m or a number of minutes.' } : x))
    return
  }
  if (ms === task.timeEstimateMs) return cancelEdit()
  saveTask({ timeEstimateMs: ms }, 'timeEstimate')
}

export function saveParent(): void {
  const e = read(s.editing)
  if (!e || e.field !== 'parent') return
  const id = parseTaskRef(e.draft)
  if (!id) {
    update(s.editing, (x) => (x ? { ...x, error: 'Paste a ClickUp task id or task URL (not a Custom Task ID).' } : x))
    return
  }
  saveTask({ parentId: id }, 'parent')
}

function insertAt<T>(items: readonly T[], at: number, item: T): T[] {
  return [...items.slice(0, at), item, ...items.slice(at)]
}

/** Adds a tag by name. ClickUp creates the Space tag when it does not exist. */
export function addTag(name: string): void {
  const tag = name.trim()
  const task = read(s.detail)?.task
  if (!task || tag === '' || tag.length > 1024 || task.tags.includes(tag)) return
  update(s.editing, (e) => (e && e.field === 'tags' ? { ...e, draft: '' } : e))
  writeTask({
    field: 'tags',
    apply: (t) => (t.tags.includes(tag) ? t : { ...t, tags: [...t.tags, tag] }),
    undo: (t) => ({ ...t, tags: t.tags.filter((x) => x !== tag) }),
    send: async () => {
      await call('tasks.tag', { taskId: task.id, name: tag, action: 'add' })
      update(s.spaceTags, (st) => (st && st.spaceId === task.spaceId && !st.tags.includes(tag) ? { ...st, tags: [...st.tags, tag] } : st))
    }
  })
}

export function removeTag(name: string): void {
  const task = read(s.detail)?.task
  const at = task?.tags.indexOf(name) ?? -1
  if (!task || at < 0) return
  writeTask({
    field: 'tags',
    apply: (t) => ({ ...t, tags: t.tags.filter((x) => x !== name) }),
    undo: (t) => (t.tags.includes(name) ? t : { ...t, tags: insertAt(t.tags, at, name) }),
    send: () => call('tasks.tag', { taskId: task.id, name, action: 'remove' })
  })
}

/** The Space's tags the picker offers for `query`: not on the task yet, at most 20. */
export function tagChoices(task: TaskDetail, query: string): string[] {
  const loaded = read(s.spaceTags)
  const q = query.trim().toLowerCase()
  if (!loaded || loaded.spaceId !== task.spaceId) return []
  return loaded.tags.filter((t) => !task.tags.includes(t) && t.toLowerCase().includes(q)).slice(0, 20)
}

/** Enter in the tag search: the exact match, else the first one. Never creates a tag. */
export function addFirstTag(query: string): void {
  const task = read(s.detail)?.task
  if (!task || query.trim() === '') return
  const choices = tagChoices(task, query)
  const tag = choices.find((t) => t.toLowerCase() === query.trim().toLowerCase()) ?? choices[0]
  if (tag !== undefined) addTag(tag)
}

/** Adds the person to the assignees or watchers, or takes them off. */
export function toggleMember(kind: 'assignees' | 'watchers', person: Person): void {
  const task = read(s.detail)?.task
  if (!task) return
  const at = task[kind].findIndex((p) => p.id === person.id)
  const delta = at >= 0 ? { add: [], remove: [person.id] } : { add: [person.id], remove: [] }
  saveTask(kind === 'assignees' ? { assignees: delta } : { watchers: delta }, kind, [person], (t) => ({
    ...t,
    [kind]:
      at < 0
        ? applyPeopleDelta(t[kind], { add: [], remove: [person.id] }, [])
        : t[kind].some((p) => p.id === person.id)
          ? t[kind]
          : insertAt(t[kind], at, person)
  }))
}

// ── Checklists, subtasks, comments (Phase 8b) ──────────────────────────────

/** The optimistic TaskDetail after a checklist action; temp ids mark rows still unwritten. */
function applyChecklistAction(task: TaskDetail, action: ChecklistAction): TaskDetail {
  const lists = task.checklists.map((cl) => ({ ...cl, items: [...cl.items] }))
  const find = (id: string): Checklist | undefined => lists.find((cl) => cl.id === id)
  switch (action.kind) {
    case 'create':
      lists.push({ id: `new:${action.name}`, name: action.name, items: [] })
      break
    case 'rename': {
      const cl = find(action.checklistId)
      if (cl) cl.name = action.name
      break
    }
    case 'delete':
      return { ...task, checklists: lists.filter((cl) => cl.id !== action.checklistId) }
    case 'addItem': {
      const cl = find(action.checklistId)
      if (cl) cl.items.push({ id: `new:${action.name}`, name: action.name, resolved: false })
      break
    }
    case 'editItem': {
      const item = find(action.checklistId)?.items.find((i) => i.id === action.itemId)
      if (item) {
        if (action.name !== undefined) item.name = action.name
        if (action.resolved !== undefined) item.resolved = action.resolved
      }
      break
    }
    case 'deleteItem': {
      const cl = find(action.checklistId)
      if (cl) cl.items = cl.items.filter((i) => i.id !== action.itemId)
      break
    }
  }
  return { ...task, checklists: lists }
}

export function saveChecklist(action: ChecklistAction): void {
  const before = read(s.detail)?.task
  if (!before) return
  const optimistic = applyChecklistAction(before, action)
  set(s.confirm, null)
  writeTask({
    field: 'checklists',
    apply: (task) => ({ ...task, checklists: optimistic.checklists }),
    undo: (task) => ({ ...task, checklists: before.checklists }),
    send: () => call('tasks.checklist', { taskId: before.id, action }),
    confirm: (task, saved) => {
      if (action.kind === 'delete' || action.kind === 'deleteItem') return task
      const id = action.kind === 'create' ? `new:${action.name}` : action.checklistId
      const shown = task.checklists.find((cl) => cl.id === id)
      // Without the saved checklist its new ids are unknown: only then is the task read again.
      if (!saved || saved.items.length !== shown?.items.length) {
        void reloadTask()
        return task
      }
      return { ...task, checklists: task.checklists.map((cl) => (cl.id === id ? saved : cl)) }
    }
  })
}

/** The status a subtask checkbox flips to: done-kind → first open status, else first done/closed. */
export function subtaskToggleTarget(sub: { status: { name: string; type: string } }): string | null {
  const statuses = read(s.detail)?.statuses ?? []
  const done = sub.status.type === 'done' || sub.status.type === 'closed'
  return done ? pickOpenStatus(statuses) : pickDoneStatus(statuses)
}

/** Checkbox toggle: a plain status patch on the SUBTASK. */
export function toggleSubtask(subtaskId: string): void {
  const sub = read(s.detail)?.task?.subtasks.find((x) => x.id === subtaskId)
  if (!sub) return
  const next = subtaskToggleTarget(sub)
  if (!next) return
  const found = read(s.detail)?.statuses?.find((st) => st.name === next)
  const status: typeof sub.status = { name: next, type: found?.type ?? 'open', color: found?.color ?? null }
  const withStatus = (to: typeof sub.status) => (task: TaskDetail) => ({
    ...task,
    subtasks: task.subtasks.map((x) => (x.id === subtaskId ? { ...x, status: to } : x))
  })
  writeTask({
    field: 'subtasks',
    apply: withStatus(status),
    undo: withStatus(sub.status),
    send: () => call('tasks.patch', { taskId: subtaskId, patch: { status: next } })
  })
}

/** "Add subtask" Input: creates the subtask in the parent's List. */
export function createSubtask(name: string): void {
  const task = read(s.detail)?.task
  const trimmed = name.trim()
  if (!task || trimmed === '' || trimmed.length > 1024) return
  const temp = `new:${trimmed}`
  const status = { name: read(s.detail)?.statuses?.[0]?.name ?? 'open', type: 'open' as const }
  const without = (t: TaskDetail) => t.subtasks.filter((x) => x.id !== temp)
  writeTask({
    field: 'subtasks',
    apply: (t) => ({ ...t, subtasks: [...without(t), { id: temp, name: trimmed, status }] }),
    undo: (t) => ({ ...t, subtasks: without(t) }),
    send: () => call('tasks.createSubtask', { taskId: task.id, listId: task.list.id, name: trimmed }),
    confirm: (t, created) => ({ ...t, subtasks: [...without(t).filter((x) => x.id !== created.id), created] })
  })
}

// ── Comments ─────────────────────────────────────────────────────────────

/** Draft keys: `new:<taskId>` (composer), `reply:<id>` (inline reply); comment edits use `editing`. */
export const newCommentKey = (taskId: string): string => `new:${taskId}`
export const replyDraftKey = (commentId: string): string => `reply:${commentId}`

export function patchCommentDraft(key: string, text: string): void {
  update(s.commentDrafts, (d) => ({ ...d, [key]: text }))
}

/** A member pick in a mention picker appends `@Name ` and records the Person for the wire. */
export function applyMention(person: Person): void {
  const p = read(s.picker)
  if (!p) return
  if (p.kind === 'commentAssignee') {
    if (p.commentId) assignComment(p.commentId, person)
    return
  }
  const key = p.kind === 'mention' ? newCommentKey(p.taskId) : replyDraftKey(p.commentId ?? '')
  update(s.commentDrafts, (d) => ({ ...d, [key]: `${d[key] ?? ''}@${person.name} ` }))
  update(s.commentMentions, (m) => ({ ...m, [key]: [...(m[key] ?? []), person] }))
  set(s.picker, null)
}

/** The CommentInput a draft sends: mentions whose `@Name` is no longer in the text are dropped. */
function draftInput(key: string): CommentInput | null {
  const text = read(s.commentDrafts)[key] ?? ''
  if (text.trim() === '') return null
  const mentions = (read(s.commentMentions)[key] ?? []).filter((m) => text.includes(`@${m.name}`))
  return { text, mentions }
}

function clearDraft(key: string): void {
  update(s.commentDrafts, (d) => {
    const { [key]: _gone, ...rest } = d
    return rest
  })
  update(s.commentMentions, (m) => {
    const { [key]: _gone, ...rest } = m
    return rest
  })
}

let sent = 0
/** True for a comment shown before ClickUp has answered. */
export const isUnsent = (comment: TaskComment): boolean => comment.id.startsWith('new:')

function changeComments(change: (comments: TaskComment[]) => TaskComment[]): void {
  update(s.comments, (c) => (c ? { ...c, comments: change(c.comments) } : c))
}

function changeReplies(commentId: string, change: (items: TaskComment[]) => TaskComment[]): void {
  update(s.replies, (all) => {
    const thread = all[commentId]
    return thread ? { ...all, [commentId]: { ...thread, items: change(thread.items ?? []) } } : all
  })
}

interface CommentWrite<T> {
  /** Where a failure shows: a draft key or a comment id. */
  key: string
  apply: () => void
  undo: () => void
  send: () => Promise<T>
  confirm?: (answer: T) => void
  /** Runs on failure even when another task is open by then. */
  keep?: () => void
}

/** Comment writes show at once, queue on the same chain, and never fetch the comments again. */
function writeComment<T>(w: CommentWrite<T>): void {
  const taskId = read(s.detail)?.task?.id
  if (!taskId) return
  const field: EditableField = 'comments'
  startSaving(field)
  set(s.commentError, null)
  set(s.confirm, null)
  w.apply()
  saveChain = saveChain.then(async () => {
    try {
      const answer = await w.send()
      if (!isOpen(taskId)) return
      w.confirm?.(answer)
      if (read(s.editing)?.field === 'commentEdit') set(s.editing, null)
    } catch (error) {
      w.keep?.()
      if (!isOpen(taskId)) return
      w.undo()
      if (toErrorShape(error).code === 'forbidden') return lockField(taskId, field)
      if (read(s.editing)?.field === 'commentEdit') update(s.editing, (e) => (e ? { ...e, error: messageFor(error) } : e))
      else set(s.commentError, { key: w.key, text: messageFor(error) })
    } finally {
      endSaving(field)
    }
  })
}

/** Sends the draft under `key`; `place` changes the list the comment shows in. */
function postDraft(
  key: string,
  place: (change: (items: TaskComment[]) => TaskComment[]) => void,
  newestFirst: boolean,
  send: (input: CommentInput) => Promise<PostedComment>
): void {
  const input = draftInput(key)
  if (!input) return
  const user = read(s.auth)?.user
  const author = user ? { ...user, initials: user.name.slice(0, 2).toUpperCase() } : null
  const shown: TaskComment = {
    id: `new:${++sent}`, author, text: input.text.trimEnd(), assignee: null, resolved: false, createdAt: Date.now(), replyCount: 0
  }
  writeComment({
    key,
    apply: () => {
      clearDraft(key)
      place((items) => (newestFirst ? [shown, ...items] : [...items, shown]))
    },
    undo: () => place((items) => items.filter((c) => c.id !== shown.id)),
    keep: () => {
      // Text typed since then goes after the unsent one.
      update(s.commentDrafts, (d) => ({ ...d, [key]: d[key] ? `${input.text}\n${d[key]}` : input.text }))
      update(s.commentMentions, (m) => ({ ...m, [key]: [...input.mentions, ...(m[key] ?? [])] }))
    },
    send: () => send(input),
    confirm: (posted) =>
      place((items) =>
        items.some((c) => c.id === posted.id)
          ? items.filter((c) => c.id !== shown.id)
          : items.map((c) => (c.id === shown.id ? { ...c, id: posted.id, createdAt: posted.createdAt ?? c.createdAt } : c))
      )
  })
}

export function sendComment(taskId: string): void {
  postDraft(newCommentKey(taskId), changeComments, true, (comment) => call('comments.create', { taskId, comment }))
}

export function sendReply(commentId: string): void {
  const place = (change: (items: TaskComment[]) => TaskComment[]) => changeReplies(commentId, change)
  postDraft(replyDraftKey(commentId), place, false, (comment) => call('comments.reply', { commentId, comment }))
}

/** Changes one comment's fields at once; a failure puts the old ones back. */
function editComment(commentId: string, change: Partial<TaskComment>, send: () => Promise<unknown>): void {
  const before = read(s.comments)?.comments.find((c) => c.id === commentId)
  if (!before) return
  const swap = (to: Partial<TaskComment>) => changeComments((all) => all.map((c) => (c.id === commentId ? { ...c, ...to } : c)))
  const old = Object.fromEntries(Object.keys(change).map((key) => [key, before[key as keyof TaskComment]]))
  writeComment({ key: commentId, apply: () => swap(change), undo: () => swap(old), send })
}

/** Opens a comment's inline editor (plain text; mentions in it save as text). */
export function startEditComment(comment: TaskComment): void {
  startEdit('commentEdit', comment.text, comment.id)
}

export function saveEditedComment(commentId: string): void {
  const e = read(s.editing)
  if (!e || e.field !== 'commentEdit' || e.key !== commentId) return
  const text = e.draft
  if (text.trim() === '') {
    update(s.editing, (x) => (x ? { ...x, error: 'Comment text must not be empty.' } : x))
    return
  }
  editComment(commentId, { text }, () => call('comments.edit', { commentId, text }))
}

/** Assign from the picker; unassigning also reopens the comment (ClickUp drops resolved without an assignee). */
export function assignComment(commentId: string, person: Person | null): void {
  closePicker()
  editComment(commentId, { assignee: person, ...(person ? {} : { resolved: false }) }, () =>
    call('comments.edit', { commentId, assigneeId: person ? person.id : null, ...(person ? {} : { resolved: false }) })
  )
}

/** Resolve/Reopen: ClickUp keeps `resolved` only on assigned comments, so the assignee goes along. */
export function toggleCommentResolved(comment: TaskComment): void {
  const { assignee } = comment
  if (!assignee) return
  const resolved = !comment.resolved
  editComment(comment.id, { resolved }, () => call('comments.edit', { commentId: comment.id, resolved, assigneeId: assignee.id }))
}

/** Two-press delete: first press arms `confirm`, the second sends it. */
export function pressDeleteComment(commentId: string): void {
  const key = `comment:${commentId}`
  if (read(s.confirm) !== key) {
    set(s.confirm, key)
    return
  }
  const comments = read(s.comments)?.comments ?? []
  const at = comments.findIndex((c) => c.id === commentId)
  const gone = comments[at]
  if (!gone) return
  writeComment({
    key: commentId,
    apply: () => changeComments((all) => all.filter((c) => c.id !== commentId)),
    undo: () => changeComments((all) => insertAt(all, all.filter((c) => c.createdAt > gone.createdAt).length, gone)),
    send: () => call('comments.delete', { commentId })
  })
}
