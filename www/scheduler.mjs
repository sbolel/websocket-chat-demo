function withinRange (value, max) {
  return Number.isFinite(value) ? Math.min(max, Math.max(0, value)) : 0
}

export function simulationTime () {
  // Use a clock workers and documents can compare, even with different time origins.
  return performance.timeOrigin + performance.now()
}

export function createEchoScheduler (emit, {
  now = simulationTime,
  setTimer = setTimeout,
  random = Math.random
} = {}) {
  const queue = []
  let timer
  let blocked = false

  function scheduleHead () {
    if (timer !== undefined || !queue.length || blocked) return
    timer = setTimer(drain, Math.max(0, Math.ceil(queue[0].dueAt - now())))
  }

  function drain () {
    timer = undefined
    while (queue.length && queue[0].dueAt <= now()) {
      const { message } = queue.shift()
      if (message.type !== 'echo') {
        blocked = true
        queue.length = 0
      }
      emit(message)
    }
    scheduleHead()
  }

  function enqueue ({ text, settings, sentAt }) {
    if (blocked) return
    const delay = withinRange(settings.delay, 3000)
    const jitter = withinRange(settings.jitter, 1000)
    const dueAt = sentAt + Math.max(0, delay + jitter * (2 * random() - 1))
    let message = { type: 'echo', text }
    if (settings.stallNext) {
      message = { type: 'stall', manual: true }
    } else {
      const stall = withinRange(settings.stall, 100)
      const disconnect = withinRange(settings.disconnect, 100 - stall)
      const roll = random() * 100
      if (roll < stall) message = { type: 'stall', manual: false }
      else if (roll < stall + disconnect) message = { type: 'disconnect' }
    }
    queue.push({ dueAt, message })
    scheduleHead()
  }

  return { enqueue }
}
