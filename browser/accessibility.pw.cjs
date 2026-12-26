const { test, expect } = require('@playwright/test')
const { emitSocket, installSocketFixture, startServer } = require('./fixtures.cjs')

let app

test.beforeEach(async ({ page }) => {
  app = await startServer()
  await installSocketFixture(page)
  await page.goto(app.url)
  await emitSocket(page, 0, 'open')
})

test.afterEach(async () => {
  await app.server.stop()
})

function contrast (left, right) {
  function luminance (rgb) {
    const channels = rgb.match(/\d+/g).map(Number).map(value => {
      const channel = value / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
  }
  const [lighter, darker] = [luminance(left), luminance(right)].sort((a, b) => b - a)
  return (lighter + 0.05) / (darker + 0.05)
}

test('keeps the composer boundary, focus ring and error border distinguishable', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  const colors = () => input.evaluate(element => {
    const inputStyle = globalThis.getComputedStyle(element)
    const panel = globalThis.getComputedStyle(element.closest('main')).backgroundColor
    return { border: inputStyle.borderTopColor, outline: inputStyle.outlineColor, field: inputStyle.backgroundColor, panel }
  })
  const resting = await colors()
  expect(contrast(resting.border, resting.panel)).toBeGreaterThanOrEqual(3)
  expect(contrast(resting.border, resting.field)).toBeGreaterThanOrEqual(3)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('region', { name: 'Chat messages' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(input).toBeFocused()
  const focused = await colors()
  expect(contrast(focused.outline, focused.panel)).toBeGreaterThanOrEqual(3)
  await input.fill('a'.repeat(16385))
  await expect(input).toHaveAttribute('aria-invalid', 'true')
  const invalid = await colors()
  expect(contrast(invalid.border, invalid.panel)).toBeGreaterThanOrEqual(3)
  await input.fill('Keyboard')
  await page.emulateMedia({ forcedColors: 'active' })
  await page.keyboard.press('Tab')
  const send = page.getByRole('button', { name: 'Send' })
  await expect(send).toBeFocused()
  await expect(send).toHaveCSS('outline-style', 'solid')
  await expect(send.locator('svg')).toHaveAttribute('aria-hidden', 'true')
  await expect(send.locator('use')).toHaveAttribute('href', '#send-icon')
  await send.press('Enter')
  await expect(input).toBeFocused()
})

test('sets text direction from content and emits one incoming-only live update', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  const announcements = page.locator('#echo-announcements')
  const transcript = page.getByRole('region', { name: 'Chat messages' })
  await expect(announcements).toHaveAttribute('aria-live', 'polite', { timeout: 1500 })
  await expect(transcript.locator('[aria-live], [role="log"], [role="status"]')).toHaveCount(0)
  for (const [message, dir] of [
    ['العربية 21! 👋', 'rtl'],
    ['שלום 42? 👋', 'rtl'],
    ['English (שלום)! 👋', 'ltr'],
    ['👋 42!', 'ltr']
  ]) {
    const previous = await announcements.textContent()
    await input.fill(message)
    await expect(input).toHaveCSS('direction', dir)
    await input.press('Enter')
    await expect(page.locator('.sent .message-bubble').last()).toHaveCSS('direction', dir)
    await expect(announcements).toHaveText(previous)
    await emitSocket(page, 0, 'message', message)
    await expect(page.locator('.received .message-bubble').last()).toHaveCSS('direction', dir)
    await expect(announcements.locator('bdi')).toHaveText([message])
  }
  await expect(page.locator('.received use').last()).toHaveAttribute('href', '#exchange-icon')
})

test('distinguishes retry controls for identical messages in keyboard order', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  for (let i = 0; i < 2; i++) {
    await input.fill('Same text')
    await input.press('Enter')
  }
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  const transcript = page.getByRole('region', { name: 'Chat messages' })
  await transcript.focus()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Retry message 1', exact: true })).toBeFocused({ timeout: 1200 })
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: 'Retry message 2', exact: true })).toBeFocused()
})

test('announces each terminal retry once independently of draft validation and rendering', async ({ page }) => {
  const announcements = page.locator('#retry-announcements')
  await expect(announcements).toHaveAttribute('aria-live', 'polite', { timeout: 1200 })
  await announcements.evaluate(region => {
    globalThis.retryNotices = []
    const observer = new globalThis.MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) globalThis.retryNotices.push(node.textContent)
      }
    })
    observer.observe(region, { childList: true })
  })
  const input = page.getByRole('textbox', { name: 'Message' })
  for (let i = 0; i < 2; i++) {
    await input.fill('Identical private text')
    await input.press('Enter')
  }
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await input.fill('a'.repeat(16385))
  await page.evaluate(() => { globalThis.loopbackSockets[1].throwOnSend = true })
  const firstRetry = page.getByRole('button', { name: 'Retry message 1', exact: true })
  const notices = () => page.evaluate(() => globalThis.retryNotices)
  await firstRetry.click()
  await expect.poll(notices).toHaveLength(1)
  await firstRetry.click()
  const failed = 'Retry failed for message 1. The message could not be sent.'
  await expect.poll(notices).toEqual([failed, failed])
  await expect(page.locator('#composer-error')).toContainText('16 KiB')
  await expect(input).toHaveValue('a'.repeat(16385))

  await page.evaluate(() => { globalThis.loopbackSockets[1].throwOnSend = false })
  await page.getByRole('button', { name: 'Retry message 2', exact: true }).click()
  await emitSocket(page, 1, 'message', 'Identical private text')
  const results = [failed, failed, 'Retry succeeded for message 2.']
  await expect.poll(notices).toEqual(results)
  await expect(page.locator('#echo-announcements')).toHaveText('Server: Identical private text')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.evaluate(() => {
    const socket = globalThis.loopbackSockets[1]
    for (let i = 0; i < 320; i++) socket.emit('message', 'Prune the old rows ' + i)
  })
  await expect(firstRetry).toHaveCount(0)
  await expect(page.locator('#messages > li')).toHaveCount(300)
  await expect.poll(notices).toEqual(results)
})
