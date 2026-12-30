const { once } = require('node:events')
const createServer = require('../lib/server')

async function startServer ({ port = 0, override } = {}) {
  const server = createServer({ websocketPort: 0, forceHttpShutdown: true })
  if (override) {
    const [serve] = server.listeners('request')
    server.removeListener('request', serve)
    server.on('request', (request, response) => {
      if (!override(request, response)) serve(request, response)
    })
  }
  await once(server.listen(port, '127.0.0.1'), 'listening')
  return { server, url: `http://127.0.0.1:${server.address().port}/` }
}

async function installSocketFixture (page, failConstructor = false) {
  await page.addInitScript(fail => {
    globalThis.loopbackSockets = []
    globalThis.WebSocket = class extends globalThis.EventTarget {
      static OPEN = 1

      constructor (url) {
        super()
        if (fail) throw new Error('Fixture constructor failure')
        this.url = url
        this.readyState = 0
        this.sent = []
        this.bufferedAmount = 0
        this.closeCalls = 0
        globalThis.loopbackSockets.push(this)
      }

      send (text) {
        if (this.throwOnSend) throw new Error('Fixture send failure')
        this.sent.push(text)
      }

      close () {
        this.closeCalls++
        this.readyState = 3
      }

      emit (type, data) {
        if (type === 'open') this.readyState = 1
        if (type === 'close') this.readyState = 3
        this.dispatchEvent(new globalThis.MessageEvent(type, { data }))
      }
    }
  }, failConstructor)
}

async function emitSocket (page, index, type, data) {
  await page.waitForFunction(index => Boolean(globalThis.loopbackSockets?.[index]), index)
  return page.evaluate(({ index, type, data }) => {
    globalThis.loopbackSockets[index].emit(type, data)
  }, { index, type, data })
}

async function observeRetryBatches (page) {
  await page.locator('#retry-announcements').evaluate(region => {
    globalThis.retryBatches = []
    const observer = new globalThis.MutationObserver(records => {
      const added = records.flatMap(record => Array.from(record.addedNodes, node => node.textContent))
      if (added.length) globalThis.retryBatches.push(added)
    })
    observer.observe(region, { childList: true })
  })
  return () => page.evaluate(() => globalThis.retryBatches)
}

module.exports = { emitSocket, installSocketFixture, observeRetryBatches, startServer }
