/** @module ws/www/loopback */

(function ({ AbortController, clearTimeout, document, location, setTimeout, WebSocket }) {
  const composer = document.getElementById('composer')
  const input = document.getElementById('message')
  const send = document.getElementById('send')
  const reconnect = document.getElementById('reconnect')
  const status = document.getElementById('connection-status')
  const statusLabel = document.getElementById('connection-label')
  const hint = document.getElementById('composer-hint')
  const transcript = document.getElementById('transcript')
  const messages = document.getElementById('messages')
  const empty = document.getElementById('empty')
  const template = document.getElementById('message-template')
  const counters = {
    sent: document.getElementById('sent-count'),
    received: document.getElementById('received-count')
  }
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const served = ['http:', 'https:'].includes(location.protocol) && location.host
  const endpoint = served ? `${protocol}//${location.host}` : ''
  document.getElementById('endpoint').textContent = endpoint || 'Unavailable'
  const states = {
    connecting: ['Connecting', 'Waiting for the server.'],
    connected: ['Connected', 'Enter to send'],
    failed: ['Connection failed', 'Could not connect to the server. Try reconnecting.'],
    reconnecting: ['Reconnecting', 'Waiting to reconnect.'],
    lost: ['Disconnected', 'Reconnect to continue. Your draft is saved on this page.'],
    local: ['Local server required', 'Run yarn start and open http://localhost:8000 in your browser.'],
    unsupported: ['WebSocket unavailable', 'Open the demo in a browser with WebSocket support.']
  }

  let attempt
  let hasConnected = false

  function setConnection (state, detail) {
    const focused = document.activeElement
    const [label, instruction] = states[state]
    const retrying = state === 'reconnecting'
    status.dataset.state = state
    statusLabel.textContent = label
    hint.textContent = detail || instruction
    input.disabled = state !== 'connected'
    send.disabled = input.disabled
    reconnect.hidden = !['failed', 'lost', 'reconnecting'].includes(state)
    reconnect.setAttribute('aria-disabled', String(retrying))

    if (state === 'connected' && focused === reconnect) input.focus()
    if (!reconnect.hidden && (focused === input || focused === send)) reconnect.focus()
  }

  function appendEntry (entry, follow = false) {
    const remainingScroll = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight
    empty.hidden = true
    messages.append(entry)
    if (follow || remainingScroll <= 24) transcript.scrollTop = transcript.scrollHeight
  }

  function appendMessage (direction, text) {
    const message = template.content.firstElementChild.cloneNode(true)
    message.classList.add(direction)
    message.querySelector('.message-author').textContent = direction === 'sent' ? 'You' : 'Server'
    message.querySelector('.message-bubble').textContent = text
    appendEntry(message, direction === 'sent')
    counters[direction].textContent = Number(counters[direction].textContent) + 1
  }

  function connect (retry = false) {
    if (attempt) return
    setConnection(retry ? 'reconnecting' : 'connecting')
    let socket
    try {
      socket = new WebSocket(endpoint)
    } catch {
      setConnection(hasConnected ? 'lost' : 'failed')
      return
    }
    const current = { socket }
    attempt = current
    const listeners = new AbortController()
    const options = { signal: listeners.signal }

    function finish (detail) {
      if (attempt !== current) return
      attempt = undefined
      clearTimeout(current.timeout)
      listeners.abort()
      if (socket.readyState < 2) socket.close()
      setConnection(hasConnected ? 'lost' : 'failed', detail)
    }

    current.timeout = setTimeout(() => finish('The server did not respond within 10 seconds. Try reconnecting.'), 10000)
    socket.addEventListener('open', () => {
      if (attempt !== current) return
      clearTimeout(current.timeout)
      setConnection('connected')
      if (hasConnected) {
        const separator = document.createElement('li')
        separator.className = 'session-separator'
        separator.textContent = 'Reconnected'
        appendEntry(separator)
      }
      hasConnected = true
    }, { ...options, once: true })
    socket.addEventListener('error', () => finish(), options)
    socket.addEventListener('close', () => finish(), options)
    socket.addEventListener('message', ({ data }) => {
      if (attempt === current && typeof data === 'string') appendMessage('received', data)
    }, options)
  }

  composer.addEventListener('submit', event => {
    event.preventDefault()
    const message = input.value
    const socket = attempt?.socket
    if (!message.trim() || socket?.readyState !== WebSocket.OPEN) return

    socket.send(message)
    appendMessage('sent', message)
    input.value = ''
    input.focus()
  })

  reconnect.addEventListener('click', () => connect(true))
  if (!endpoint) setConnection('local')
  else if (!WebSocket) setConnection('unsupported')
  else connect()
})(window)
