/** @module ws/www/loopback */

(function ({ document, location, WebSocket }) {
  const composer = document.getElementById('composer')
  const input = document.getElementById('message')
  const send = document.getElementById('send')
  const reconnect = document.getElementById('reconnect')
  const status = document.getElementById('connection-status')
  const statusLabel = document.getElementById('connection-label')
  const transcript = document.getElementById('transcript')
  const messages = document.getElementById('messages')
  const empty = document.getElementById('empty')
  const template = document.getElementById('message-template')
  const counters = {
    sent: document.getElementById('sent-count'),
    received: document.getElementById('received-count')
  }
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const endpoint = `${protocol}//${location.host}`
  document.getElementById('endpoint').textContent = endpoint

  let socket

  function setConnection (state, label) {
    status.dataset.state = state
    statusLabel.textContent = label
    input.disabled = state !== 'connected'
    send.disabled = input.disabled
    reconnect.hidden = state !== 'disconnected'
  }

  function appendMessage (direction, text) {
    const remainingScroll = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight
    const message = template.content.firstElementChild.cloneNode(true)

    message.classList.add(direction)
    message.querySelector('.message-author').textContent = direction === 'sent' ? 'You' : 'Server'
    message.querySelector('.message-bubble').textContent = text
    empty.hidden = true
    messages.append(message)
    counters[direction].textContent = Number(counters[direction].textContent) + 1

    if (direction === 'sent' || remainingScroll <= 24) transcript.scrollTop = transcript.scrollHeight
  }

  function connect () {
    setConnection('connecting', 'Connecting')
    socket = new WebSocket(endpoint)
    socket.addEventListener('open', () => {
      setConnection('connected', 'Connected')
    })
    socket.addEventListener('close', () => {
      setConnection('disconnected', 'Disconnected')
    })
    socket.addEventListener('message', ({ data }) => {
      if (typeof data === 'string') appendMessage('received', data)
    })
  }

  composer.addEventListener('submit', event => {
    event.preventDefault()
    const message = input.value
    if (!message.trim() || socket.readyState !== WebSocket.OPEN) return

    socket.send(message)
    appendMessage('sent', message)
    input.value = ''
    input.focus()
  })

  reconnect.addEventListener('click', connect)
  connect()
})(window)
