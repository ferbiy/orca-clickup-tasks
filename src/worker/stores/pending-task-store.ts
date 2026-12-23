// The task a clicked link asked for, until a panel shows it. Key: 'link.pendingTask'. Worker-only.
import { parseTaskUrl, taskUrl, type TaskUrlRef } from '../../shared/task-url'
import type { Clock, KeyValueStore } from '../ports'

const KEY = 'link.pendingTask'
/** Orca reveals the panel right after the answer; later than this, the click is over. */
const MAX_AGE_MS = 60_000

export class PendingTaskStore {
  constructor(private readonly kv: KeyValueStore, private readonly clock: Clock) {}

  async put(ref: TaskUrlRef): Promise<void> {
    await this.kv.set(KEY, { url: taskUrl(ref), at: this.clock() })
  }

  /** Answers the waiting task once, or null. */
  async take(): Promise<TaskUrlRef | null> {
    const raw = (await this.kv.get(KEY)) as { url?: unknown; at?: unknown } | null
    if (raw === null) return null
    await this.kv.delete(KEY)
    if (typeof raw.url !== 'string' || typeof raw.at !== 'number' || this.clock() - raw.at > MAX_AGE_MS) return null
    return parseTaskUrl(raw.url)
  }
}
