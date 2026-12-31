export const maxTextBytes = 16 * 1024
export const maxBufferedBytes = 64 * 1024
export const maxPending = 100
export const socketOpen = 1
const echoTimeout = 15000
const utf8 = new TextEncoder()

export const deliveryStates = Object.freeze({
  pending: 'pending',
  echoed: 'echoed',
  unconfirmed: 'unconfirmed'
})

export const retryStates = Object.freeze({
  pending: 'pending',
  succeeded: 'succeeded',
  sendFailed: 'send-failed',
  interrupted: 'interrupted'
})

export function measureMessage (text) {
  return { text, bytes: text.trim() ? utf8.encode(text).byteLength : 0 }
}

export function createDelivery ({
  getSocket,
  disconnect,
  append,
  setDelivery,
  setRetryState,
  onBufferChange,
  echoSource = 'The server'
}) {
  const pending = []
  let echoTimer
  let bufferTimer

  function sendBlock ({ bytes }) {
    const socket = getSocket()
    if (!socket || socket.readyState !== socketOpen) return 'disconnected'
    if (!bytes) return 'empty'
    if (bytes > maxTextBytes) return 'size'
    if (pending.length >= maxPending) return 'pending'
    if (socket.bufferedAmount + bytes > maxBufferedBytes) return 'buffer'
    return null
  }

  function scheduleEchoDeadline () {
    clearTimeout(echoTimer)
    const [oldest] = pending
    if (!oldest) return
    const remaining = Math.max(0, echoTimeout - (performance.now() - oldest.sentAt))
    echoTimer = setTimeout(() => {
      disconnect('No echo arrived within 15 seconds. Reconnect to continue.')
    }, remaining)
  }

  function send (payload, original) {
    if (original?.retryState === retryStates.pending || original?.retryState === retryStates.succeeded) return 'retrying'
    const block = sendBlock(payload)
    if (block) return block
    const { text } = payload
    try {
      getSocket().send(text)
    } catch {
      setRetryState(original, retryStates.sendFailed)
      return 'send-error'
    }
    setRetryState(original, retryStates.pending)
    pending.push({ text, entry: append('sent', payload, Boolean(original)), original, sentAt: performance.now() })
    if (pending.length === 1) scheduleEchoDeadline()
    return null
  }

  function receive (text) {
    append('received', { text })
    const [next] = pending
    if (!next) return
    if (next.text !== text) {
      disconnect(`${echoSource} returned an unexpected message. Reconnect to continue.`)
      return
    }
    pending.shift()
    setDelivery(next.entry, deliveryStates.echoed)
    setRetryState(next.original, retryStates.succeeded)
    scheduleEchoDeadline()
  }

  function monitorBuffer (waiting) {
    const socket = getSocket()
    if (!socket || !waiting) {
      clearTimeout(bufferTimer)
      bufferTimer = undefined
      return
    }
    bufferTimer ??= setTimeout(() => {
      bufferTimer = undefined
      if (getSocket() === socket) onBufferChange()
    }, 100)
  }

  function close () {
    clearTimeout(echoTimer)
    clearTimeout(bufferTimer)
    echoTimer = undefined
    bufferTimer = undefined
    for (const { entry, original } of pending) {
      setDelivery(entry, deliveryStates.unconfirmed)
      setRetryState(original, retryStates.interrupted)
    }
    pending.length = 0
  }

  return {
    sendBlock,
    send,
    receive,
    monitorBuffer,
    close,
    get full () { return pending.length >= maxPending }
  }
}
