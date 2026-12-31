import { createEchoScheduler } from './scheduler.mjs'

const scheduler = createEchoScheduler(message => globalThis.postMessage(message))

globalThis.addEventListener('message', ({ data }) => {
  if (data.type !== 'send') return
  globalThis.postMessage({ type: 'accepted', bytes: data.bytes })
  scheduler.enqueue(data)
})
globalThis.postMessage({ type: 'ready' })
