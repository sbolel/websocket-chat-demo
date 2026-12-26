/** @module ws/www/loopback */

(function ({
  AbortController,
  clearTimeout,
  document,
  Intl,
  location,
  matchMedia,
  performance,
  requestAnimationFrame,
  ResizeObserver,
  setTimeout,
  TextEncoder,
  visualViewport,
  WebSocket
}) {
  const maxTextBytes = 16 * 1024
  const maxBufferedBytes = 64 * 1024
  const maxPending = 100
  const maxEntries = 300
  const echoTimeout = 15000
  const individualEchoLimit = 6
  const utf8 = new TextEncoder()
  const warnings = {
    size: 'Messages can be at most 16 KiB of UTF-8 text.',
    buffer: 'The send buffer is full. Sending resumes when it drains.',
    pending: '100 messages are waiting for an echo. A stalled connection closes after 15 seconds.'
  }
  const composer = document.getElementById('composer')
  const app = document.querySelector('.app')
  const details = document.getElementById('connection-details')
  const detailsToggle = document.getElementById('connection-toggle')
  const input = document.getElementById('message')
  const send = document.getElementById('send')
  const reconnect = document.getElementById('reconnect')
  const status = document.getElementById('connection-status')
  const statusLabel = document.getElementById('connection-label')
  const hint = document.getElementById('composer-hint')
  const error = document.getElementById('composer-error')
  const transcript = document.getElementById('transcript')
  const messages = document.getElementById('messages')
  const announcements = document.getElementById('echo-announcements')
  const empty = document.getElementById('empty')
  const template = document.getElementById('message-template')
  const counters = {
    sent: document.getElementById('sent-count'),
    received: document.getElementById('received-count')
  }
  const totals = { sent: 0, received: 0 }
  const entries = []
  const deliveryUpdates = new Set()
  const incomingAnnouncements = []
  const retryEntries = new WeakMap()
  const retryRows = new Set()
  const formatTotal = new Intl.NumberFormat(document.documentElement.lang)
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
  let sendFailure = ''
  let draft = { text: '', bytes: 0 }
  let draftWaiting = false
  let retryWaiting = false
  let retryGate
  let retryRowsChanged = false
  let renderFrame
  let following = true
  let transcriptHeight = transcript.clientHeight
  let announcementOverflow = 0
  const compact = matchMedia('(max-width: 680px), (max-height: 560px)')
  let compactDetailsOpen = false

  function updateDetails () {
    detailsToggle.hidden = !compact.matches
    details.open = !compact.matches || compactDetailsOpen
  }

  detailsToggle.addEventListener('click', () => {
    compactDetailsOpen = !details.open
  })
  compact.addEventListener('change', updateDetails)
  updateDetails()

  // Some mobile browsers shrink the visual viewport for the keyboard while
  // keeping layout viewport units unchanged. Leave user zoom at its own scale.
  function fitVisualViewport () {
    const keyboard = visualViewport.scale === 1 &&
      document.documentElement.clientHeight - visualViewport.height > 100
    app.toggleAttribute('data-keyboard', keyboard)
    if (keyboard) {
      app.style.setProperty('--visible-height', `${Math.floor(visualViewport.height)}px`)
      app.style.setProperty('--visible-top', `${Math.round(visualViewport.offsetTop)}px`)
    } else {
      app.style.removeProperty('--visible-height')
      app.style.removeProperty('--visible-top')
    }
  }
  visualViewport?.addEventListener('resize', fitVisualViewport)
  visualViewport?.addEventListener('scroll', fitVisualViewport)

  function setConnection (state, detail) {
    const focused = document.activeElement
    const [label, instruction] = states[state]
    const retrying = state === 'reconnecting'
    status.dataset.state = state
    statusLabel.textContent = label
    hint.textContent = detail || instruction
    sendFailure = ''
    input.disabled = state !== 'connected'
    updateControls()
    reconnect.hidden = !['failed', 'lost', 'reconnecting'].includes(state)
    reconnect.setAttribute('aria-disabled', String(retrying))

    if (state === 'connected' && focused === reconnect) input.focus()
    const disabledRetry = focused?.classList.contains('message-retry') && focused.disabled
    if (!reconnect.hidden && (focused === input || focused === send || disabledRetry)) reconnect.focus()
  }

  function isNearEnd () {
    return transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight <= 24
  }

  function appendEntry (entry) {
    entries.push(entry)
    if (entries.length > maxEntries) {
      // At most maxPending entries can still match an echo. Prune the oldest
      // settled entry, including old unconfirmed messages and their retries.
      const oldestSettled = entries.findIndex(row => row.delivery !== 'Pending' && row.retryResult !== 'Retrying')
      const [removed] = entries.splice(oldestSettled, 1)
      deliveryUpdates.delete(removed)
      if (removed.retryButton) retryEntries.delete(removed.retryButton)
      if (retryRows.delete(removed)) retryRowsChanged = true
    }
    scheduleRender()
  }

  function scheduleRender () {
    renderFrame ??= requestAnimationFrame(renderTranscript)
  }

  function renderTranscript () {
    renderFrame = undefined
    const height = transcript.clientHeight
    // A viewport shrink can create scrollable space before ResizeObserver
    // runs. Keep the previous follow state until that resize is accounted for.
    if (height === transcriptHeight) following = isNearEnd()
    transcriptHeight = height
    const rendered = [...messages.children]
    const retained = new Set(entries.map(row => row.element))
    let anchor
    let previousTop
    if (!following) {
      const viewportTop = transcript.getBoundingClientRect().top
      anchor = rendered.find(element => retained.has(element) && element.getBoundingClientRect().bottom > viewportTop)
      previousTop = anchor?.getBoundingClientRect().top
    }

    for (const element of rendered) {
      if (retained.has(element)) continue
      if (element.contains(document.activeElement)) transcript.focus({ preventScroll: true })
      element.remove()
    }
    for (const entry of deliveryUpdates) renderDelivery(entry)
    deliveryUpdates.clear()

    const additions = document.createDocumentFragment()
    for (const { element } of entries) {
      if (element.parentNode !== messages) additions.append(element)
    }
    messages.append(additions)
    announceEchoes()
    if (retryRowsChanged) {
      updateRetries()
      updateBufferCheck()
    }
    empty.hidden = entries.length > 0
    for (const direction of ['sent', 'received']) {
      const total = formatTotal.format(totals[direction])
      if (counters[direction].textContent !== total) counters[direction].textContent = total
    }

    if (following) transcript.scrollTop = transcript.scrollHeight
    else if (anchor) transcript.scrollTop += anchor.getBoundingClientRect().top - previousTop
  }

  function announceEchoes () {
    if (!incomingAnnouncements.length) return
    const batch = document.createDocumentFragment()
    for (const text of incomingAnnouncements) {
      const announcement = document.createElement('p')
      const content = document.createElement('bdi')
      content.textContent = text
      announcement.dataset.echoCount = '1'
      announcement.append('Server: ', content)
      batch.append(announcement)
    }
    if (announcementOverflow) {
      const summary = document.createElement('p')
      summary.dataset.echoCount = String(announcementOverflow)
      const noun = announcementOverflow === 1 ? 'echo' : 'echoes'
      summary.textContent = `${formatTotal.format(announcementOverflow)} more ${noun} received.`
      batch.append(summary)
    }
    announcements.replaceChildren(batch)
    incomingAnnouncements.length = 0
    announcementOverflow = 0
  }

  function appendMessage (direction, text, bytes) {
    const message = template.content.firstElementChild.cloneNode(true)
    message.classList.add(direction)
    message.querySelector('.message-author').textContent = direction === 'sent' ? 'You' : 'Server'
    message.querySelector('.message-bubble').textContent = text
    const entry = { element: message, text, bytes }
    if (direction === 'sent') {
      const retry = message.querySelector('.message-retry')
      entry.retryButton = retry
      retry.setAttribute('aria-label', `Retry message ${formatTotal.format(totals.sent + 1)}`)
      retryEntries.set(retry, entry)
      setDelivery(entry, 'Pending')
    } else if (incomingAnnouncements.length < individualEchoLimit) {
      incomingAnnouncements.push(text)
    } else {
      announcementOverflow++
    }
    totals[direction]++
    appendEntry(entry)
    return entry
  }

  function setDelivery (entry, label) {
    entry.delivery = label
    if (label === 'Unconfirmed') {
      retryRows.add(entry)
      retryRowsChanged = true
    }
    deliveryUpdates.add(entry)
    scheduleRender()
  }

  function setRetryResult (entry, result) {
    if (!entry) return
    entry.retryResult = result
    if (result === 'Retry succeeded') retryRows.delete(entry)
    retryRowsChanged = true
    deliveryUpdates.add(entry)
    scheduleRender()
  }

  function renderDelivery (entry) {
    const delivery = entry.element.querySelector('.delivery')
    delivery.hidden = false
    delivery.querySelector('.delivery-label').textContent = entry.delivery
    const retry = entry.retryButton
    const result = delivery.querySelector('.retry-result')
    result.hidden = !entry.retryResult
    result.textContent = entry.retryResult || ''
    const showRetry = entry.delivery === 'Unconfirmed' && entry.retryResult !== 'Retry succeeded'
    if (!showRetry && document.activeElement === retry) transcript.focus({ preventScroll: true })
    retry.hidden = !showRetry
    retry.setAttribute('aria-disabled', String(entry.retryResult === 'Retrying'))
  }

  function sendBlock ({ bytes }) {
    if (!attempt || attempt.socket.readyState !== WebSocket.OPEN) return 'disconnected'
    if (!bytes) return 'empty'
    if (bytes > maxTextBytes) return 'size'
    if (attempt.pending.length >= maxPending) return 'pending'
    if (attempt.socket.bufferedAmount + bytes > maxBufferedBytes) return 'buffer'
    return null
  }

  function readDraft () {
    const text = input.value
    if (draft.text !== text) draft = { text, bytes: text.trim() ? utf8.encode(text).byteLength : 0 }
    return draft
  }

  function updateDraft () {
    const draftBlock = sendBlock(readDraft())
    draftWaiting = draftBlock === 'buffer'
    send.disabled = draftBlock !== null
    if (draftBlock === 'size') input.setAttribute('aria-invalid', 'true')
    else input.removeAttribute('aria-invalid')
    const feedback = warnings[draftBlock] || sendFailure
    if (error.textContent !== feedback) error.textContent = feedback
  }

  function updateRetries () {
    const socket = attempt && attempt.socket.readyState === WebSocket.OPEN ? attempt.socket : undefined
    const buffered = socket?.bufferedAmount
    const full = attempt?.pending.length >= maxPending
    if (!retryRowsChanged && retryGate?.socket === socket && retryGate?.buffered === buffered && retryGate?.full === full) return
    retryGate = { socket, buffered, full }
    retryRowsChanged = false
    retryWaiting = false
    for (const entry of retryRows) {
      const block = sendBlock(entry)
      const retrying = entry.retryResult === 'Retrying'
      entry.retryButton.disabled = block !== null && (!retrying || block === 'disconnected')
      retryWaiting ||= !retrying && block === 'buffer'
    }
  }

  function updateBufferCheck () {
    if (!attempt) return
    if (draftWaiting || retryWaiting) {
      const current = attempt
      current.queueCheck ??= setTimeout(() => {
        current.queueCheck = undefined
        if (attempt === current) updateControls()
      }, 100)
    } else {
      clearTimeout(attempt.queueCheck)
      attempt.queueCheck = undefined
    }
  }

  function updateControls () {
    updateDraft()
    updateRetries()
    updateBufferCheck()
  }

  function sendMessage (payload, original) {
    if (original && ['Retrying', 'Retry succeeded'].includes(original.retryResult)) return false
    if (sendBlock(payload) !== null) {
      updateControls()
      return false
    }
    const { text, bytes } = payload
    try {
      attempt.socket.send(text)
    } catch {
      if (original) setRetryResult(original, 'Retry failed. Try again.')
      else sendFailure = 'Message could not be sent. Try again.'
      updateControls()
      return false
    }
    if (!original) sendFailure = ''
    setRetryResult(original, 'Retrying')
    attempt.pending.push({ text, entry: appendMessage('sent', text, bytes), original, sentAt: performance.now() })
    if (attempt.pending.length === 1) scheduleEchoDeadline(attempt)
    return true
  }

  function scheduleEchoDeadline (current) {
    clearTimeout(current.echoTimer)
    const [next] = current.pending
    if (!next) return
    const remaining = Math.max(0, echoTimeout - (performance.now() - next.sentAt))
    current.echoTimer = setTimeout(() => {
      current.finish('No echo arrived within 15 seconds. Reconnect to continue.')
    }, remaining)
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
    const current = { socket, pending: [], finish }
    attempt = current
    const listeners = new AbortController()
    const options = { signal: listeners.signal }

    function finish (detail) {
      if (attempt !== current) return
      attempt = undefined
      clearTimeout(current.timeout)
      clearTimeout(current.echoTimer)
      clearTimeout(current.queueCheck)
      listeners.abort()
      if (socket.readyState < 2) socket.close()
      for (const { entry, original } of current.pending) {
        setDelivery(entry, 'Unconfirmed')
        setRetryResult(original, 'Retry failed')
      }
      current.pending.length = 0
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
        appendEntry({ element: separator })
      }
      hasConnected = true
    }, { ...options, once: true })
    socket.addEventListener('error', () => finish(), options)
    socket.addEventListener('close', () => finish(), options)
    socket.addEventListener('message', ({ data }) => {
      if (attempt !== current || typeof data !== 'string') return
      appendMessage('received', data)
      const [next] = current.pending
      if (!next) return
      if (next.text !== data) {
        finish('The server returned an unexpected message. Reconnect to continue.')
        return
      }
      current.pending.shift()
      setDelivery(next.entry, 'Echoed')
      setRetryResult(next.original, 'Retry succeeded')
      scheduleEchoDeadline(current)
      updateControls()
    }, options)
  }

  composer.addEventListener('submit', event => {
    event.preventDefault()
    if (!sendMessage(readDraft())) return
    input.value = ''
    input.focus()
    updateControls()
  })

  input.addEventListener('input', () => {
    sendFailure = ''
    updateDraft()
    updateBufferCheck()
  })

  messages.addEventListener('click', event => {
    const retry = event.target.closest('.message-retry')
    if (!retry || retry.hidden || retry.disabled) return
    const original = retryEntries.get(retry)
    if (original && sendMessage(original, original)) updateControls()
  })

  reconnect.addEventListener('click', () => connect(true))
  transcript.addEventListener('scroll', () => {
    if (transcript.clientHeight === transcriptHeight) following = isNearEnd()
  })
  const resize = new ResizeObserver(() => {
    transcriptHeight = transcript.clientHeight
    if (following) transcript.scrollTop = transcript.scrollHeight
  })
  resize.observe(transcript)
  if (!endpoint) setConnection('local')
  else if (!WebSocket) setConnection('unsupported')
  else connect()
})(window)
