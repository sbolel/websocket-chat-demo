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
  ['/index.js', /javascript/],
  ['/loopback.js', /javascript/],
  ['/styles.css', /css/]
])('serves %s', async (path, type) => {
  await request(server).get(path).expect('Content-Type', type).expect(200)
})

test('returns headers without a response body for HEAD', async () => {
  const response = await request(server)
    .head('/loopback.js')
    .expect(200)
    .expect('Content-Type', /javascript/)
  expect(Number(response.headers['content-length'])).toBeGreaterThan(0)
  expect(response.text).toBeUndefined()
})

test('returns 404 for a missing file', async () => {
  await request(server).get('/missing.js').expect(404)
})

test.each(['/', '/index.html', '/index.js', '/loopback.js', '/styles.css'])(
  'revalidates %s and honors its cache validator',
  async path => {
    const response = await request(server).get(path).expect(200).expect('Cache-Control', 'no-cache')
    expect(response.headers.etag).toBeDefined()
    await request(server).get(path).set('If-None-Match', response.headers.etag).expect(304)
  }
)

test.each(['/chat.mjs', '/connection.mjs', '/delivery.mjs', '/transcript.mjs'])(
  'serves browser module %s with JavaScript MIME and revalidation',
  async path => {
    const response = await request(server).get(path).expect(200)
      .expect('Content-Type', /javascript/)
      .expect('Cache-Control', 'no-cache')
    expect(response.headers.etag).toBeDefined()
    await request(server).head(path).expect(200).expect('Content-Type', /javascript/)
    await request(server).get(path).set('If-None-Match', response.headers.etag).expect(304)
  }
)
