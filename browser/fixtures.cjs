const { once } = require('node:events')
const createServer = require('../lib/server')

async function startServer ({ port = 0, override } = {}) {
  const server = createServer({ websocketPort: 0 })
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

module.exports = { startServer }
