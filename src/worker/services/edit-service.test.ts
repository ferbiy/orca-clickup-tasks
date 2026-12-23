import { assert, describe, test } from 'orca/testing'
import { PluginError } from '../../shared/errors'
import { parseChecklistAction, parseCommentInput, parseTaskPatch } from '../handlers'
import { CacheStore } from '../stores/cache-store'
import { FakeTracker, manualClock, MemorySecrets, recordingPoster } from '../testing/fakes'
import { MemoryKeyValueStore } from '../testing/memory-kv'
import { PrefsStore } from '../stores/prefs-store'
import { AuthService } from './auth-service'
import { EditService } from './edit-service'
import { TaskService } from './task-service'

function world() {
  const kv = new MemoryKeyValueStore()
  const secrets = new MemorySecrets()
  const prefs = new PrefsStore(kv)
  const cache = new CacheStore(kv)
  const tracker = new FakeTracker()
  const { post, posts } = recordingPoster()
  const clock = manualClock()
  const auth = new AuthService({ secrets, kv, prefs, cache, post, trackerFor: () => tracker })
  const tasks = new TaskService({ auth, cache, post, clock: clock.now })
  // Every List is in scope here: scope rules are tested in services.test.ts.
  tasks.setScope({ get: async () => ({ spaces: [], folders: [], lists: [] }), isEmpty: () => false, listIds: async () => new Set<string>(), assertList: async () => {} })
  const edit = new EditService({ auth, tasks, cache, clock: clock.now })
  return { kv, secrets, tracker, posts, clock, auth, tasks, edit, cache }
}

async function rejects(work: Promise<unknown>, code: string) {
  await assert.rejects(work, (e: unknown) => e instanceof PluginError && e.code === code)
}

describe('EditService.patch', () => {
  test('writes the patch, updates the cached row and never reads the task', async () => {
    const w = world()
    await w.auth.connect('pk')
    await w.cache.writeTasks('t1', 1, w.tracker.tasks)
    await w.edit.members({ listId: 'L1', spaceId: 's1' }, false)
    const id = '86c1x2a'
    const saved = await w.edit.patch(id, { name: 'renamed', priority: 'low' })
    await w.edit.patch(id, { assignees: { add: ['u1'], remove: [] } })
    await w.edit.tag(id, 'old', 'remove')
    assert.deepEqual(w.tracker.calls.find((c) => c.method === 'updateTask')!.args, [id, { name: 'renamed', priority: 'low' }])
    assert.deepEqual(saved, { updatedAt: 2, description: null })
    const row = (await w.tasks.list(false)).tasks[0]!
    assert.deepEqual([row.name, row.priority, row.assignees?.map((p) => p.name)], ['renamed', 'low', ['Linh N.']])
    assert.equal(w.posts.at(-1)?.event, 'tasks.changed')
    assert.equal(w.tracker.count('getTask'), 0)
  })

  test("the guard refuses only when someone else changed that text", async () => {
    const w = world()
    await w.auth.connect('pk')
    w.tracker.detail = { ...w.tracker.detail, name: 'theirs', updatedAt: 42 }
    await rejects(w.edit.patch('t1', { name: 'x' }, { updatedAt: 41, name: 'mine' }), 'conflict')
    assert.equal(w.tracker.count('updateTask'), 0)
    // The task moved on (a tag, a comment) but its name did not.
    await w.edit.patch('t1', { name: 'x' }, { updatedAt: 41, name: 'theirs' })
    assert.equal(w.tracker.count('updateTask'), 1)
  })

  test('forbidden from the tracker reaches the caller', async () => {
    const w = world()
    await w.auth.connect('pk')
    w.tracker.fail.updateTask = new PluginError('forbidden', 'plan')
    await rejects(w.edit.patch('t1', { name: 'x' }), 'forbidden')
  })
})

describe('EditService tags, checklist and subtasks', () => {
  test('tag add/remove reach the tracker', async () => {
    const w = world()
    await w.auth.connect('pk')
    await w.edit.tag('t1', 'new tag', 'add')
    await w.edit.tag('t1', 'old', 'remove')
    assert.deepEqual(w.tracker.calls.filter((c) => c.method === 'addTag')[0]!.args, ['t1', 'new tag'])
    assert.deepEqual(w.tracker.calls.filter((c) => c.method === 'removeTag')[0]!.args, ['t1', 'old'])
  })

  test('checklist actions pass through', async () => {
    const w = world()
    await w.auth.connect('pk')
    await w.edit.checklist('t1', { kind: 'editItem', checklistId: 'cl1', itemId: 'i1', resolved: true })
    assert.deepEqual(w.tracker.calls.find((c) => c.method === 'checklist')!.args, [
      't1',
      { kind: 'editItem', checklistId: 'cl1', itemId: 'i1', resolved: true }
    ])
  })

  test('createSubtask goes to the given List without reading the parent', async () => {
    const w = world()
    await w.auth.connect('pk')
    assert.equal((await w.edit.createSubtask('t1', 'L9', 'a child')).id, 'sub1')
    assert.deepEqual(w.tracker.calls.find((c) => c.method === 'createSubtask')!.args, ['L9', 't1', 'a child'])
    assert.equal(w.tracker.count('getTask'), 0)
  })
})

