import { randomUUID } from 'node:crypto'
import type { AgentJournalThreadGoalState } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isAgentJournalThreadGoalStatus } from '../../../../shared/agent-session/thread-goals/agent-session-thread-goal'
import type { ProviderTimelineEvent } from '../../../native-chat/agent-session-timeline/provider-timeline-event'
import { readRecord, readString } from '../catalog/zcode-model-catalog-rows'

/** Missing or malformed targets are not evidence that a goal was cleared. */
export function zcodeGoalSnapshotState(snapshot: unknown): AgentJournalThreadGoalState | null {
  const projection = readRecord(readRecord(snapshot)?.projection)
  if (projection?.target === null) {
    return { state: 'cleared' }
  }
  const target = readRecord(projection?.target)
  const objective = readString(target?.objective)?.trim()
  const status = target?.status === 'budget_limited' ? 'budgetLimited' : target?.status
  if (
    !target ||
    !objective ||
    typeof status !== 'string' ||
    !isAgentJournalThreadGoalStatus(status) ||
    !(target.tokenBudget === null || (isCounter(target.tokenBudget) && target.tokenBudget > 0)) ||
    !isCounter(target.tokensUsed) ||
    !isCounter(target.timeUsedSeconds) ||
    !isCounter(target.createdAt) ||
    !isCounter(target.updatedAt)
  ) {
    return null
  }
  return {
    state: 'set',
    goal: {
      objective,
      status,
      tokenBudget: target.tokenBudget,
      tokensUsed: target.tokensUsed,
      timeUsedSeconds: target.timeUsedSeconds,
      createdAt: target.createdAt,
      updatedAt: target.updatedAt
    }
  }
}

export function zcodeGoalSnapshotEvents(
  providerSessionId: string,
  snapshot: unknown
): ProviderTimelineEvent[] {
  const threadGoal = zcodeGoalSnapshotState(snapshot)
  if (!threadGoal) {
    return []
  }
  return [
    {
      type: 'item.open',
      item: `${providerSessionId}:goal-snapshot:${randomUUID()}`,
      body: {
        kind: 'status',
        text:
          threadGoal.state === 'cleared'
            ? 'Goal cleared'
            : `Goal ${threadGoal.goal.status}: ${threadGoal.goal.objective}`,
        threadGoal
      },
      join: { thread: providerSessionId }
    }
  ]
}

function isCounter(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** The typed goal row a `goalSet` event journals; nothing when the objective is unreadable. */
export function zcodeGoalSetEvents(
  providerSessionId: string,
  payload: unknown,
  at: number
): ProviderTimelineEvent[] {
  const objective = readString(readRecord(payload)?.objective)?.trim()
  if (!objective) {
    return []
  }
  return [
    {
      type: 'item.open',
      item: `${providerSessionId}:goal:${at}`,
      body: {
        kind: 'status',
        text: `Goal set: ${objective}`,
        threadGoal: {
          state: 'set',
          goal: {
            objective,
            status: 'active',
            tokenBudget: null,
            tokensUsed: 0,
            timeUsedSeconds: 0,
            createdAt: at,
            updatedAt: at
          }
        }
      },
      join: { thread: providerSessionId }
    }
  ]
}
