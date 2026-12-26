const WebSocket = require('ws')
const log = require('./log')

const maxPayload = 1024 * 1024

function logSocketError (event, error) {
  log.error(event, error.code || 'UNKNOWN')
}

module.exports = function createWebSocketServer (port, heartbeatInterval = 30000) {
  const wss = new WebSocket.WebSocketServer({ port, maxPayload })

  const interval = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate()
        continue
      }
      ws.isAlive = false
      ws.ping()
    }
  }, heartbeatInterval)

  wss.on('connection', (ws, req) => {
    log.debug('wss-connection', req.socket.remoteAddress)
    ws.isAlive = true

    ws.on('message', (data, isBinary) => {
      log('ws-message', `${isBinary ? 'binary' : 'text'} ${data.length} bytes`)
      ws.send(data, { binary: isBinary })
    })

    ws.on('pong', () => {
      ws.isAlive = true
    })

    ws.on('close', code => {
      log('ws-close', String(code))
    })

    ws.on('error', error => logSocketError('ws-error', error))
  })

  let closing
  wss.stop = () => {
    if (!closing) {
      for (const ws of wss.clients) ws.terminate()
      closing = new Promise(resolve => wss.close(resolve))
    }
    return closing
  }

  wss.once('close', () => clearInterval(interval))
  wss.on('error', (error) => {
    logSocketError('wss-error', error)
    wss.stop()
  })

  return wss
}
