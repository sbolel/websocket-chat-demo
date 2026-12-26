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

test('measures exact UTF-8 bytes, preserving the draft one byte over', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  const max = 'é'.repeat(8192)
  await input.fill(max + 'a')
  await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled({ timeout: 1500 })
  await expect(page.getByRole('alert')).toContainText('16 KiB')
  await input.press('Enter')
  await expect(input).toHaveValue(max + 'a')
  await input.fill(max)
  await input.press('Enter')
  expect(await page.evaluate(() => globalThis.loopbackSockets[0].sent)).toEqual([max])
  await expect(input).toHaveValue('')
})

test('counts the proposed send against the queue and recovers or closes without losing drafts', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  const send = page.getByRole('button', { name: 'Send' })
  const text = 'café'
  await page.evaluate(() => { globalThis.loopbackSockets[0].bufferedAmount = 65532 })
  await input.fill(text)
  await expect(send).toBeDisabled({ timeout: 1500 })
  await expect(page.getByRole('alert')).toContainText('buffer')
  await page.evaluate(() => { globalThis.loopbackSockets[0].bufferedAmount = 65531 })
  await expect(send).toBeEnabled()
  await send.click()
  await expect(page.locator('#sent-count')).toHaveText('1')
  await page.evaluate(() => { globalThis.loopbackSockets[0].bufferedAmount = 65536 })
  await input.fill('keep this')
  await expect(send).toBeDisabled()
  await emitSocket(page, 0, 'close')
  await expect(page.getByRole('alert')).toBeEmpty()
  await expect(input).toHaveValue('keep this')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await expect(send).toBeEnabled()
})

test('stops accepting pending attempts until an echo frees space', async ({ page }) => {
  await page.evaluate(() => {
    const doc = globalThis.document
    const input = doc.getElementById('message')
    const form = doc.getElementById('composer')
    for (let i = 0; i < 101; i++) {
      input.value = 'queued ' + i
      input.dispatchEvent(new globalThis.Event('input', { bubbles: true }))
      form.requestSubmit()
    }
  })
  await expect(page.locator('#sent-count')).toHaveText('100', { timeout: 1500 })
  await expect(page.getByRole('alert')).toContainText('waiting for an echo')
  await emitSocket(page, 0, 'message', 'queued 0')
  await expect(page.getByRole('button', { name: 'Send' })).toBeEnabled()
})

test('releases all pending slots when a silent socket expires', async ({ page }) => {
  await page.clock.install()
  await page.reload()
  await emitSocket(page, 0, 'open')
  await page.evaluate(() => {
    const doc = globalThis.document
    const input = doc.getElementById('message')
    for (let i = 0; i < 100; i++) {
      input.value = 'silent ' + i
      doc.getElementById('composer').requestSubmit()
    }
    input.value = 'saved draft'
  })
  await page.clock.fastForward(15100)
  await expect(page.getByRole('status')).toHaveText('Disconnected', { timeout: 1200 })
  await expect(page.locator('.delivery-label').getByText('Unconfirmed', { exact: true })).toHaveCount(100)
  await expect(page.getByRole('textbox', { name: 'Message' })).toHaveValue('saved draft')
  expect(await page.evaluate(() => globalThis.loopbackSockets[0].closeCalls)).toBe(1)
})

test('rechecks an empty-draft retry from stored UTF-8 bytes until its buffer drains', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.fill('café')
  await input.press('Enter')
  await emitSocket(page, 0, 'close')
  const retry = page.getByRole('button', { name: 'Retry message 1', exact: true })
  await expect(retry).toBeDisabled()
  await page.locator('.sent .message-bubble').evaluate(bubble => { bubble.textContent = 'x' })
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await page.evaluate(() => { globalThis.loopbackSockets[1].bufferedAmount = 65532 })
  await emitSocket(page, 1, 'open')
  await expect(input).toHaveValue('')
  await expect(retry).toBeDisabled({ timeout: 1200 })
  await page.evaluate(() => { globalThis.loopbackSockets[1].bufferedAmount = 65531 })
  await expect(retry).toBeEnabled()
  await retry.click()
  expect(await page.evaluate(() => globalThis.loopbackSockets[1].sent)).toEqual(['café'])
})
