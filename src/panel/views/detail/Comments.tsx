// Comments (8b): newest last, loaded when the section opens; composer with a mention picker, per-comment reply/edit/delete/assign/resolve.
// A comment's author id equal to the ClickUp user's id gets Edit and Delete; resolve needs an
// assignee because ClickUp drops `resolved` on unassigned comments.
import {
  Badge, Box, Button, Callout, Collapsible, Markdown, RelativeTime, Row, Skeleton, Stack, Text, Textarea, read
} from 'orca'
import * as api from '../../api'
import * as edit from '../../edit'
import * as s from '../../state'
import { commentMarkdown } from '../../../shared/edit'
import type { TaskComment, TaskDetail } from '../../../shared/model'
import { PeoplePicker } from './shared'

const COMMENT_MAX = 4_000

function clip(text: string): string {
  return text.length > COMMENT_MAX ? `${text.slice(0, COMMENT_MAX)}…` : text
}

/** Markdown, mentions as plain @Name; never HTML. */
function CommentText({ text }: { text: string }) {
  return text.trim() === '' ? (
    <Text size="sm" muted>
      No text. Open the task in ClickUp to see it.
    </Text>
  ) : (
    <Markdown content={commentMarkdown(clip(text))} />
  )
}

function SendError({ of }: { of: string }) {
  const error = read(s.commentError)
  return error?.key === of ? (
    <Text size="xs" tone="danger">
      {`Not saved. ${error.text}`}
    </Text>
  ) : null
}

/** The member picker shared by mention insert and comment assign. */
function MemberPicker({ task, kind, commentId }: { task: TaskDetail; kind: s.PickerState['kind']; commentId?: string }) {
  const assigning = kind === 'commentAssignee' && commentId !== undefined
  return (
    <Box padding="sm" radius="md" background="muted">
      <Stack gap="sm">
        <PeoplePicker task={task} current={[]} onPick={(m) => (assigning ? edit.assignComment(commentId, m) : edit.applyMention(m))} />
        {assigning ? (
          <Button size="sm" variant="ghost" disabled={edit.isLocked(task.id, 'comments')} onPress={() => edit.assignComment(commentId, null)}>
            Unassign
          </Button>
        ) : null}
      </Stack>
    </Box>
  )
}

/** A composer box: Textarea + Mention picker + Send; used for new comments and replies. */
function Composer({ task, draftKey, mentionKind, commentId, placeholder, sendLabel, onSend }: {
  task: TaskDetail
  draftKey: string
  mentionKind: 'mention' | 'replyMention'
  commentId?: string
  placeholder: string
  sendLabel: string
  onSend: () => void
}) {
  const locked = edit.isLocked(task.id, 'comments')
  const draft = read(s.commentDrafts)[draftKey] ?? ''
  const pick = read(s.picker)
  const pickerOpen = pick?.kind === mentionKind && pick.commentId === commentId
  return (
    <Stack gap="xs">
      <Textarea
        label={placeholder}
        labelHidden
        placeholder={placeholder}
        rows={3}
        maxLength={16_000}
        value={draft}
        disabled={locked}
        onChange={(v) => edit.patchCommentDraft(draftKey, v)}
      />
      <Row gap="xs" align="center">
        <Button
          size="sm"
          variant="ghost"
          icon={pickerOpen ? 'close' : 'add'}
          disabled={locked}
          onPress={() => (pickerOpen ? edit.closePicker() : edit.openPicker(mentionKind, commentId))}
        >
          Mention
        </Button>
        <Button size="sm" icon="check" disabled={locked || draft.trim() === ''} onPress={onSend}>
          {sendLabel}
        </Button>
      </Row>
      <SendError of={draftKey} />
      {pickerOpen ? <MemberPicker task={task} kind={mentionKind} commentId={commentId} /> : null}
    </Stack>
  )
}

