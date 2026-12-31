import { createConnection } from './connection.mjs'
import { createDelivery, measureMessage, retryStates, socketOpen } from './delivery.mjs'
import { createTranscript } from './transcript.mjs'

const states = {
  connecting: ['Connecting', 'Waiting for the server.'],
  connected: ['Connected', 'Enter to send'],
  failed: ['Connection failed', 'Could not connect to the server. Try reconnecting.'],
  reconnecting: ['Reconnecting', 'Waiting to reconnect.'],
  lost: ['Disconnected', 'Reconnect to continue. Your draft is saved on this page.'],
  unsupported: ['WebSocket unavailable', 'Open the demo in a browser with WebSocket support.']
}

const simulationStates = {
  connecting: ['Starting simulator', 'Waiting for the Web Worker.'],
  connected: ['Ready', 'Enter to send'],
  failed: ['Simulator unavailable', 'Could not start the Web Worker. Try reconnecting.'],
  offline: ['Offline', 'Choose an online preset, then reconnect. Your draft is saved on this page.'],
  stalled: ['Echo stalled', 'Waiting for the 15-second delivery timeout.']
}

const warnings = {
  size: 'Messages can be at most 16 KiB of UTF-8 text.',
  buffer: 'The send buffer is full. Sending resumes when it drains.',
  pending: '100 messages are waiting for an echo. A stalled connection closes after 15 seconds.'
}

