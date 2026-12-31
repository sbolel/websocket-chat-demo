const { test, expect } = require('@playwright/test')
const { once } = require('node:events')
const { createServer } = require('node:http')
const { resolve } = require('node:path')
const serve = require('serve-handler')
const { installSocketFixture } = require('./fixtures.cjs')

// Exercise the staged files on a plain static host, without the Node app or its upgrade handler.
let server
let url
test.beforeAll(async () => {
  const files = { public: resolve('dist'), cleanUrls: true, directoryListing: false }
  server = createServer((req, res) => serve(req, res, files))
  await once(server.listen(0, '127.0.0.1'), 'listening')
  url = 'http://127.0.0.1:' + server.address().port + '/websocket-chat-demo/'
})

test.afterAll(async () => {
  // Chromium may have opened a connection without sending a request.
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
    server.closeAllConnections()
  })
})

async function openDemo (page) {
  await page.goto(url)
  await expect(page.locator('#message')).toBeEnabled()
}

async function send (page, text) {
  await page.locator('#message').fill(text)
  await page.locator('#message').press('Enter')
}

test('Pages loads a dedicated worker under the project path and keeps chat text in its tab', async ({ page, context }) => {
  const requests = []
  const sockets = []
  context.on('request', request => requests.push(request.url()))
  page.on('websocket', socket => sockets.push(socket.url()))
  await installSocketFixture(page)
  await openDemo(page)
  const second = await context.newPage()
  await openDemo(second)
  expect(page.workers().map(worker => worker.url())).toEqual([url + 'echo-worker.mjs'])
  await expect(page.locator('#simulation-notice')).toContainText(/Web Worker/i)
  await expect(page.locator('#simulation-notice')).toContainText(/WebSocket/i)
  await expect(page.locator('#connection-label')).toHaveText('Ready')
  expect(requests.every(request => request.startsWith(url))).toBe(true)
  requests.length = 0
  const text = '  Hello <em>café</em> 👋  '
  await send(page, text)
  await expect(page.locator('.sent .delivery-label')).toHaveText('Echoed')
  expect(await page.locator('.received .message-bubble').textContent()).toBe(text)
  await expect(page.locator('.received .message-author')).toHaveText(/local echo/i)
  await expect(page.locator('#echo-announcements')).toContainText(/local echo/i)
  await expect(second.locator('#received-count')).toHaveText('0')
  expect(await page.evaluate(() => globalThis.loopbackSockets.length)).toBe(0)
  expect(sockets).toEqual([])
  expect(requests).toEqual([])
})

test('changing delay cannot reorder outstanding echoes, including identical text', async ({ page }) => {
  await openDemo(page)
  const preset = page.locator('#simulation-preset')
  await expect(preset).toHaveValue('Normal')
  await preset.selectOption('Slow')
  await send(page, 'first')
  await preset.selectOption('Instant')
  await send(page, 'next')
  await send(page, 'next')
  await expect(page.locator('.received .message-bubble')).toHaveText(['first', 'next', 'next'])
  await expect(page.locator('.sent .delivery-label')).toHaveText(['Echoed', 'Echoed', 'Echoed'])
  await preset.selectOption('Unstable')
  await expect(page.locator('#simulation-stall-chance')).toHaveValue('15')
  await expect(page.locator('#simulation-disconnect-chance')).toHaveValue('10')
  await page.reload()
  await expect(preset).toHaveValue('Normal')
  await expect(page.locator('#received-count')).toHaveText('0')
})

test('a stalled echo holds later sends until timeout and only explicit retry sends again', async ({ page }) => {
  // Keep the page and the dedicated worker on the same clock through reconnect.
  await openDemo(page)
  await page.locator('#simulation-stall-next').click()
  await send(page, 'same')
  await send(page, 'same')
  await page.locator('#message').fill('unsent draft')
  const labels = page.locator('.sent .delivery-label')
  await expect(labels).toHaveText(['Pending', 'Pending'])
  await expect(page.locator('#connection-status')).toHaveAttribute('data-state', 'stalled')
  await expect(labels).toHaveText(['Unconfirmed', 'Unconfirmed'], { timeout: 20000 })
  await page.locator('#reconnect').click()
  await expect(page.locator('#message')).toBeEnabled()
  await expect(page.locator('#received-count')).toHaveText('0')
  await page.locator('.sent').first().getByRole('button', { name: /Retry/ }).click()
  await expect(labels).toHaveText(['Unconfirmed', 'Unconfirmed', 'Echoed'])
  await expect(page.locator('#message')).toHaveValue('unsent draft')
  await expect(page.locator('#received-count')).toHaveText('1')
})

