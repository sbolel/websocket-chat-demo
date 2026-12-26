/* eslint-env jest */
const { once } = require('events')
const WebSocket = require('ws')
const createServer = require('../lib/server')

let server

beforeEach(async () => {
  server = createServer({ websocketPort: 0, heartbeatInterval: 50 })
  await Promise.all([
    once(server.wss, 'listening'),
    once(server.listen(0), 'listening')
  ])
})

afterEach(async () => {
  if (server.listening) await server.stop()
})

test.each([
  ['the HTTP upgrade listener', () => server.address().port],
  ['the direct WebSocket listener', () => server.wss.address().port]
])('echoes text and binary frames through %s', async (_, getPort) => {
  const client = new WebSocket(`ws://127.0.0.1:${getPort()}`)
  await once(client, 'open')

  // The browser-style event reports text as a string and binary as bytes on ws 7 and 8.
  const echo = (data) => new Promise(resolve => {
    client.addEventListener('message', (event) => resolve(event.data), { once: true })
    client.send(data)
  })

  await expect(echo('Hello, café!')).resolves.toBe('Hello, café!')
  const bytes = Buffer.from([0, 255, 1])
  await expect(echo(bytes)).resolves.toEqual(bytes)

  const closed = once(client, 'close')
  client.close()
  await closed
})

test('keeps a responsive client alive and closes it on shutdown', async () => {
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  await once(client, 'open')
  await once(client, 'ping')
  await once(client, 'ping')

  const closed = once(client, 'close')
  await server.stop()
  await closed

  expect(server.listening).toBe(false)
  expect(server.wss.address()).toBeNull()
})
