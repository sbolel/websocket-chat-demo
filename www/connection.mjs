const handshakeTimeout = 10000

export function createConnection (endpoint, { onState, onOpen, onText, onClose }) {
  let attempt
  let hasConnected = false

  function connect (retry = false) {
    if (attempt) return
    onState(retry ? 'reconnecting' : 'connecting')
    let socket
    try {
      socket = new WebSocket(endpoint)
    } catch {
      onState(hasConnected ? 'lost' : 'failed')
      return
    }
    const current = { socket }
    attempt = current
    const listeners = new AbortController()
    const options = { signal: listeners.signal }

    function finish (detail) {
      if (attempt !== current) return
      attempt = undefined
      clearTimeout(current.handshake)
      listeners.abort()
      if (socket.readyState < 2) socket.close()
      onClose()
      onState(hasConnected ? 'lost' : 'failed', detail)
    }

    current.finish = finish
    current.handshake = setTimeout(() => {
      finish('The server did not respond within 10 seconds. Try reconnecting.')
    }, handshakeTimeout)
    socket.addEventListener('open', () => {
      if (attempt !== current) return
      clearTimeout(current.handshake)
      const recovered = hasConnected
      hasConnected = true
      onState('connected')
      if (recovered) onOpen()
    }, { ...options, once: true })
    socket.addEventListener('error', () => finish(), options)
    socket.addEventListener('close', () => finish(), options)
    socket.addEventListener('message', ({ data }) => {
      if (attempt === current && socket.readyState === WebSocket.OPEN && typeof data === 'string') onText(data)
    }, options)
  }

  return {
    connect,
    disconnect: detail => attempt?.finish(detail),
    get socket () { return attempt?.socket }
  }
}
