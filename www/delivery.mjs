const maxTextBytes = 16 * 1024
const maxBufferedBytes = 64 * 1024
const maxPending = 100
const echoTimeout = 15000
const utf8 = new TextEncoder()

export function measureMessage (text) {
  return { text, bytes: text.trim() ? utf8.encode(text).byteLength : 0 }
}

export function createDelivery ({
  getSocket,
  disconnect,
  append,
  setDelivery,
  setRetryResult,
  onBufferChange
}) {
  const pending = []
  let echoTimer
  let bufferTimer

  function sendBlock ({ bytes }) {
    const socket = getSocket()
    if (!socket || socket.readyState !== WebSocket.OPEN) return 'disconnected'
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
    if (original && ['Retrying', 'Retry succeeded'].includes(original.retryResult)) return 'retrying'
    const block = sendBlock(payload)
    if (block) return block
    const { text } = payload
    try {
      getSocket().send(text)
    } catch {
      setRetryResult(original, 'Retry failed. Try again.')
      return 'send-error'
    }
    setRetryResult(original, 'Retrying')
    pending.push({ text, entry: append('sent', payload, Boolean(original)), original, sentAt: performance.now() })
    if (pending.length === 1) scheduleEchoDeadline()
    return null
  }

  function receive (text) {
    append('received', { text })
    const [next] = pending
    if (!next) return
    if (next.text !== text) {
      disconnect('The server returned an unexpected message. Reconnect to continue.')
      return
    }
    pending.shift()
    setDelivery(next.entry, 'Echoed')
    setRetryResult(next.original, 'Retry succeeded')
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
      setDelivery(entry, 'Unconfirmed')
      setRetryResult(original, 'Retry failed')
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
