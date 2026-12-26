const { test, expect } = require('@playwright/test')
const { emitSocket, installSocketFixture, startServer } = require('./fixtures.cjs')

let app

test.beforeEach(async ({ page }) => {
  app = await startServer()
  await installSocketFixture(page)
})

test.afterEach(async () => {
  await app.server.stop()
})

for (const [width, height, compact] of [
  [320, 675, true],
  [390, 844, true],
  [680, 760, true],
  [681, 760, false],
  [844, 390, true],
  [1280, 800, false]
]) {
  test(`uses the appropriate diagnostics layout at ${width}×${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height })
    await page.goto(app.url)
    await emitSocket(page, 0, 'open')
    await expect(page.getByRole('status')).toHaveText('Connected')
    await expect(page.locator('#connection-details')).toHaveJSProperty('open', !compact, { timeout: 1500 })
    if (compact) {
      await expect(page.locator('#endpoint')).toBeHidden()
      const disclosure = page.getByText('Connection details', { exact: true })
      await disclosure.focus()
      await disclosure.press('Enter')
      await expect(page.locator('#endpoint')).toBeVisible()
      await disclosure.press('Space')
      await expect(page.locator('#endpoint')).toBeHidden()
    } else {
      await expect(page.locator('#endpoint')).toBeVisible()
      await expect(page.getByText('Connection details', { exact: true })).toBeHidden()
    }
    expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBe(width)
  })
}

test('preserves the compact disclosure preference across resize and connection loss', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(app.url)
  await emitSocket(page, 0, 'open')
  const disclosure = page.getByText('Connection details', { exact: true })
  await disclosure.click()
  await page.setViewportSize({ width: 1100, height: 800 })
  await expect(disclosure).toBeHidden()
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('#endpoint')).toBeVisible()
  await disclosure.click()
  await emitSocket(page, 0, 'close')
  await expect(page.getByRole('status')).toHaveText('Disconnected')
  await expect(page.getByRole('button', { name: 'Reconnect' })).toBeVisible()
  await expect(page.locator('#endpoint')).toBeHidden()
  await page.setViewportSize({ width: 1100, height: 800 })
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('#endpoint')).toBeHidden()
})

for (const [axis, compactSize, desktopSize] of [
  ['width', { width: 680, height: 760 }, { width: 681, height: 760 }],
  ['height', { width: 900, height: 560 }, { width: 900, height: 561 }]
]) {
  test(`retains focus crossing the compact ${axis} breakpoint in both directions`, async ({ page }) => {
    await page.setViewportSize(compactSize)
    await page.goto(app.url)
    await emitSocket(page, 0, 'open')
    const summary = page.getByText('Connection details', { exact: true })
    await summary.focus()
    await summary.press('Enter')
    await expect(page.locator('#endpoint')).toBeVisible()
    const transcript = page.getByRole('region', { name: 'Chat messages' })
    await page.evaluate(() => {
      const socket = globalThis.loopbackSockets[0]
      for (let i = 0; i < 45; i++) socket.emit('message', 'A short row')
    })
    await expect(transcript.locator('.message')).toHaveCount(45)
    await transcript.evaluate(region => { region.scrollTop = 100 })
    await page.setViewportSize(desktopSize)
    await expect(summary).toBeHidden()
    await expect(transcript).toBeFocused({ timeout: 1200 })
    expect(await transcript.evaluate(region => region.scrollTop)).toBe(100)

    const input = page.getByRole('textbox', { name: 'Message' })
    await input.focus()
    await page.setViewportSize(compactSize)
    await expect(summary).toBeVisible()
    await expect(page.locator('#endpoint')).toBeVisible()
    await expect(input).toBeFocused()
    await transcript.focus()
    await page.setViewportSize(desktopSize)
    await expect(summary).toBeHidden()
    await expect(transcript).toBeFocused()
  })
}

test('keeps the composer reachable when the visible viewport shrinks', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(app.url)
  await emitSocket(page, 0, 'open')
  const input = page.getByRole('textbox', { name: 'Message' })
  const send = page.getByRole('button', { name: 'Send' })
  const text = 'a'.repeat(200) + ' café'
  await input.fill(text)
  await input.press('Enter')
  await emitSocket(page, 0, 'message', text)
  await page.setViewportSize({ width: 390, height: 340 })
  await expect(input).toBeFocused()
  await expect(input).toBeInViewport({ ratio: 0.9 })
  await expect(send).toBeInViewport({ ratio: 0.9 })
  expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBe(390)
  await expect(page.getByRole('region', { name: 'Chat messages' })).toBeInViewport()
  await input.fill('one more')
  await input.press('Enter')
  await emitSocket(page, 0, 'message', 'one more')
  await expect(page.locator('.received .message-bubble').last()).toBeInViewport()
})

test('supports 200% text and a 200% desktop zoom-equivalent layout width', async ({ page }) => {
  await page.setViewportSize({ width: 640, height: 390 })
  await page.goto(app.url)
  await emitSocket(page, 0, 'open')
  await expect(page.locator('#endpoint')).toBeHidden({ timeout: 1500 })
  await page.addStyleTag({ content: ':root { font-size: 200%; }' })
  await expect(page.locator('html')).toHaveCSS('font-size', '32px')
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.scrollIntoViewIfNeeded()
  await expect(input).toBeInViewport()
  expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBe(640)
  await input.fill('With larger text')
  await input.press('Enter')
  await emitSocket(page, 0, 'message', 'With larger text')
  await expect(page.locator('.received .message-bubble')).toHaveText('With larger text')
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 490 })
    expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBe(width)
  }
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).scrollIntoViewIfNeeded()
  expect(await page.evaluate(() => globalThis.document.documentElement.scrollWidth)).toBe(320)
})

test('fits the visual viewport with an offset and restores layout after zoom and rotation', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(() => {
    const viewport = new globalThis.EventTarget()
    Object.assign(viewport, { height: 844, offsetTop: 0, scale: 1 })
    Object.defineProperty(globalThis, 'visualViewport', { value: viewport })
  })
  const viewport = (height, offsetTop, scale = 1, type = 'resize') => page.evaluate(settings => {
    const { type, ...dimensions } = settings
    Object.assign(globalThis.visualViewport, dimensions)
    globalThis.visualViewport.dispatchEvent(new globalThis.Event(type))
  }, { height, offsetTop, scale, type })
  await page.goto(app.url)
  await emitSocket(page, 0, 'open')
  const appPanel = page.locator('.app')
  const toggle = page.getByText('Connection details', { exact: true })
  await toggle.click()
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.fill('during resize')
  await viewport(360, 95)
  expect(await page.evaluate(() => globalThis.document.documentElement.clientHeight)).toBe(844)
  await expect(appPanel).toHaveCSS('top', '95px', { timeout: 1200 })
  const assertComposerFits = async (top, bottom) => {
    await input.scrollIntoViewIfNeeded()
    for (const control of [input, page.getByRole('button', { name: 'Send' })]) {
      const rect = await control.boundingBox()
      expect(rect.y).toBeGreaterThanOrEqual(top)
      expect(rect.y + rect.height).toBeLessThanOrEqual(bottom)
    }
  }
  await assertComposerFits(95, 455)
  await input.press('Enter')
  await emitSocket(page, 0, 'message', 'during resize')
  await expect(page.locator('.received .message-bubble')).toBeInViewport()
  await viewport(360, 110, 1, 'scroll')
  await expect(appPanel).toHaveCSS('top', '110px')
  await viewport(230, 120, 2)
  await expect(appPanel).not.toHaveAttribute('data-keyboard')
  await page.setViewportSize({ width: 844, height: 390 })
  await viewport(245, 40)
  await assertComposerFits(40, 285)
  await viewport(390, 0)
  await expect(appPanel).not.toHaveAttribute('data-keyboard')
  await page.setViewportSize({ width: 390, height: 844 })
  await viewport(844, 0)
  await expect(page.locator('#endpoint')).toBeVisible()
})
