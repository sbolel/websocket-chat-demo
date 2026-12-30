const { once } = require('node:events')
const http = require('node:http')
const net = require('node:net')
const { setImmediate, setTimeout } = require('node:timers/promises')
const WebSocket = require('ws')
const createServer = require('../lib/server')

async function startServer (options) {
  const server = createServer({ websocketPort: 0, ...options })
  await Promise.all([
    once(server.wss, 'listening'),
    once(server.listen(0, '127.0.0.1'), 'listening')
  ])
  return server
}

async function connectTcp (server) {
  const accepted = once(server, 'connection')
  const socket = net.connect(server.address().port, '127.0.0.1')
  const [[peer]] = await Promise.all([accepted, once(socket, 'connect')])
  return { socket, peer }
}

test('force HTTP shutdown closes preconnected and partial-request sockets and WebSocket peers', async () => {
  const server = await startServer({ forceHttpShutdown: true })
  const tcpClients = []
  const wsClients = []
  let closing
  try {
    for (const port of [server.address().port, server.wss.address().port]) {
      const client = new WebSocket(`ws://127.0.0.1:${port}`)
      wsClients.push(client)
      await once(client, 'open')
    }

    const { socket: preconnected } = await connectTcp(server)
    tcpClients.push(preconnected)
    const { socket: partial, peer } = await connectTcp(server)
    tcpClients.push(partial)
    const data = once(peer, 'data')
    partial.write('GET / HTTP/1.1\r\nHost: localhost\r\n')
    await data

    const clientsClosed = Promise.all([...tcpClients, ...wsClients].map(client => once(client, 'close')))
    closing = server.stop()
    expect(server.stop()).toBe(closing)
    expect(server.listening).toBe(false)
    expect(await Promise.race([
      Promise.all([closing, clientsClosed]).then(() => 'closed'),
      setTimeout(1000, 'pending', { ref: false })
    ])).toBe('closed')
    expect(server.wss.address()).toBeNull()
    expect(server.stop()).toBe(closing)
  } finally {
    for (const client of tcpClients) client.destroy()
    for (const client of wsClients) client.terminate()
    await (closing || server.stop())
  }
})

test('default shutdown drains an in-progress HTTP response before resolving', async () => {
  const server = await startServer()
  let response
  let closing
  let request
  try {
    server.removeAllListeners('request')
    server.on('request', (_, res) => {
      response = res
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.write('first ')
    })
    request = http.get({ host: '127.0.0.1', port: server.address().port, agent: false })
    const [incoming] = await once(request, 'response')
    const body = []
    incoming.on('data', chunk => body.push(chunk))
    const ended = once(incoming, 'end')

    let stopped = false
    closing = server.stop()
    closing.then(() => { stopped = true })
    expect(server.stop()).toBe(closing)
    expect(server.listening).toBe(false)
    await setImmediate()
    expect(stopped).toBe(false)

    response.end('second')
    await ended
    await closing
    expect(Buffer.concat(body).toString()).toBe('first second')
    expect(server.wss.address()).toBeNull()
  } finally {
    response?.end()
    request?.destroy()
    await (closing || server.stop())
  }
})
