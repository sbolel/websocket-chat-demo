const { test, expect } = require('@playwright/test')
const { URL } = require('node:url')
const { startServer } = require('./fixtures.cjs')

const legacyDocument = '<title>WebSocket</title><link rel="icon" href="data:,"><form><input name="q"><button>Submit</button></form><script src="/index.js"></script>'
const staleScript = 'globalThis.legacyScriptLoaded = true'
let server
let url
let legacyAssets
let requests

test.beforeEach(async () => {
  legacyAssets = {}
  requests = new Map()
  const app = await startServer({
    override (request, response) {
      requests.set(request.url, (requests.get(request.url) || 0) + 1)
      const asset = legacyAssets[request.url]
      if (!asset) return false
      response.writeHead(200, {
        'Content-Type': asset.type,
        'Cache-Control': asset.cacheControl || 'max-age=3600'
      })
      response.end(asset.body)
      return true
    }
  })
  server = app.server
  url = app.url
})

test.afterEach(async () => {
  await server.stop()
})

async function expectLoopback (page) {
  await expect(page).toHaveTitle('Loopback · WebSocket Chat')
  await expect(page.getByRole('heading', { name: 'Echo chat' })).toBeVisible()
  await expect(page.getByRole('main')).toHaveCSS('display', 'grid')
  await expect(page.getByRole('status')).toHaveText('Connected')
  await page.getByRole('textbox', { name: 'Message' }).fill('Hello, café! 👋')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(page.locator('.received .message-bubble')).toHaveText('Hello, café! 👋')
}

function collectErrors (page) {
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text())
  })
  return errors
}

test('cold document loads styled controls and echoes in independent tabs', async ({ page, context }) => {
  const errors = collectErrors(page)
  await page.goto(url)
  const secondTab = await context.newPage()
  await secondTab.goto(url)
  await expectLoopback(page)
  await expect(secondTab.getByText('No messages yet')).toBeVisible()
  await expect(secondTab.locator('#received-count')).toHaveText('0')
  await expectLoopback(secondTab)
  await expect(page.locator('#received-count')).toHaveText('1')
  expect(errors).toEqual([])
})

test('a warm legacy script cache cannot initialize a fresh Loopback document', async ({ page }) => {
  const errors = collectErrors(page)
  legacyAssets['/'] = { type: 'text/html', body: legacyDocument }
  legacyAssets['/index.js'] = { type: 'text/javascript', body: staleScript }
  await page.goto(url)
  expect(await page.evaluate(() => globalThis.legacyScriptLoaded)).toBe(true)
  legacyAssets = {}
  await page.goto(new URL('index.html', url).href)
  expect(await page.evaluate(async () => (await globalThis.fetch('/index.js')).text())).toBe(staleScript)
  expect(await page.evaluate(() => globalThis.legacyScriptLoaded)).toBeUndefined()
  await expectLoopback(page)
  expect(errors).toEqual([])
})

test('cached legacy HTML with a revalidated script reloads once into Loopback', async ({ page, context }) => {
  legacyAssets['/'] = { type: 'text/html', body: legacyDocument }
  legacyAssets['/index.js'] = { type: 'text/javascript', body: staleScript, cacheControl: 'no-cache' }
  await page.goto(url)
  expect(await page.evaluate(() => globalThis.legacyScriptLoaded)).toBe(true)
  legacyAssets = {}

  const cachedTab = await context.newPage()
  const errors = collectErrors(cachedTab)
  await cachedTab.goto(url, { waitUntil: 'commit' })
  await expect(cachedTab).toHaveURL(new URL('?loopback=1', url).href)
  await expectLoopback(cachedTab)
  expect(requests.get('/')).toBe(1)
  expect(requests.get('/index.js')).toBe(2)
  expect(requests.get('/?loopback=1')).toBe(1)
  expect(errors).toEqual([])
})

test('legacy transition stops even if the refresh still receives old HTML', async ({ page }) => {
  legacyAssets['/'] = { type: 'text/html', body: legacyDocument }
  legacyAssets['/?loopback=1'] = { type: 'text/html', body: legacyDocument, cacheControl: 'no-cache' }
  await page.goto(url, { waitUntil: 'commit' })
  await expect(page).toHaveURL(new URL('?loopback=1', url).href)
  await page.waitForLoadState()
  await expect(page).toHaveTitle('WebSocket')
  expect(requests.get('/?loopback=1')).toBe(1)
  await expect(page.getByRole('link', { name: 'Open Loopback' })).toBeVisible({ timeout: 1200 })
})

test('a pre-existing migration marker protects the stale form and preserves the URL', async ({ page }) => {
  const address = '/?mode=demo&loopback=1'
  legacyAssets[address] = { type: 'text/html', body: legacyDocument }
  const original = new URL(address + '#notes', url).href
  await page.goto(original)
  const input = page.locator('form input')
  const submit = page.locator('form button')
  await expect(input).toBeDisabled({ timeout: 1200 })
  await expect(submit).toBeDisabled()
  const requestsBefore = [...requests]
  await input.evaluate(element => {
    element.value = 'private sample text'
    element.form.requestSubmit()
  })
  await page.keyboard.press('Enter')
  await submit.evaluate(button => button.click())
  await expect(page).toHaveURL(original)
  expect([...requests]).toEqual(requestsBefore)
  const link = page.getByRole('link', { name: 'Open Loopback' })
  await expect(link).toHaveAttribute('href', new URL('/index.html?mode=demo&loopback=1#notes', url).href)
  await link.click()
  await expectLoopback(page)
})