test('forced faults, manual disconnect and Offline preserve the draft through recovery', async ({ page }) => {
  await openDemo(page)
  const preset = page.locator('#simulation-preset')
  await page.locator('#simulation-disconnect-chance').press('End')
  await send(page, 'disconnect')
  await expect(page.locator('.delivery-label:visible')).toHaveText('Unconfirmed')
  await page.locator('#simulation-reset').click()
  await expect(preset).toHaveValue('Normal')
  await page.locator('#reconnect').click()
  await page.locator('#message').fill('draft')
  await page.locator('#simulation-disconnect').click()
  await expect(page.locator('#message')).toBeDisabled()
  await page.locator('#reconnect').click()
  await expect(page.locator('#message')).toBeEnabled()
  await preset.selectOption('Offline')
  await expect(page.locator('#message')).toBeDisabled()
  await expect(page.locator('#reconnect')).toBeDisabled()
  await preset.selectOption('Instant')
  await page.locator('#reconnect').click()
  await expect(page.locator('#message')).toBeEnabled()
  await expect(page.locator('#message')).toHaveValue('draft')
  await expect(page.locator('#received-count')).toHaveText('0')
})

test('custom probabilities stay within 100% and a worker can run without WebSocket support', async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(globalThis, 'WebSocket'))
  await openDemo(page)
  const stall = page.locator('#simulation-stall-chance')
  const disconnect = page.locator('#simulation-disconnect-chance')
  await disconnect.press('End')
  await stall.press('End')
  await expect(disconnect).toHaveValue('0')
  await expect(page.locator('#simulation-preset')).toHaveValue('Custom')
  await send(page, 'held')
  await expect(page.locator('#composer-hint')).toContainText(/randomly stalled/)
  await page.locator('#simulation-disconnect').click()
  await expect(page.locator('#reconnect')).toBeFocused()
  await page.locator('#reconnect').press('Enter')
  await expect(page.locator('#message')).toBeEnabled()
  await expect(stall).toHaveValue('100')
  await page.locator('#simulation-reset').click()
  await send(page, 'fresh')
  await expect(page.locator('.received .message-bubble')).toHaveText(['fresh'])
})

test('Pages shows the notice and keeps the composer disabled if a module cannot load', async ({ page }) => {
  await page.route('**/simulation.mjs', route => route.fulfill({ status: 503 }))
  await page.goto(url)
  await expect(page.locator('#simulation-notice')).toBeVisible()
  await expect(page.locator('#connection-label')).toHaveText('Browser simulation could not load')
  await expect(page.locator('#message')).toBeDisabled()
})

test('missing worker fails visibly without routing chat through a socket', async ({ page }) => {
  await installSocketFixture(page)
  await page.route('**/echo-worker.mjs', route => route.abort(), { times: 1 })
  await page.goto(url)
  await expect(page.locator('#reconnect')).toBeVisible()
  await expect(page.locator('#message')).toBeDisabled()
  expect(await page.evaluate(() => globalThis.loopbackSockets.length)).toBe(0)
  await page.locator('#reconnect').click()
  await expect(page.locator('#message')).toBeEnabled()
  await send(page, 'recovered')
  await expect(page.locator('.received .message-bubble')).toHaveText('recovered')
})

test('simulation notice and controls remain accessible with compact details and larger text', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 675 })
  await openDemo(page)
  const summary = page.locator('#connection-toggle')
  const notice = page.locator('#simulation-notice')
  const preset = page.locator('#simulation-preset')
  await expect(notice).toBeInViewport()
  await expect(preset).toBeHidden()
  await summary.press('Enter')
  await expect(preset).toBeVisible()
  await expect(preset).toHaveAccessibleName(/preset|network/i)
  await expect(page.locator('#simulation-jitter')).toHaveAccessibleName(/jitter/i)
  await summary.press('Space')
  await expect(preset).toBeHidden()
  await page.setViewportSize({ width: 390, height: 340 })
  await expect(page.locator('#message')).toBeInViewport()
  await page.evaluate(() => { globalThis.document.documentElement.style.fontSize = '200%' })
  await page.setViewportSize({ width: 320, height: 490 })
  await summary.click()
  await expect(preset).toBeVisible()
  expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBe(320)
  await page.locator('#message').scrollIntoViewIfNeeded()
  await expect(page.locator('#message')).toBeInViewport()
})
