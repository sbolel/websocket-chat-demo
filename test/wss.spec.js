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

test.each([
  ['the HTTP upgrade listener', () => server.address().port],
  ['the direct WebSocket listener', () => server.wss.address().port]
])('enforces the same payload ceiling on %s without altering valid binary frames', async (_, getPort) => {
  const client = new WebSocket(`ws://127.0.0.1:${getPort()}`)
  await once(client, 'open')
  try {
    const payload = Buffer.alloc(1024 * 1024, 0xa5)
    const echoed = once(client, 'message')
    client.send(payload)
    const [reply, isBinary] = await echoed
    expect(isBinary).toBe(true)
    expect(reply.equals(payload)).toBe(true)

    const closed = once(client, 'close')
    client.send(Buffer.alloc(payload.length + 1))
    const [code] = await closed
    expect(code).toBe(1009)
  } finally {
    client.terminate()
  }
})

test('logs frame size and close and error codes without data or reason text', async () => {
  const normal = jest.spyOn(console, 'log').mockImplementation(() => {})
  const errors = jest.spyOn(console, 'error').mockImplementation(() => {})
  const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
  let tooLarge
  try {
    const [[peer]] = await Promise.all([once(server.wss, 'connection'), once(client, 'open')])
    for (const data of ['privacy-sample café', Buffer.from('binary-sample')]) {
      const echoed = once(client, 'message')
      client.send(data)
      await echoed
    }
    const closed = once(peer, 'close')
    client.close(1000, 'reason-sample')
    await closed

    tooLarge = new WebSocket(`ws://127.0.0.1:${server.address().port}`)
    await once(tooLarge, 'open')
    const rejected = once(tooLarge, 'close')
    tooLarge.send(Buffer.alloc(1024 * 1024 + 1, 'oversize-sample'))
    await rejected

    const records = normal.mock.calls.flat().join('\n')
    expect(records).toContain('text 20 bytes')
    expect(records).toContain('binary 13 bytes')
    expect(records).toMatch(/ws-close\s+:\s+1000/)
    expect(errors.mock.calls.flat().join('\n')).toContain('WS_ERR_UNSUPPORTED_MESSAGE_LENGTH')
    expect(records + errors.mock.calls.flat().join('\n')).not.toMatch(/privacy-sample|binary-sample|reason-sample|oversize-sample/)
  } finally {
    client.terminate()
    tooLarge?.terminate()
    normal.mockRestore()
    errors.mockRestore()
  }
})
