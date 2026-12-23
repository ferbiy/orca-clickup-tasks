// Properties: every editable row (status, priority, people, dates, estimate, tags, parent).
import { Badge, Box, Button, IconButton, Input, Link, Row, Select, Stack, Text, read } from 'orca'
import * as edit from '../../edit'
import * as s from '../../state'
import * as api from '../../api'
import { formatDuration, dateValue } from '../../../shared/display'
import { formatDateInput, monthDays } from '../../../shared/edit'
import { statusLabel } from '../../../shared/status-color'
import type { TaskDetail } from '../../../shared/model'
import { FieldError, PeoplePicker, SearchPicker, SectionTitle } from './shared'

function PropRow({ label, children }: { label: string; children?: unknown }) {
  return (
    <Row justify="between" align="center" gap="sm">
      <Box shrink={false}>
        <Text size="sm" muted>
          {label}
        </Text>
      </Box>
      <Row gap="xs" align="center" wrap justify="end">
        {children as never}
      </Row>
    </Row>
  )
}

/** A tag or person on the task, with its remove 'x'. */
function Chip({ name, tooltip, disabled, onRemove }: { name: string; tooltip: string; disabled: boolean; onRemove: () => void }) {
  return (
    <Box direction="row" align="center" gap="none" paddingX="xs" border radius="full">
      <Badge>{name}</Badge>
      <IconButton icon="close" label={`Remove ${name}`} tooltip={tooltip} variant="ghost" size="xs" disabled={disabled} onPress={onRemove} />
    </Box>
  )
}

function StatusRow({ task, detail }: { task: TaskDetail; detail: s.DetailState }) {
  const locked = edit.isLocked(task.id, 'status')
  const options = (detail.statuses ?? []).map((st) => ({ value: st.name, label: statusLabel(st) }))
  if (!options.some((o) => o.value === task.status.name)) options.unshift({ value: task.status.name, label: statusLabel(task.status) })
  return (
    <Stack gap="xs">
      <PropRow label="Status">
        <Select
          label="Status"
          labelHidden
          value={task.status.name}
          options={options}
          disabled={locked || read(s.saving).includes('status')}
          onChange={edit.pickStatus}
        />
        {locked ? (
          <Text size="xs" muted>
            No permission
          </Text>
        ) : null}
      </PropRow>
      <FieldError field="status" />
    </Stack>
  )
}

const PRIORITY_OPTIONS = [
  { value: 'none', label: 'None' },
  { value: 'urgent', label: 'Urgent' },
  { value: 'high', label: 'High' },
  { value: 'normal', label: 'Normal' },
  { value: 'low', label: 'Low' }
]

function PriorityRow({ task }: { task: TaskDetail }) {
  const locked = edit.isLocked(task.id, 'priority')
  return (
    <Stack gap="xs">
      <PropRow label="Priority">
        <Select
          label="Priority"
          labelHidden
          value={task.priority ?? 'none'}
          options={PRIORITY_OPTIONS}
          disabled={locked || read(s.saving).includes('priority')}
          onChange={edit.pickPriority}
        />
        {locked ? (
          <Text size="xs" muted>
            No permission
          </Text>
        ) : null}
      </PropRow>
      <FieldError field="priority" />
    </Stack>
  )
}

