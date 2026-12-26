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
  ['/index.html', /html/],
  ['/index.js', /javascript/]
])('serves %s', async (path, type) => {
  await request(server).get(path).expect('Content-Type', type).expect(200)
})

test('returns headers without a response body for HEAD', async () => {
  const response = await request(server)
    .head('/index.js')
    .expect(200)
    .expect('Content-Type', /javascript/)
  expect(Number(response.headers['content-length'])).toBeGreaterThan(0)
  expect(response.text).toBeUndefined()
})

test('returns 404 for a missing file', async () => {
  await request(server).get('/missing.js').expect(404)
})

test('honors the static asset cache validator', async () => {
  const response = await request(server).get('/index.js').expect(200)
  expect(response.headers['cache-control']).toBe('max-age=3600')
  expect(response.headers.etag).toBeDefined()
  await request(server).get('/index.js').set('If-None-Match', response.headers.etag).expect(304)
})