/** One comment's header row: author, time, assignee badge, resolved state. */
function CommentMeta({ comment }: { comment: TaskComment }) {
  return (
    <Row gap="sm" align="center" wrap>
      <Text weight="semibold">{comment.author?.name ?? 'Unknown'}</Text>
      <Text size="xs" muted>
        {edit.isUnsent(comment) ? 'Sending…' : <RelativeTime at={comment.createdAt} />}
      </Text>
      {comment.assignee ? <Badge>{`→ ${comment.assignee.name}`}</Badge> : null}
      {comment.resolved ? <Badge tone="success">resolved</Badge> : null}
    </Row>
  )
}

/** The action row under a comment: Reply always; Edit/Delete own; Assign + Resolve when allowed. */
function CommentActions({ task, comment, own }: { task: TaskDetail; comment: TaskComment; own: boolean }) {
  const locked = edit.isLocked(task.id, 'comments')
  const busy = read(s.saving).includes('comments')
  const confirmKey = `comment:${comment.id}`
  const armed = read(s.confirm) === confirmKey
  const pick = read(s.picker)
  const assignOpen = pick?.kind === 'commentAssignee' && pick.commentId === comment.id
  const e = read(s.editing)
  const editingThis = e?.field === 'commentEdit' && e.key === comment.id
  const hadMention = comment.text.includes('@')
  return (
    <Stack gap="xs">
      {editingThis ? (
        <Stack gap="xs">
          <Textarea
            label="Edit comment"
            labelHidden
            rows={3}
            maxLength={16_000}
            value={e.draft}
            disabled={busy}
            onChange={edit.patchEditingDraft}
          />
          {hadMention ? (
            <Text size="xs" muted>
              Mentions in an edited comment become plain text.
            </Text>
          ) : null}
          {e.error ? (
            <Text size="xs" tone="danger">
              {e.error}
            </Text>
          ) : null}
          <Row gap="xs">
            <Button size="sm" icon="check" disabled={busy} onPress={() => edit.saveEditedComment(comment.id)}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onPress={edit.cancelEdit}>
              Cancel
            </Button>
          </Row>
        </Stack>
      ) : (
        <Row gap="xs" align="center" wrap>
          <Button size="sm" variant="ghost" disabled={locked || busy} onPress={() => void replyTo(comment.id)}>
            Reply
          </Button>
          {own ? (
            <>
              <Button size="sm" variant="ghost" icon="edit" disabled={locked || busy} onPress={() => edit.startEditComment(comment)}>
                Edit
              </Button>
              <Button size="sm" variant="ghost" icon={armed ? 'check' : 'close'} disabled={locked || busy} onPress={() => edit.pressDeleteComment(comment.id)}>
                {armed ? 'Sure?' : 'Delete'}
              </Button>
            </>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            icon={assignOpen ? 'close' : 'add'}
            disabled={locked || busy}
            onPress={() => (assignOpen ? edit.closePicker() : edit.openPicker('commentAssignee', comment.id))}
          >
            Assign
          </Button>
          {comment.assignee ? (
            <Button size="sm" variant="ghost" icon="check" disabled={locked || busy} onPress={() => edit.toggleCommentResolved(comment)}>
              {comment.resolved ? 'Reopen' : 'Resolve'}
            </Button>
          ) : null}
        </Row>
      )}
      <SendError of={comment.id} />
      {assignOpen ? <MemberPicker task={task} kind="commentAssignee" commentId={comment.id} /> : null}
    </Stack>
  )
}

async function replyTo(commentId: string): Promise<void> {
  const thread = read(s.replies)[commentId]
  if (!thread?.open) await api.toggleReplies(commentId)
}

function CommentBody({ task, comment, own }: { task: TaskDetail; comment: TaskComment; own: boolean }) {
  return (
    <Stack gap="xs">
      <CommentMeta comment={comment} />
      <CommentText text={comment.text} />
      {edit.isUnsent(comment) ? null : <CommentActions task={task} comment={comment} own={own} />}
    </Stack>
  )
}

/** The "N replies" toggle, the replies, and the inline reply composer when the thread is open. */
function Thread({ task, comment }: { task: TaskDetail; comment: TaskComment }) {
  const thread = read(s.replies)[comment.id]
  const count = thread?.items?.length ?? comment.replyCount
  const locked = edit.isLocked(task.id, 'comments')
  const open = thread?.open === true
  const draftKey = edit.replyDraftKey(comment.id)
  return (
    <Stack gap="xs">
      <Row>
        <Button variant="ghost" size="sm" icon={open ? 'collapse' : 'expand'} onPress={() => void api.toggleReplies(comment.id)}>
          {open ? 'Hide replies' : `${count} ${count === 1 ? 'reply' : 'replies'}`}
        </Button>
      </Row>
      {open ? (
        <Box padding="sm" radius="md" background="muted">
          <Stack gap="sm">
            {(thread.items ?? []).map((r) => (
              <Stack key={r.id} gap="xs">
                <CommentMeta comment={r} />
                <CommentText text={r.text} />
              </Stack>
            ))}
            {thread.loading && !thread.items ? <Skeleton lines={2} /> : null}
            {thread.items && thread.items.length === 0 && !thread.loading ? (
              <Text size="sm" muted>
                No replies.
              </Text>
            ) : null}
            {thread.error ? (
              <Row gap="sm" align="center" wrap>
                <Text size="sm" tone="danger">
                  {api.messageFor(thread.error)}
                </Text>
                <Button size="sm" variant="ghost" onPress={() => void api.retryReplies(comment.id)}>
                  Retry
                </Button>
              </Row>
            ) : null}
            {locked ? (
              <Text size="xs" muted>
                No permission in ClickUp
              </Text>
            ) : (
              <Composer
                task={task}
                draftKey={draftKey}
                mentionKind="replyMention"
                commentId={comment.id}
                placeholder="Write a reply"
                sendLabel="Send reply"
                onSend={() => edit.sendReply(comment.id)}
              />
            )}
          </Stack>
        </Box>
      ) : null}
    </Stack>
  )
}

export function Comments({ task }: { task: TaskDetail }) {
  const all = read(s.comments)
  const state = all?.taskId === task.id ? all : null
  const open = read(s.commentsOpen) === task.id
  const selfId = read(s.auth)?.user?.id ?? null
  const loaded = state !== null && (state.comments.length > 0 || (!state.loading && !state.error))
  return (
    <Collapsible
      title={loaded ? `Comments · ${state.comments.length}${state.next ? '+' : ''}` : 'Comments'}
      open={open}
      onChange={(next) => api.toggleComments(task.id, next)}
    >
      {open ? <CommentList task={task} state={state} selfId={selfId} /> : null}
    </Collapsible>
  )
}

/** Oldest loaded first, the composer under the newest. */
function CommentList({ task, state, selfId }: { task: TaskDetail; state: s.CommentsState | null; selfId: string | null }) {
  const comments = state?.comments ?? []
  const loading = state === null || state.loading
  return (
    <Stack gap="md">
      {state?.next ? (
        <Row>
          <Button variant="outline" size="sm" disabled={loading} onPress={() => void api.loadComments(task.id, true)}>
            {loading ? 'Loading…' : 'Load older'}
          </Button>
        </Row>
      ) : null}
      {[...comments].reverse().map((c) => (
        <Stack key={c.id} gap="xs">
          <CommentBody task={task} comment={c} own={selfId !== null && c.author?.id === selfId} />
          {edit.isUnsent(c) ? null : <Thread task={task} comment={c} />}
        </Stack>
      ))}
      {loading && comments.length === 0 ? <Skeleton lines={3} /> : null}
      {state?.error ? (
        <Callout tone="warning">
          <Stack gap="sm">
            <Text>{api.messageFor(state.error)}</Text>
            <Row>
              <Button size="sm" onPress={() => void api.loadComments(task.id, comments.length > 0 && state.next !== null)}>
                Retry
              </Button>
            </Row>
          </Stack>
        </Callout>
      ) : null}
      {!loading && !state.error && comments.length === 0 ? <Text muted>No comments yet.</Text> : null}
      {edit.isLocked(task.id, 'comments') ? (
        <Text size="xs" muted>
          No permission in ClickUp
        </Text>
      ) : (
        <Composer
          task={task}
          draftKey={edit.newCommentKey(task.id)}
          mentionKind="mention"
          placeholder="Write a comment"
          sendLabel="Send"
          onSend={() => edit.sendComment(task.id)}
        />
      )}
    </Stack>
  )
}