/** Assignees or watchers: name Badges with a remove 'x', an Add button, and the member picker. */
function PeopleRow({ task, kind, label }: { task: TaskDetail; kind: 'assignees' | 'watchers'; label: string }) {
  const people = task[kind]
  const locked = edit.isLocked(task.id, kind)
  const open = read(s.picker)?.kind === kind
  return (
    <Stack gap="xs">
      <PropRow label={label}>
        {people.map((p) => (
          <Chip key={p.id} name={p.name} tooltip="Remove" disabled={locked} onRemove={() => edit.toggleMember(kind, p)} />
        ))}
        {people.length === 0 ? (
          <Text size="sm" muted>
            {kind === 'assignees' ? 'Unassigned' : 'None'}
          </Text>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          icon={open ? 'close' : 'add'}
          disabled={locked}
          onPress={() => (open ? edit.closePicker() : edit.openPicker(kind))}
        >
          {open ? 'Done' : 'Add'}
        </Button>
        {locked ? (
          <Text size="xs" muted>
            No permission
          </Text>
        ) : null}
      </PropRow>
      <FieldError field={kind} />
      {open ? (
        <Box padding="sm" radius="md" border>
          <PeoplePicker task={task} current={people} onPick={(m) => edit.toggleMember(kind, m)} />
        </Box>
      ) : null}
    </Stack>
  )
}

const DATE_HINT = 'Or type 2026-08-01, 2026-08-01 14:30, +7d or +2w and press Enter.'
const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

/** One month of days; a press saves that day. */
function MonthGrid({ field, value, disabled }: { field: 'dueDate' | 'startDate'; value: number | null; disabled: boolean }) {
  const now = new Date()
  const chosen = value === null ? null : new Date(value)
  const { year, month } = read(s.dateMonth) ?? { year: (chosen ?? now).getFullYear(), month: (chosen ?? now).getMonth() }
  const days = monthDays(year, month)
  const weeks = Array.from({ length: days.length / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7))
  const isDay = (d: Date | null, day: number) => d !== null && d.getFullYear() === year && d.getMonth() === month && d.getDate() === day
  return (
    <Stack gap="xs">
      <Row justify="between" align="center">
        <Button size="sm" variant="ghost" tooltip="Previous month" onPress={() => edit.showMonth(year, month - 1)}>
          ‹
        </Button>
        <Text size="sm" weight="semibold">
          {new Date(year, month, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
        </Text>
        <Button size="sm" variant="ghost" tooltip="Next month" onPress={() => edit.showMonth(year, month + 1)}>
          ›
        </Button>
      </Row>
      <Box direction="row" gap="none">
        {WEEKDAYS.map((d) => (
          <Box key={d} width="14%" align="center">
            <Text size="xs" muted>
              {d}
            </Text>
          </Box>
        ))}
      </Box>
      {weeks.map((week, w) => (
        <Box key={`week${w}`} direction="row" gap="none">
          {week.map((day, i) => (
            <Box key={`day${i}`} width="14%" align="stretch">
              {day === null ? null : (
                <Button
                  size="sm"
                  variant={isDay(chosen, day) ? 'solid' : isDay(now, day) ? 'outline' : 'ghost'}
                  tone={isDay(chosen, day) ? 'accent' : undefined}
                  disabled={disabled}
                  onPress={() => edit.pickDate(field, { year, month, day })}
                >
                  {String(day)}
                </Button>
              )}
            </Box>
          ))}
        </Box>
      ))}
    </Stack>
  )
}

const DATE_PRESETS = [
  { label: 'Today', text: 'today' },
  { label: 'Tomorrow', text: 'tomorrow' },
  { label: '+1 week', text: '+1w' },
  { label: 'Clear', text: '' }
]

/** Due/Start date: a press on the value opens the date picker; a day, a preset or Clear saves at once. */
function DateRow({ task, field, label }: { task: TaskDetail; field: 'dueDate' | 'startDate'; label: string }) {
  const value = task[field]
  const e = read(s.editing)
  const locked = edit.isLocked(task.id, field)
  const busy = read(s.saving).includes(field)
  const open = e?.field === field
  return (
    <Stack gap="xs">
      <PropRow label={label}>
        <Button
          size="sm"
          variant="ghost"
          icon="calendar"
          tooltip={locked ? 'No permission in ClickUp' : `Set the ${label.toLowerCase()} date`}
          disabled={locked || busy}
          onPress={() => (open ? edit.cancelEdit() : edit.openDate(field, formatDateInput(value)))}
        >
          {value === null ? 'None' : dateValue(value)}
        </Button>
        {value !== null ? (
          <IconButton
            icon="close"
            label={`Clear ${label.toLowerCase()} date`}
            variant="ghost"
            size="xs"
            disabled={locked || busy}
            onPress={() => edit.pickDate(field, '')}
          />
        ) : null}
      </PropRow>
      <FieldError field={field} />
      {open ? (
        <Box padding="sm" radius="md" border>
          <Stack gap="sm">
            <Row gap="xs" wrap>
              {DATE_PRESETS.map((p) => (
                <Button
                  key={p.label}
                  size="sm"
                  variant="outline"
                  disabled={busy || (p.text === '' && value === null)}
                  onPress={() => edit.pickDate(field, p.text)}
                >
                  {p.label}
                </Button>
              ))}
            </Row>
            <MonthGrid field={field} value={value} disabled={busy} />
            <Input
              label={label}
              labelHidden
              placeholder="2026-08-01 14:30"
              value={e.draft}
              invalid={e.error !== null}
              disabled={busy}
              onChange={edit.patchEditingDraft}
              onSubmit={() => edit.saveDate(field)}
            />
            <Text size="xs" tone={e.error ? 'danger' : undefined} muted={!e.error}>
              {e.error ?? DATE_HINT}
            </Text>
          </Stack>
        </Box>
      ) : null}
    </Stack>
  )
}

function EstimateRow({ task }: { task: TaskDetail }) {
  const e = read(s.editing)
  const locked = edit.isLocked(task.id, 'timeEstimate')
  const busy = read(s.saving).includes('timeEstimate')
  const editingThis = e?.field === 'timeEstimate'
  return (
    <Stack gap="xs">
      <PropRow label="Time estimate">
        {editingThis ? null : (
          <>
            <Text size="sm">{formatDuration(task.timeEstimateMs) ?? 'None'}</Text>
            <IconButton
              icon="edit"
              label="Edit estimate"
              tooltip={locked ? 'No permission in ClickUp' : 'Set the estimate'}
              variant="ghost"
              size="sm"
              disabled={locked || busy}
              onPress={() => edit.startEdit('timeEstimate', formatDuration(task.timeEstimateMs) ?? '')}
            />
          </>
        )}
      </PropRow>
      {editingThis ? (
        <Stack gap="xs">
          <Input
            label="Time estimate"
            labelHidden
            placeholder="1h 30m"
            value={e.draft}
            invalid={e.error !== null}
            disabled={busy}
            onChange={edit.patchEditingDraft}
            onSubmit={() => edit.saveEstimate()}
          />
          {e.error ? (
            <Text size="xs" tone="danger">
              {e.error}
            </Text>
          ) : (
            <Text size="xs" muted>
              Try 90m, 1h 30m or a number of minutes; empty clears.
            </Text>
          )}
          <Row gap="xs">
            <Button size="sm" icon="check" disabled={busy} onPress={() => edit.saveEstimate()}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onPress={edit.cancelEdit}>
              Cancel
            </Button>
          </Row>
        </Stack>
      ) : null}
    </Stack>
  )
}

/** Tag Badges with a remove 'x', and a searchable picker of the Space's tags. */
function TagsRow({ task }: { task: TaskDetail }) {
  const e = read(s.editing)
  const locked = edit.isLocked(task.id, 'tags')
  const open = e?.field === 'tags'
  const draft = open ? e.draft : ''
  const name = draft.trim()
  const loaded = read(s.spaceTags)?.spaceId === task.spaceId ? read(s.spaceTags)!.tags : null
  const known = [...task.tags, ...(loaded ?? [])].some((t) => t.toLowerCase() === name.toLowerCase())
  const choices = edit.tagChoices(task, draft).map((t) => ({ key: `tag:${t}`, title: t, onPress: () => edit.addTag(t) }))
  if (loaded && name !== '' && !known) choices.push({ key: 'new', title: `Create tag “${name}”`, onPress: () => edit.addTag(name) })
  return (
    <Stack gap="xs">
      <PropRow label="Tags">
        {task.tags.map((t) => (
          <Chip key={t} name={t} tooltip="Remove tag" disabled={locked} onRemove={() => edit.removeTag(t)} />
        ))}
        {task.tags.length === 0 ? (
          <Text size="sm" muted>
            None
          </Text>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          icon={open ? 'close' : 'add'}
          tooltip={locked ? 'No permission in ClickUp' : undefined}
          disabled={locked}
          onPress={() => {
            if (open) return edit.cancelEdit()
            edit.startEdit('tags', '')
            void edit.loadSpaceTags(false)
          }}
        >
          {open ? 'Done' : 'Add tag'}
        </Button>
        {locked ? (
          <Text size="xs" muted>
            No permission
          </Text>
        ) : null}
      </PropRow>
      <FieldError field="tags" />
      {open ? (
        <Box padding="sm" radius="md" border>
          <SearchPicker
            label="Search tags"
            value={draft}
            choices={loaded ? choices : null}
            loading={read(s.spaceTagsLoading) !== null}
            empty="No other tags in this Space."
            onSearch={edit.patchEditingDraft}
            onEnter={edit.addFirstTag}
            onRetry={() => void edit.loadSpaceTags(true)}
          />
        </Box>
      ) : null}
    </Stack>
  )
}

function ParentRow({ task }: { task: TaskDetail }) {
  const e = read(s.editing)
  const locked = edit.isLocked(task.id, 'parent')
  const busy = read(s.saving).includes('parent')
  const editingThis = e?.field === 'parent'
  return (
    <Stack gap="xs">
      <PropRow label="Parent">
        {task.parentId ? <Link onPress={() => void api.openTask(task.parentId!)}>Open parent task</Link> : <Text size="sm" muted>None</Text>}
        {editingThis ? null : (
          <IconButton
            icon="edit"
            label="Set parent"
            tooltip={locked ? 'No permission in ClickUp' : 'Set the parent task'}
            variant="ghost"
            size="sm"
            disabled={locked || busy}
            onPress={() => edit.startEdit('parent', '')}
          />
        )}
      </PropRow>
      {editingThis ? (
        <Stack gap="xs">
          <Input
            label="Parent"
            labelHidden
            placeholder="Task id or https://app.clickup.com/t/…"
            value={e.draft}
            invalid={e.error !== null}
            disabled={busy}
            onChange={edit.patchEditingDraft}
            onSubmit={() => edit.saveParent()}
          />
          {e.error ? (
            <Text size="xs" tone="danger">
              {e.error}
            </Text>
          ) : null}
          <Row gap="xs">
            <Button size="sm" icon="check" disabled={busy} onPress={() => edit.saveParent()}>
              {busy ? 'Saving…' : 'Set parent'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onPress={edit.cancelEdit}>
              Cancel
            </Button>
          </Row>
        </Stack>
      ) : null}
    </Stack>
  )
}

export function Properties({ task, detail }: { task: TaskDetail; detail: s.DetailState }) {
  return (
    <Box border radius="md" padding="md" background="muted">
      <Stack gap="sm">
        <SectionTitle>Properties</SectionTitle>
        <StatusRow task={task} detail={detail} />
        <PriorityRow task={task} />
        <PeopleRow task={task} kind="assignees" label="Assignees" />
        <PeopleRow task={task} kind="watchers" label="Watchers" />
        <DateRow task={task} field="dueDate" label="Due" />
        <DateRow task={task} field="startDate" label="Start" />
        <EstimateRow task={task} />
        <TagsRow task={task} />
        <ParentRow task={task} />
        {task.timeSpentMs !== null ? (
          <PropRow label="Time tracked">
            <Text size="sm">{formatDuration(task.timeSpentMs) ?? 'None'}</Text>
          </PropRow>
        ) : null}
        <PropRow label="Location">
          <Text size="sm">{task.location}</Text>
        </PropRow>
      </Stack>
    </Box>
  )
}
