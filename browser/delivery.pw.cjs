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

test('keeps an old identical attempt unconfirmed across reconnect and explicit retry', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  const delivery = page.locator('.sent .delivery-label')
  await input.fill('Hello')
  await input.press('Enter')
  await expect(delivery).toHaveText(['Pending'], { timeout: 1500 })
  await emitSocket(page, 0, 'close')
  await expect(delivery).toHaveText(['Unconfirmed'])
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await input.fill('Hello')
  await page.getByRole('button', { name: 'Send' }).click()
  await emitSocket(page, 0, 'message', 'Hello')
  await expect(delivery).toHaveText(['Unconfirmed', 'Pending'])
  await emitSocket(page, 1, 'message', 'Hello')
  await expect(delivery).toHaveText(['Unconfirmed', 'Echoed'])
  await expect(page.locator('#sent-count')).toHaveText('2')
  await expect(page.locator('#received-count')).toHaveText('1')

  await input.fill('unrelated draft')
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(input).toHaveValue('unrelated draft')
  await emitSocket(page, 1, 'message', 'Hello')
  await expect(delivery).toHaveText(['Unconfirmed', 'Echoed', 'Echoed'])
  await expect(page.locator('#sent-count')).toHaveText('3')
  await expect(page.locator('#received-count')).toHaveText('2')
})

test('matches repeated payloads in order and preserves meaningful whitespace and Unicode', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  const text = '  café <strong>👋</strong>  '
  const send = page.getByRole('button', { name: 'Send' })
  await input.fill('   ')
  await expect(send).toBeDisabled({ timeout: 1500 })
  await input.press('Enter')
  for (let i = 0; i < 2; i++) {
    await input.fill(text)
    await input.press('Enter')
  }
  expect(await page.evaluate(() => globalThis.loopbackSockets[0].sent)).toEqual([text, text])
  await emitSocket(page, 0, 'message', text)
  await expect(page.locator('.delivery-label:visible')).toHaveText(['Echoed', 'Pending'])
  await emitSocket(page, 0, 'message', text)
  await expect(page.locator('.delivery-label:visible')).toHaveText(['Echoed', 'Echoed'])
  expect(await page.locator('.message-bubble').allTextContents()).toEqual([text, text, text, text])
  await expect(page.locator('.message-bubble strong')).toHaveCount(0)
})

test('accepts clipboard text without trimming it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.url })
  const text = '  pasted café 👋  '
  await page.evaluate(value => globalThis.navigator.clipboard.writeText(value), text)
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.focus()
  await input.press('ControlOrMeta+V')
  await expect(input).toHaveValue(text)
  await input.press('Enter')
  expect(await page.evaluate(() => globalThis.loopbackSockets[0].sent)).toEqual([text])
})

test('preserves a draft on a send exception and refuses a mismatched confirmation', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  await page.evaluate(() => { globalThis.loopbackSockets[0].throwOnSend = true })
  await input.fill('keep my draft')
  await input.press('Enter')
  await expect(input).toHaveValue('keep my draft', { timeout: 1500 })
  await expect(page.locator('#sent-count')).toHaveText('0')
  await page.evaluate(() => { globalThis.loopbackSockets[0].throwOnSend = false })
  await input.press('Enter')
  await emitSocket(page, 0, 'message', 'unexpected text')
  await expect(page.locator('.sent .delivery-label')).toHaveText('Unconfirmed')
  await expect(page.locator('.received .message-bubble')).toHaveText('unexpected text')
  await expect(page.getByRole('status')).toHaveText('Disconnected')
})

test('restores keyboard focus to Reconnect when a message Retry becomes disabled', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  const reconnect = page.getByRole('button', { name: 'Reconnect' })
  await input.fill('retry target')
  await input.press('Enter')
  await emitSocket(page, 0, 'close')
  await reconnect.click()
  await emitSocket(page, 1, 'open')
  await page.getByRole('button', { name: 'Retry' }).focus()
  await emitSocket(page, 1, 'close')
  await expect(reconnect).toBeFocused({ timeout: 1500 })
})

test('keeps numeric totals beyond a thousand', async ({ page }) => {
  await page.evaluate(() => {
    const doc = globalThis.document
    const input = doc.getElementById('message')
    const form = doc.getElementById('composer')
    const socket = globalThis.loopbackSockets[0]
    for (let i = 0; i < 1001; i++) {
      input.value = 'Round trip ' + i
      input.dispatchEvent(new globalThis.Event('input', { bubbles: true }))
      form.requestSubmit()
      socket.emit('message', 'Round trip ' + i)
    }
  })
  await expect(page.locator('#sent-count')).toHaveText('1,001', { timeout: 1500 })
  await expect(page.locator('#received-count')).toHaveText('1,001')
})
