import { expect, it } from 'vitest'
import {
  messageFixture,
  target
} from '../../../native-chat/agent-session-journal/journal-sql-message.test-fixture'
import { runJournalSqlSteps } from '../../../native-chat/agent-session-journal/journal-sql-steps'
import { applyJournalDomainPromptMutation } from '../../../native-chat/agent-session-journal/journal-domain-prompt-mutation'
import { runJournalTransaction } from '../../../native-chat/agent-session-journal/database/journal-database'
import type { JournalWriterStep } from '../../../native-chat/agent-session-journal/writing/journal-writer-step'
import { structuredAgentSessionJournalAppendOptions } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-append-options'
import { AgentSessionPromptUnavailableError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import { ZcodeStructuredLane } from '../timeline/zcode-structured-lane'
import { ZcodeStructuredPrompts } from './zcode-structured-prompts'

it('binds saved request incarnations and fences stale cards and competing answers until commit', async () => {
  const { db, item } = messageFixture()
  const replies: unknown[] = []
  let lane: ZcodeStructuredLane | null = null
  let withdrawOnAppend = false
  const prompts = new ZcodeStructuredPrompts({
    lane: () => lane,
    admits: () => true,
    respond: (_frameId, reply) => replies.push(reply)
  })
  const createLane = (generation: string) =>
    new ZcodeStructuredLane({
      sessionId: target.sessionId,
      agent: 'zcode',
      generation,
      providerSessionId: 'provider-session',
      sink: {
        tryAppendTransition: (transition) => {
          const steps = transition.steps.map((step): JournalWriterStep =>
            step.kind === 'item'
              ? {
                  kind: 'resolved-item',
                  resolution: step.resolution,
                  reservedBytes: step.reservedBytes,
                  options: structuredAgentSessionJournalAppendOptions(1, step.options)
                }
              : { ...step, fence: 1, ownerFence: 1 }
          )
          const { value } = runJournalTransaction(db, () =>
            runJournalSqlSteps(db, { target, operation: { kind: 'steps', steps } }, 100)
          )
          if (value.failure) {
            throw new Error(JSON.stringify(value.failure))
          }
          transition.onResolved?.(value.outcomes, value)
          if (withdrawOnAppend) {
            prompts.withdrawAll()
          }
          return { accepted: true }
        }
      },
      logger: { warn() {}, error() {} },
      onInputAccepted() {},
      onFailed() {}
    })
  const savedIds = () =>
    db
      .prepare("SELECT item_id FROM journal_items WHERE kind='approval' ORDER BY ordinal")
      .all()
      .map((row) => String(row.item_id))
  const method = 'interaction/requestPermission'
  const frame = `request:#/%:${'长'.repeat(150)}`
  const params = {
    requestId: 'permission',
    toolName: 'Read',
    options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }]
  }
  const response = { kind: 'option', optionId: 'allow' } as const
  const answer = (itemId: string, commit: () => Promise<void> = async () => {}) =>
    prompts.answer({
      itemId,
      response,
      commit: async () => {
        await commit()
        runJournalTransaction(db, () =>
          applyJournalDomainPromptMutation(
            db,
            target,
            {
              itemId,
              expectedRevision: item(itemId)!.revision,
              kind: 'approval',
              resolution: {
                state: 'resolved',
                selectedOptionId: 'allow',
                resolvedBy: 'client',
                resolvedAt: 100
              },
              options: { fence: 1, turnScope: { kind: 'thread' } }
            },
            100
          )
        )
      }
    })
  try {
    lane = createLane('generation-one')
    const first = prompts.handle(method, params, frame)
    const repeated = prompts.handle(method, params, 2)
    const [firstId] = savedIds()
    expect(savedIds()).toHaveLength(1)
    expect(firstId).not.toBe(`${method}:${JSON.stringify(frame)}`)
    await expect(answer(`${method}:${JSON.stringify(frame)}`)).rejects.toBeInstanceOf(
      AgentSessionPromptUnavailableError
    )
    await expect(
      answer(firstId, async () => {
        throw new Error('journal unavailable')
      })
    ).rejects.toThrow('journal unavailable')
    expect(replies).toEqual([])

    const committed = Promise.withResolvers<void>()
    const accepted = answer(firstId, () => committed.promise)
    await expect(answer(firstId)).rejects.toBeInstanceOf(AgentSessionPromptUnavailableError)
    expect(replies).toEqual([])
    committed.resolve()
    await accepted
    expect(await first).toEqual({ decision: 'allow' })
    expect(await repeated).toEqual({ decision: 'allow' })
    expect(item(firstId)?.body).toMatchObject({
      resolution: { state: 'resolved', selectedOptionId: 'allow', resolvedBy: 'client' }
    })

    const reused = prompts.handle(method, params, frame)
    const secondId = savedIds()[1]
    expect(savedIds()).toHaveLength(2)
    expect(secondId).not.toBe(firstId)
    await expect(answer(firstId)).rejects.toBeInstanceOf(AgentSessionPromptUnavailableError)
    await answer(secondId)
    expect(await reused).toEqual({ decision: 'allow' })

    lane.dispose()
    lane = createLane('generation-two')
    const restarted = prompts.handle(method, params, frame)
    const thirdId = savedIds()[2]
    expect(savedIds()).toHaveLength(3)
    await expect(answer(secondId)).rejects.toBeInstanceOf(AgentSessionPromptUnavailableError)
    const failedCommit = Promise.withResolvers<void>()
    const withdrawing = answer(thirdId, () => failedCommit.promise)
    const rejected = expect(withdrawing).rejects.toThrow('commit failed')
    prompts.withdrawAll()
    failedCommit.reject(new Error('commit failed'))
    await rejected
    expect(await restarted).toEqual({ decision: 'deny', reason: 'cancelled by user' })
    expect(prompts.size).toBe(0)

    withdrawOnAppend = true
    const withdrawnWhileOpening = prompts.handle(method, params, frame)
    expect(prompts.size).toBe(0)
    expect(await withdrawnWhileOpening).toEqual({ decision: 'deny', reason: 'cancelled by user' })
  } finally {
    prompts.withdrawAll()
    lane?.dispose()
    db.close()
  }
})