describe('EditService members and space tags', () => {
  test("members are cached per Space, and per List when the Space is private", async () => {
    const w = world()
    await w.auth.connect('pk')
    await w.edit.members({ listId: 'L1', spaceId: 's1' }, false)
    await w.edit.members({ listId: 'L2', spaceId: 's1' }, false)
    assert.equal(w.tracker.count('listMembers'), 1)
    w.tracker.membersPerList = true
    await w.edit.members({ listId: 'L3', spaceId: 's2' }, false)
    await w.edit.members({ listId: 'L3', spaceId: 's2' }, false)
    assert.equal(w.tracker.count('listMembers'), 2)
    await w.edit.members({ listId: 'L4', spaceId: 's2' }, false)
    assert.equal(w.tracker.count('listMembers'), 3)
  })

  test('members are cached for the window and refresh:true re-reads', async () => {
    const at = { listId: 'L1', spaceId: 's1' }
    const w = world()
    await w.auth.connect('pk')
    const first = await w.edit.members(at, false)
    assert.equal(first[0]!.name, 'Linh N.')
    assert.equal(w.tracker.count('listMembers'), 1)
    await w.edit.members(at, false)
    assert.equal(w.tracker.count('listMembers'), 1)
    await w.edit.members(at, true)
    assert.equal(w.tracker.count('listMembers'), 2)
    w.clock.advance(61 * 60_000)
    await w.edit.members(at, false)
    assert.equal(w.tracker.count('listMembers'), 3)
  })

  test('space tags cache per space and disconnect clears them', async () => {
    const w = world()
    await w.auth.connect('pk')
    assert.deepEqual(await w.edit.spaceTags('s1', false), ['backend', 'billing'])
    await w.edit.spaceTags('s1', false)
    await w.edit.spaceTags('s2', false)
    assert.equal(w.tracker.count('listSpaceTags'), 2)
    await w.auth.disconnect()
    const w2 = world()
    await w2.auth.connect('pk')
    await w2.edit.spaceTags('s1', false)
    assert.equal(w2.tracker.count('listSpaceTags'), 1)
  })
})

describe('EditService comments', () => {
  test('create, reply, edit and delete reach the tracker', async () => {
    const w = world()
    await w.auth.connect('pk')
    const input = { text: 'hello @Linh', mentions: [{ id: '11', name: 'Linh', initials: 'L' }] }
    assert.deepEqual(await w.edit.addComment('t1', input), { id: 'posted', createdAt: 5 })
    assert.deepEqual(await w.edit.replyComment('c1', { text: 're', mentions: [] }), { id: 'posted', createdAt: 5 })
    assert.deepEqual(await w.edit.editComment('c1', { resolved: true }), { ok: true })
    assert.deepEqual(await w.edit.deleteComment('c1'), { ok: true })
    assert.deepEqual(w.tracker.calls.find((c) => c.method === 'addComment')!.args, ['t1', input])
    assert.deepEqual(w.tracker.calls.find((c) => c.method === 'editComment')!.args, ['c1', { resolved: true }])
  })
})

describe('parseTaskPatch', () => {
  test('accepts every documented key and passes values through', () => {
    const patch = parseTaskPatch({
      name: 'x',
      markdownDescription: 'md',
      status: 'done',
      priority: 'low',
      dueDate: { at: 1, hasTime: true },
      startDate: null,
      timeEstimateMs: 60_000,
      assignees: { add: ['1'], remove: [] },
      watchers: { add: [], remove: ['2'] },
      parentId: 'par'
    })
    assert.deepEqual(patch.assignees, { add: ['1'], remove: [] })
    assert.equal(patch.dueDate?.hasTime, true)
    assert.equal(patch.startDate, null)
  })

  test('unknown keys, bad types, empty names and negative estimates are refused', () => {
    for (const bad of [
      { bogus: 1 },
      { name: '   ' },
      { name: 'x'.repeat(1025) },
      { priority: 'urgent-ish' },
      { dueDate: { at: 'soon', hasTime: true } },
      { dueDate: { at: 1 } },
      { timeEstimateMs: -1 },
      { timeEstimateMs: 1.5 },
      { assignees: { add: [5] } },
      { assignees: [1, 2] },
      { markdownDescription: 7 },
      'not an object'
    ]) {
      assert.throws(() => parseTaskPatch(bad), (e: unknown) => e instanceof PluginError && e.code === 'invalid_input')
    }
  })
})

describe('parseCommentInput', () => {
  test('needs a non-empty text and at most 20 well-formed mentions', () => {
    assert.deepEqual(parseCommentInput({ text: 'hi', mentions: [] }), { text: 'hi', mentions: [] })
    for (const bad of [
      { mentions: [] },
      { text: '  ', mentions: [] },
      { text: 'x', mentions: 'nobody' },
      { text: 'x', mentions: [{ id: '', name: 'n' }] },
      { text: 'x', mentions: Array.from({ length: 21 }, (_, i) => ({ id: String(i), name: 'n' })) }
    ]) {
      assert.throws(() => parseCommentInput(bad), (e: unknown) => e instanceof PluginError && e.code === 'invalid_input')
    }
  })
})

describe('parseChecklistAction', () => {
  test('every kind validates its own fields', () => {
    assert.deepEqual(parseChecklistAction({ kind: 'create', name: 'QA' }), { kind: 'create', name: 'QA' })
    assert.deepEqual(parseChecklistAction({ kind: 'editItem', checklistId: 'c', itemId: 'i', resolved: true }), {
      kind: 'editItem',
      checklistId: 'c',
      itemId: 'i',
      resolved: true
    })
    for (const bad of [
      {},
      { kind: 'nope' },
      { kind: 'create' },
      { kind: 'rename', checklistId: 'c' },
      { kind: 'editItem', checklistId: 'c', itemId: 'i' },
      { kind: 'editItem', checklistId: 'c', itemId: 'i', resolved: 'yes' },
      { kind: 'deleteItem', checklistId: 'c' }
    ]) {
      assert.throws(() => parseChecklistAction(bad), (e: unknown) => e instanceof PluginError && e.code === 'invalid_input')
    }
  })
})
