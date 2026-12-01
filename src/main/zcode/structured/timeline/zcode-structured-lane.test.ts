import { expect, it } from 'vitest'
import { zcodeGoalSnapshotEvents } from './zcode-goal-events'
import { ZcodeStructuredLane } from './zcode-structured-lane'

it('does not confirm a goal before admission and rejects confirmation when the lane closes', async () => {
  let accepting = false
  const lane = new ZcodeStructuredLane({
    sessionId: 'host-session',
    agent: 'zcode',
    generation: 'generation',
    providerSessionId: 'provider-session',
    sink: {
      tryAppendTransition: () =>
        accepting ? { accepted: true } : { accepted: false, reason: 'backpressure' }
    },
    logger: { warn() {}, error() {} },
    onInputAccepted() {},
    onFailed() {}
  })
  try {
    lane.apply(zcodeGoalSnapshotEvents('provider-session', { projection: { target: null } }))
    let confirmed = false
    const drained = lane.whenDrained().then(() => {
      confirmed = true
    })
    await Promise.resolve()
    expect(confirmed).toBe(false)
    accepting = true
    lane.retry()
    await drained
    expect(confirmed).toBe(true)

    accepting = false
    lane.apply(zcodeGoalSnapshotEvents('provider-session', { projection: { target: null } }))
    const closed = expect(lane.whenDrained()).rejects.toThrow('closed before the goal was recorded')
    lane.dispose()
    await closed
  } finally {
    lane.dispose()
  }
})
