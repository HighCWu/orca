import { expect, it } from 'vitest'
import { zcodeGoalSnapshotEvents, zcodeGoalSnapshotState } from './zcode-goal-events'

it('preserves confirmed goal accounting and distinguishes clearing from an unreadable snapshot', () => {
  const target = {
    objective: 'Keep the release runnable',
    status: 'paused',
    tokenBudget: 10000,
    tokensUsed: 123,
    timeUsedSeconds: 45,
    createdAt: 1795900000000,
    updatedAt: 1795900001000
  }
  expect(zcodeGoalSnapshotState({ projection: { target } })).toEqual({
    state: 'set',
    goal: {
      objective: 'Keep the release runnable',
      status: 'paused',
      tokenBudget: 10000,
      tokensUsed: 123,
      timeUsedSeconds: 45,
      createdAt: 1795900000000,
      updatedAt: 1795900001000
    }
  })
  expect(
    zcodeGoalSnapshotState({ projection: { target: { ...target, status: 'budget_limited' } } })
  ).toMatchObject({ state: 'set', goal: { status: 'budgetLimited' } })
  expect(zcodeGoalSnapshotState({ projection: { target: null } })).toEqual({ state: 'cleared' })
  for (const snapshot of [
    null,
    {},
    { projection: {} },
    { projection: { target: undefined } },
    { projection: { target: { ...target, status: 'unknown' } } },
    { projection: { target: { ...target, objective: ' ' } } },
    { projection: { target: { ...target, tokensUsed: -1 } } },
    { projection: { target: { ...target, updatedAt: Number.NaN } } }
  ]) {
    expect(zcodeGoalSnapshotState(snapshot)).toBeNull()
    expect(zcodeGoalSnapshotEvents('session', snapshot)).toEqual([])
  }
  const cleared = zcodeGoalSnapshotEvents('session', { projection: { target: null } })
  expect(cleared).toMatchObject([
    { type: 'item.open', body: { kind: 'status', threadGoal: { state: 'cleared' } } }
  ])
  expect(zcodeGoalSnapshotEvents('session', { projection: { target: null } })).not.toEqual(cleared)
})
