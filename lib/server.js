const http = require('http')
const stat = require('node-static')
const log = require('./log')
const createWebSocketServer = require('./wss')

module.exports = function createServer ({ websocketPort = 8080, heartbeatInterval } = {}) {
  const files = new stat.Server('./www')
  const server = http.createServer((req, res) => {
    req.on('end', () => files.serve(req, res)).resume()
  })
  const wss = createWebSocketServer(websocketPort, heartbeatInterval)

  server.on('upgrade', (req, socket, head) => {
    log('server-upgrade', req.socket.remoteAddress)
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req)
    })
  })

  server.once('close', () => wss.stop())

  server.wss = wss
  server.stop = () => {
    const websocketClosed = wss.stop()
    const httpClosed = new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
    })
    return Promise.all([websocketClosed, httpClosed])
  }

  return server
}
