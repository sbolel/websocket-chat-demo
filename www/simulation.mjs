import { maxBufferedBytes, maxPending, maxTextBytes, measureMessage, socketOpen } from './delivery.mjs'
import { simulationTime } from './scheduler.mjs'

const handshakeTimeout = 10000
const closed = 3
const startupError = 'Could not start the simulation worker. Try reconnecting.'

export function createSimulation ({ onState, onOpen, onText, onClose }, { takeSettings, onFault }) {
  let attempt
  let hasConnected = false

  function connect (retry = false) {
    if (attempt) return
    onState(retry ? 'reconnecting' : 'connecting')
    let worker
    try {
      worker = new Worker(new URL('./echo-worker.mjs', import.meta.url), { type: 'module' })
    } catch {
      onState(hasConnected ? 'lost' : 'failed', startupError)
      return
    }

    let readyState = 0
    let bufferedAmount = 0
    let pending = 0
    const listeners = new AbortController()
    const options = { signal: listeners.signal }
    const socket = {
      get readyState () { return readyState },
      get bufferedAmount () { return bufferedAmount },
      send (text) {
        if (readyState !== socketOpen) throw new Error('The simulation is disconnected.')
        const { bytes } = measureMessage(text)
        if (!bytes || bytes > maxTextBytes) throw new Error('The message size is invalid.')
        if (pending >= maxPending || bufferedAmount + bytes > maxBufferedBytes) {
          throw new Error('The simulation send queue is full.')
        }
        const sentAt = simulationTime()
        const settings = takeSettings()
        worker.postMessage({ type: 'send', text, bytes, settings, sentAt })
        bufferedAmount += bytes
        pending += 1
      }
    }
    const current = { socket, finish }
    attempt = current

    function finish (detail) {
      if (attempt !== current) return
      attempt = undefined
      readyState = closed
      bufferedAmount = 0
      pending = 0
      clearTimeout(handshake)
      listeners.abort()
      worker.terminate()
      onClose()
      onState(hasConnected ? 'lost' : 'failed', detail)
    }

    const handshake = setTimeout(() => {
      finish('The simulation worker did not respond within 10 seconds. Try reconnecting.')
    }, handshakeTimeout)
    function onWorkerError () {
      finish(readyState === socketOpen ? 'The simulation worker stopped. Reconnect to continue.' : startupError)
    }
    worker.addEventListener('error', onWorkerError, options)
    worker.addEventListener('messageerror', onWorkerError, options)
    worker.addEventListener('message', ({ data }) => {
      if (attempt !== current) return
      if (readyState !== socketOpen) {
        if (data.type !== 'ready') return
        clearTimeout(handshake)
        readyState = socketOpen
        const recovered = hasConnected
        hasConnected = true
        onState('connected')
        if (recovered) onOpen()
        return
      }
      switch (data.type) {
        case 'accepted':
          bufferedAmount -= data.bytes
          break
        case 'echo':
          pending -= 1
          onText(data.text)
          break
        case 'stall':
          onFault(data.manual
            ? 'Stall next echo held this reply.'
            : 'The simulation randomly stalled this echo.')
          break
        case 'disconnect':
          finish('The simulation randomly disconnected this session. Reconnect to continue.')
          break
      }
    }, options)
  }

  return {
    connect,
    disconnect: detail => attempt?.finish(detail),
    get socket () { return attempt?.socket }
  }
}
