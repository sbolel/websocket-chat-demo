const http = require('http')
const { join } = require('path')
const serve = require('serve-handler')
const log = require('./log')
const createWebSocketServer = require('./wss')

module.exports = function createServer ({ websocketPort = 8080, heartbeatInterval, forceHttpShutdown = false } = {}) {
  const staticFiles = {
    public: join(__dirname, '..', 'www'),
    cleanUrls: false,
    directoryListing: false,
    etag: true,
    rewrites: [{ source: '/', destination: '/index.html' }],
    headers: [{ source: '**/*', headers: [{ key: 'Cache-Control', value: 'no-cache' }] }]
  }
  const server = http.createServer(async (req, res) => {
    try {
      await serve(req, res, staticFiles)
    } catch (error) {
      log.error('static-file', error)
      if (res.headersSent) return res.destroy()
      res.statusCode = 500
      res.end()
    }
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
  let closing
  server.stop = () => {
    if (!closing) {
      const websocketClosed = wss.stop()
      const httpClosed = new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve())
        // Test fixtures can opt out of draining HTTP connections: a browser
        // preconnect may not have sent a request when teardown starts.
        if (forceHttpShutdown) server.closeAllConnections()
      })
      closing = Promise.all([websocketClosed, httpClosed])
    }
    return closing
  }

  return server
}
