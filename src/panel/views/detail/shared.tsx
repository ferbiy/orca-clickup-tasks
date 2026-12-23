// Shared bits for the detail/* sections.
import { Box, Button, Input, List, ListItem, Row, Skeleton, Stack, Text, read } from 'orca'
import * as edit from '../../edit'
import * as s from '../../state'
import type { EditableField, Person, TaskDetail } from '../../../shared/model'

export function SectionTitle({ children }: { children: string }) {
  return (
    <Text size="sm" weight="semibold">
      {children}
    </Text>
  )
}

/** Why the field's last change was undone. */
export function FieldError({ field }: { field: EditableField }) {
  const error = read(s.fieldErrors)[field]
  return error ? (
    <Text size="xs" tone="danger">
      {`Not saved. ${error}`}
    </Text>
  ) : null
}

export interface Choice {
  key: string
  title: string
  on?: boolean
  onPress: () => void
}

/** A search Input over a list of choices: people, or a Space's tags. */
export function SearchPicker({ label, value, choices, loading, empty, onSearch, onEnter, onRetry }: {
  label: string
  value: string
  /** null while they are not loaded. */
  choices: Choice[] | null
  loading: boolean
  empty: string
  onSearch: (query: string) => void
  onEnter?: (query: string) => void
  onRetry: () => void
}) {
  const error = read(s.pickerError)
  return (
    <Stack gap="sm">
      <Input label={label} labelHidden type="search" placeholder={label} value={value} onChange={onSearch} onSubmit={onEnter} />
      {loading && !choices ? <Skeleton lines={2} /> : null}
      {error ? (
        <Row gap="sm" align="center" wrap>
          <Text size="xs" tone="danger">
            {error}
          </Text>
          <Button size="sm" variant="ghost" onPress={onRetry}>
            Retry
          </Button>
        </Row>
      ) : null}
      {choices && choices.length === 0 ? (
        <Text size="sm" muted>
          {empty}
        </Text>
      ) : null}
      {choices && choices.length > 0 ? (
        <Box maxHeight={240} scroll="y">
          <List label={label}>
            {choices.map((c) => (
              <ListItem key={c.key} title={c.title} icon={c.on ? 'check' : undefined} onPress={c.onPress} />
            ))}
          </List>
        </Box>
      ) : null}
    </Stack>
  )
}

/** The people who can see the task's List, searchable; at most 20 show. */
export function PeoplePicker({ task, current, onPick }: { task: TaskDetail; current: readonly Person[]; onPick: (person: Person) => void }) {
  const value = read(s.picker)?.query ?? ''
  const query = value.trim().toLowerCase()
  const people = edit.membersFor(task)
  return (
    <SearchPicker
      label="Search members"
      value={value}
      choices={
        people
          ?.filter((m) => m.name.toLowerCase().includes(query))
          .slice(0, 20)
          .map((m) => ({ key: m.id, title: m.name, on: current.some((p) => p.id === m.id), onPress: () => onPick(m) })) ?? null
      }
      loading={read(s.membersLoading) !== null}
      empty="No matching members."
      onSearch={edit.patchPickerQuery}
      onRetry={() => void edit.loadMembers(true)}
    />
  )
}
