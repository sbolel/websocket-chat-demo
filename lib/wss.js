const WebSocket = require('ws')
const log = require('./log')

module.exports = function createWebSocketServer (port, heartbeatInterval = 30000) {
  const wss = new WebSocket.WebSocketServer({ port })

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
      log('message', data.toString())
      ws.send(data, { binary: isBinary })
    })

    ws.on('pong', () => {
      ws.isAlive = true
    })

    ws.on('close', (code, reason) => {
      log('ws-close', `${code}: ${reason.toString()}`)
    })

    ws.on('error', (error) => log.error('ws-error', error))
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
    log.error('wss-error', error)
    wss.stop()
  })

  return wss
}
