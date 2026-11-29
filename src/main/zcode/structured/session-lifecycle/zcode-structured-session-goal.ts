import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionThreadGoalChange } from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal-wire'
import type { ZcodeAppServerConnection } from '../../app-server/zcode-app-server-connection-types'
import { ZcodeAppServerRequestError } from '../../app-server/zcode-app-server-errors'
import { readRecord } from '../catalog/zcode-model-catalog-rows'
import { zcodeGoalSnapshotState } from '../timeline/zcode-goal-events'

// A set over an existing goal uses zcode's replace action.
export async function changeZcodeThreadGoal(input: {
  connection: Pick<ZcodeAppServerConnection, 'request'>
  providerSessionId: string
  change: AgentSessionThreadGoalChange
  /** Existing recorded goals require set to create a new objective, never rewrite the old one. */
  replacesGoal: boolean
  timeoutMs: number | null
  recordSnapshot: (snapshot: unknown) => Promise<void>
  signal?: AbortSignal
}): Promise<{ ok: true } | { ok: false; rejected: string }> {
  const action =
    input.change.kind === 'clear'
      ? 'clear'
      : input.change.kind === 'status'
        ? input.change.status === 'active'
          ? 'resume'
          : 'pause'
        : input.replacesGoal
          ? 'replace'
          : 'set'
  let result: unknown
  try {
    throwIfSignalAborted(input.signal)
    result = await input.connection.request(
      'session/goal',
      {
        sessionId: input.providerSessionId,
        action,
        ...(input.change.kind === 'set' ? { objective: input.change.objective } : {})
      },
      { timeoutMs: input.timeoutMs, onReply: () => input.signal?.throwIfAborted() }
    )
  } catch (error) {
    if (error instanceof ZcodeAppServerRequestError) {
      return { ok: false, rejected: error.message }
    }
    throw error
  }
  throwIfSignalAborted(input.signal)
  let snapshot = readRecord(result)?.snapshot
  if (!zcodeGoalSnapshotState(snapshot)) {
    const read = await input.connection.request(
      'session/read',
      { sessionId: input.providerSessionId },
      { timeoutMs: input.timeoutMs, onReply: () => input.signal?.throwIfAborted() }
    )
    snapshot = read
  }
  throwIfSignalAborted(input.signal)
  await input.recordSnapshot(snapshot)
  return { ok: true }
}
