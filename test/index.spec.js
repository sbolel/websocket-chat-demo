/* eslint-env jest */
const { once } = require('events')
const request = require('supertest')
const createServer = require('../lib/server')

let server

beforeEach(async () => {
  server = createServer({ websocketPort: 0 })
  await once(server.listen(0), 'listening')
})

afterEach(async () => {
  await server.stop()
})

test.each([
  ['/', /html/],
  ['/index.js', /javascript/]
])('serves %s', async (path, type) => {
  await request(server).get(path).expect('Content-Type', type).expect(200)
})