export function startChat ({ createSimulation, createControls } = {}) {
  const composer = document.getElementById('composer')
  const input = document.getElementById('message')
  const send = document.getElementById('send')
  const reconnect = document.getElementById('reconnect')
  const status = document.getElementById('connection-status')
  const statusLabel = document.getElementById('connection-label')
  const hint = document.getElementById('composer-hint')
  const error = document.getElementById('composer-error')
  const app = document.querySelector('.app')
  const details = document.getElementById('connection-details')
  const detailsToggle = document.getElementById('connection-toggle')
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const endpoint = `${protocol}//${location.host}`

  let draft = { text: '', bytes: 0 }
  let sendFailure = ''
  let draftWaiting = false
  let retryWaiting = false
  let retryGate
  let stalledDetail = ''
  const compact = matchMedia('(max-width: 680px), (max-height: 560px)')
  let compactDetailsOpen = false

  const simulation = createControls?.({
    onOffline (offline) {
      if (offline) {
        connection.disconnect()
        if (status.dataset.state === 'offline') return
      }
      updateConnection(offline ? 'offline' : 'lost')
    },
    onDisconnect () {
      connection.disconnect('Manually disconnected. Reconnect to continue.')
      if (!reconnect.hidden) reconnect.focus()
    },
    onFault (detail) {
      stalledDetail = detail
      updateConnection('stalled', `${detail} ${simulationStates.stalled[1]}`)
    }
  })
  if (simulation) {
    app.classList.add('simulation')
    hint.setAttribute('aria-live', 'polite')
  }
  const transcript = createTranscript({
    echoAuthor: simulation ? 'Local echo' : undefined,
    onRetry (original) {
      delivery.send(original, original)
      updateControls()
    },
    onRender () {
      if (retryGate?.revision === transcript.retryRevision) return
      updateRetries()
      syncBuffer()
    }
  })
  const delivery = createDelivery({
    getSocket: () => connection.socket,
    disconnect: detail => connection.disconnect(stalledDetail ? `${stalledDetail} ${detail}` : detail),
    append: transcript.append,
    setDelivery: transcript.setDelivery,
    setRetryState: transcript.setRetryState,
    onBufferChange: updateControls,
    echoSource: simulation ? 'The Web Worker' : undefined
  })
  const callbacks = {
    onState: updateConnection,
    onOpen: transcript.reconnectSeparator,
    onText (text) {
      delivery.receive(text)
      updateControls()
    },
    onClose: delivery.close
  }
  const connection = createSimulation ? createSimulation(callbacks, simulation) : createConnection(endpoint, callbacks)

  function updateDetails () {
    const desktop = !compact.matches
    if (desktop && document.activeElement === detailsToggle) transcript.focus()
    detailsToggle.hidden = desktop
    if (simulation && !desktop && !compactDetailsOpen && details.contains(document.activeElement)) detailsToggle.focus()
    details.open = desktop || compactDetailsOpen
  }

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

  function updateConnection (state, detail) {
    const focused = document.activeElement
    if (simulation?.offline) {
      state = 'offline'
      detail = undefined
    }
    const [label, instruction] = (simulation && simulationStates[state]) || states[state]
    const open = state === 'connected' || state === 'stalled'
    if (state !== 'stalled') stalledDetail = ''
    status.dataset.state = state
    statusLabel.textContent = label
    hint.textContent = detail || instruction
    sendFailure = ''
    input.disabled = !open
    simulation?.onConnectionState(state)
    updateControls()
    reconnect.hidden = !['failed', 'lost', 'reconnecting', 'offline'].includes(state)
    reconnect.setAttribute('aria-disabled', String(state === 'reconnecting' || state === 'offline'))

    if (state === 'connected' && focused === reconnect) input.focus()
    const disabledControl = focused?.disabled &&
      (focused.classList.contains('message-retry') || focused.closest('.simulation-controls'))
    if (!reconnect.hidden && (focused === input || focused === send || disabledControl)) reconnect.focus()
  }

  function readDraft () {
    if (draft.text !== input.value) draft = measureMessage(input.value)
    return draft
  }

  function updateDraft () {
    const block = delivery.sendBlock(readDraft())
    draftWaiting = block === 'buffer'
    send.disabled = block !== null
    if (block === 'size') input.setAttribute('aria-invalid', 'true')
    else input.removeAttribute('aria-invalid')
    const feedback = warnings[block] || sendFailure
    if (error.textContent !== feedback) error.textContent = feedback
  }

  function updateRetries () {
    const current = connection.socket
    const socket = current && current.readyState === socketOpen ? current : undefined
    const bytes = socket?.bufferedAmount
    const full = delivery.full
    const revision = transcript.retryRevision
    if (retryGate?.revision === revision && retryGate.socket === socket && retryGate.bytes === bytes && retryGate.full === full) return
    retryGate = { revision, socket, bytes, full }
    retryWaiting = false
    for (const entry of transcript.retryRows) {
      const block = delivery.sendBlock(entry)
      const retrying = entry.retryState === retryStates.pending
      entry.retryButton.disabled = block !== null && (!retrying || block === 'disconnected')
      retryWaiting ||= !retrying && block === 'buffer'
    }
  }

  function syncBuffer () {
    delivery.monitorBuffer(draftWaiting || retryWaiting)
  }

  function updateControls () {
    updateDraft()
    updateRetries()
    syncBuffer()
  }

  composer.addEventListener('submit', event => {
    event.preventDefault()
    const failure = delivery.send(readDraft())
    if (failure === 'send-error') sendFailure = 'Message could not be sent. Try again.'
    if (!failure) {
      sendFailure = ''
      input.value = ''
      input.focus()
    }
    updateControls()
  })
  input.addEventListener('input', () => {
    sendFailure = ''
    updateDraft()
    syncBuffer()
  })
  reconnect.addEventListener('click', () => {
    if (reconnect.getAttribute('aria-disabled') === 'false') connection.connect(true)
  })

  detailsToggle.addEventListener('click', () => { compactDetailsOpen = !details.open })
  compact.addEventListener('change', updateDetails)
  updateDetails()
  // Follow the keyboard's visible viewport while leaving pinch zoom alone.
  visualViewport?.addEventListener('resize', fitVisualViewport)
  visualViewport?.addEventListener('scroll', fitVisualViewport)
  if (createSimulation) {
    connection.connect()
  } else {
    document.getElementById('endpoint').textContent = endpoint
    if (typeof WebSocket === 'undefined') updateConnection('unsupported')
    else connection.connect()
  }
}
