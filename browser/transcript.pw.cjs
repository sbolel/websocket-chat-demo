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

function sendBurst (page, start, count, echo = true) {
  return page.evaluate(async ({ start, count, echo }) => {
    const doc = globalThis.document
    const input = doc.getElementById('message')
    const form = doc.getElementById('composer')
    const socket = globalThis.loopbackSockets[0]
    for (let i = start; i < start + count; i++) {
      input.value = 'Burst ' + i
      input.dispatchEvent(new globalThis.Event('input', { bubbles: true }))
      form.requestSubmit()
      if (echo) socket.emit('message', 'Burst ' + i)
    }
    await new Promise(resolve => globalThis.requestAnimationFrame(resolve))
  }, { start, count, echo })
}

test('keeps the latest 300 entries and cumulative totals after 1,000 round trips', async ({ page, context }) => {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const readLayouts = async () => {
    const { metrics } = await cdp.send('Performance.getMetrics')
    return metrics.find(metric => metric.name === 'LayoutCount').value
  }
  const before = await readLayouts()
  await sendBurst(page, 0, 1000)
  globalThis.console.log('Chromium layout passes for 1,000 round trips:', (await readLayouts()) - before)
  await expect(page.locator('#messages > li')).toHaveCount(300, { timeout: 1500 })
  await expect(page.locator('.received .message-bubble').last()).toHaveText('Burst 999')
  await expect(page.locator('.received .message-bubble').last()).toBeInViewport()
  await expect(page.locator('#sent-count')).toHaveText('1,000')
  await expect(page.locator('#received-count')).toHaveText('1,000')
  const notifications = await page.locator('#echo-announcements > p').evaluateAll(nodes =>
    nodes.map(node => Number(node.dataset.echoCount)))
  expect(notifications.reduce((total, count) => total + count, 0)).toBe(1000)
  expect(notifications.length).toBeLessThanOrEqual(7)
  await expect(page.locator('#echo-announcements')).toContainText('994 more echoes received')
  await page.setViewportSize({ width: 850, height: 550 })
  await expect(page.locator('.received .message-bubble').last()).toBeInViewport()
})

test('preserves the offset of a visible retained message when older rows are trimmed', async ({ page }) => {
  await sendBurst(page, 0, 150)
  const anchor = page.locator('.received .message-bubble').getByText('Burst 80', { exact: true })
  const position = await anchor.evaluate(element => {
    const transcript = element.closest('#transcript')
    transcript.scrollTop += element.getBoundingClientRect().top - transcript.getBoundingClientRect().top - 25
    return element.getBoundingClientRect().top - transcript.getBoundingClientRect().top
  })
  await sendBurst(page, 150, 20)
  expect(await anchor.evaluate(element => element.getBoundingClientRect().top - element.closest('#transcript').getBoundingClientRect().top)).toBeCloseTo(position, 0)
  await expect(page.locator('#messages > li')).toHaveCount(300)
})

test('reserves room for pending rows and can retry retained unconfirmed rows', async ({ page }) => {
  await sendBurst(page, 0, 148)
  await sendBurst(page, 148, 100, false)
  await expect(page.locator('.delivery-label').getByText('Pending', { exact: true })).toHaveCount(100)
  await expect(page.locator('#messages > li')).toHaveCount(300)
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  const oldestRetry = page.getByRole('button', { name: 'Retry' }).first()
  await expect(oldestRetry).toHaveAccessibleName('Retry message 149')
  await oldestRetry.click()
  expect(await page.evaluate(() => globalThis.loopbackSockets[1].sent)).toEqual(['Burst 148'])
  await emitSocket(page, 1, 'message', 'Burst 148')
  await expect(page.locator('.sent .delivery-label').last()).toHaveText('Echoed')
  await expect(page.locator('#messages > li')).toHaveCount(300)
})

test('keeps the latest echo visible after a live round-trip burst', async ({ browser }) => {
  const page = await browser.newPage()
  try {
    await page.goto(app.url)
    await expect(page.getByRole('status')).toHaveText('Connected')
    await page.evaluate(() => {
      const doc = globalThis.document
      const input = doc.getElementById('message')
      for (let i = 0; i < 20; i++) {
        input.value = 'Live ' + i
        doc.getElementById('composer').requestSubmit()
      }
    })
    await expect(page.locator('#received-count')).toHaveText('20')
    await expect(page.locator('.received .message-bubble').last()).toHaveText('Live 19')
    await expect(page.locator('.received .message-bubble').last()).toBeInViewport()
  } finally {
    await page.close()
  }
})
