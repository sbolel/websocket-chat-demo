const { test, expect } = require('@playwright/test')
const { emitSocket, installSocketFixture, startServer } = require('./fixtures.cjs')

let app

// The 1,000-round-trip baseline used 3–4 layouts. Allow six times its peak
// for browser and tracing variance while catching synchronous layout per bubble.
const burstLayoutBudget = 24

test.beforeEach(async ({ page }) => {
  app = await startServer()
  await installSocketFixture(page)
  await page.goto(app.url)
  await emitSocket(page, 0, 'open')
})

test.afterEach(async () => {
  await app.server.stop()
})

function sendBurst (page, start, count, echo = true, socketIndex = 0) {
  return page.evaluate(async ({ start, count, echo, socketIndex }) => {
    const doc = globalThis.document
    const input = doc.getElementById('message')
    const form = doc.getElementById('composer')
    const socket = globalThis.loopbackSockets[socketIndex]
    for (let i = start; i < start + count; i++) {
      input.value = 'Burst ' + i
      input.dispatchEvent(new globalThis.Event('input', { bubbles: true }))
      form.requestSubmit()
      if (echo) socket.emit('message', 'Burst ' + i)
    }
    await new Promise(resolve => globalThis.requestAnimationFrame(resolve))
  }, { start, count, echo, socketIndex })
}

function receiveBurst (page, count, start = 0) {
  return page.evaluate(async ({ count, start }) => {
    for (let i = start; i < start + count; i++) {
      globalThis.loopbackSockets[0].emit('message', 'Incoming ' + i)
    }
    await new Promise(resolve => globalThis.requestAnimationFrame(resolve))
  }, { count, start })
}

function scrollToOlderMessages (transcript) {
  return transcript.evaluate(region => new Promise(resolve => {
    region.scrollTop = 0
    globalThis.requestAnimationFrame(() => resolve())
  }))
}

async function layoutCount (cdp) {
  const { metrics } = await cdp.send('Performance.getMetrics')
  const count = metrics.find(metric => metric.name === 'LayoutCount')?.value
  expect(Number.isInteger(count), 'Chromium reported an integer LayoutCount').toBe(true)
  expect(count).toBeGreaterThanOrEqual(0)
  return count
}

test('keeps the latest 300 entries and cumulative totals after 1,000 round trips', async ({ page, context }) => {
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const before = await layoutCount(cdp)
  await sendBurst(page, 0, 1000)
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
  const finalHeight = await page.locator('#transcript').evaluate(region => new Promise(resolve => {
    globalThis.requestAnimationFrame(() => resolve(region.getBoundingClientRect().height))
  }))
  expect(finalHeight).toBeGreaterThan(0)
  const layouts = (await layoutCount(cdp)) - before
  globalThis.console.log('Chromium layout passes for 1,000 round trips:', layouts, '(budget:', burstLayoutBudget + ')')
  expect(layouts).toBeGreaterThan(0)
  expect(layouts).toBeLessThanOrEqual(burstLayoutBudget)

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

test('retains the original at the history limit until its retry settles', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.fill('Retry this original')
  await input.press('Enter')
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await sendBurst(page, 0, 148, true, 1)
  await input.fill('Unrelated draft')
  const retry = page.getByRole('button', { name: 'Retry message 1', exact: true })
  const original = page.locator('.sent').filter({ hasText: 'Retry this original' }).first()
  await original.locator('.delivery-label').evaluate(label => { label.textContent = 'Localized unconfirmed text' })
  await retry.click()
  await expect(original.locator('.retry-result')).toHaveText('Retrying')
  const pendingRetry = page.locator('.sent').filter({ hasText: 'Retry this original' }).last()
  await expect(pendingRetry.locator('.delivery-label')).toHaveText('Pending')
  await pendingRetry.locator('.delivery-label').evaluate(label => { label.textContent = 'Already delivered' })
  await original.locator('.retry-result').evaluate(result => { result.textContent = 'Localized pending text' })
  await retry.evaluate(button => button.click())
  await input.evaluate(element => {
    const saved = element.value
    for (const text of ['Another pending send', 'One more pending send']) {
      element.value = text
      element.form.requestSubmit()
    }
    element.value = saved
    element.dispatchEvent(new globalThis.Event('input', { bubbles: true }))
  })
  await expect(page.locator('#messages > li')).toHaveCount(300)
  await expect(original.locator('.delivery-label')).toHaveText('Unconfirmed')
  await expect(pendingRetry.locator('.delivery-label')).toHaveText('Already delivered')
  await retry.focus()
  await emitSocket(page, 1, 'message', 'Retry this original')
  await expect(original.locator('.delivery-label')).toHaveText('Unconfirmed')
  await expect(original.locator('.retry-result')).toHaveText('Retry succeeded')
  await expect(pendingRetry.locator('.delivery-label')).toHaveText('Echoed')
  await expect(retry).toHaveCount(0)
  await expect(page.getByRole('region', { name: 'Chat messages' })).toBeFocused()
  await expect(input).toHaveValue('Unrelated draft')
  await expect(page.locator('#messages > li')).toHaveCount(300)
  expect(await page.evaluate(() => globalThis.loopbackSockets[1].sent.filter(text => text === 'Retry this original'))).toEqual(['Retry this original'])
})

test('counts offscreen sends and echoes without moving the reading anchor', async ({ page }) => {
  await sendBurst(page, 0, 150)
  const transcript = page.getByRole('region', { name: 'Chat messages' })
  const anchor = page.locator('.received .message-bubble').getByText('Burst 80', { exact: true })
  const offset = element => element.getBoundingClientRect().top -
    element.closest('#transcript').getBoundingClientRect().top
  await anchor.evaluate(element => {
    const region = element.closest('#transcript')
    region.scrollTop += element.getBoundingClientRect().top - region.getBoundingClientRect().top - 25
  })
  const before = await anchor.evaluate(offset)
  const input = page.getByRole('textbox', { name: 'Message' })
  const jump = page.getByRole('button', { name: /Jump to latest/ })
  await input.fill('Offscreen click')
  await page.getByRole('button', { name: 'Send' }).click()
  await expect(jump).toHaveText('Jump to latest 1 new message', { timeout: 1200 })
  await expect(input).toBeFocused()
  await expect(transcript.getByText('Offscreen click')).not.toBeInViewport()
  await emitSocket(page, 0, 'message', 'Offscreen click')
  await expect(jump).toHaveText('Jump to latest 2 new messages')
  await input.fill('   ')
  await input.press('Enter')
  await expect(jump).toHaveText('Jump to latest 2 new messages')
  await input.fill('Offscreen Enter')
  await input.press('Enter')
  await expect(jump).toHaveText('Jump to latest 3 new messages')
  await expect(input).toBeFocused()
  await emitSocket(page, 0, 'message', 'Offscreen Enter')
  await expect(jump).toHaveText('Jump to latest 4 new messages')
  await page.evaluate(() => {
    for (let i = 1; i <= 5; i++) globalThis.loopbackSockets[0].emit('message', 'Incoming burst ' + i)
  })
  await expect(jump).toHaveText('Jump to latest 9 new messages')
  await expect(page.locator('#messages > li')).toHaveCount(300)
  await page.setViewportSize({ width: 1000, height: 700 })
  await expect(jump).toHaveText('Jump to latest 9 new messages')
  expect(await anchor.evaluate(offset)).toBeCloseTo(before, 0)
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await expect(transcript.getByText('Reconnected', { exact: true })).toHaveCount(1)
  await expect(jump).toHaveText('Jump to latest 9 new messages')

  await jump.focus()
  await jump.press('Enter')
  await expect(jump).toBeHidden()
  await expect(transcript).toBeFocused()
  await expect(transcript.getByText('Incoming burst 5')).toBeInViewport()
  await input.fill('Back to following')
  await input.press('Enter')
  await emitSocket(page, 1, 'message', 'Back to following')
  await expect(transcript.locator('.received').last()).toBeInViewport()
  await expect(input).toBeFocused()
  await expect(jump).toBeHidden()
})

test('counts a compact-layout retry and clears the control on manual return to latest', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.fill('Retry from history')
  await input.press('Enter')
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await sendBurst(page, 0, 148, true, 1)
  const jump = page.getByRole('button', { name: /Jump to latest/ })
  await expect(jump).toBeHidden()
  const transcript = page.getByRole('region', { name: 'Chat messages' })
  await transcript.evaluate(region => { region.scrollTop = 0 })
  await page.getByRole('button', { name: 'Retry message 1', exact: true }).click()
  await expect(jump).toHaveText('Jump to latest 1 new message', { timeout: 1200 })
  await emitSocket(page, 1, 'message', 'Retry from history')
  await expect(jump).toHaveText('Jump to latest 2 new messages')
  const button = await jump.boundingBox()
  const composer = await input.boundingBox()
  expect(button.y + button.height).toBeLessThanOrEqual(composer.y)
  await jump.focus()
  await transcript.evaluate(region => { region.scrollTop = region.scrollHeight })
  await expect(jump).toBeHidden()
  await expect(transcript).toBeFocused()
  await expect(transcript.locator('.received').last()).toBeInViewport()
})

test('qualifies activity only when unseen bubbles leave history', async ({ page }) => {
  await sendBurst(page, 0, 150)
  const transcript = page.getByRole('region', { name: 'Chat messages' })
  const jump = page.getByRole('button', { name: /Jump to latest/ })
  let received = 150
  for (const count of [299, 300, 301, 350]) {
    await scrollToOlderMessages(transcript)
    await receiveBurst(page, count, received)
    received += count
    const qualifier = count > 300 ? ' · 300 still available' : ''
    const expected = `Jump to latest ${count} new messages${qualifier}`
    await expect(jump).toHaveText(expected, { timeout: 1500 })
    await expect(jump).toHaveAccessibleName(expected)
    await expect(transcript.locator('.message')).toHaveCount(300)
    if (count === 299) await expect(transcript.locator('.message-bubble').first()).toHaveText('Burst 149')
    if (count === 350) await transcript.evaluate(region => { region.scrollTop = region.scrollHeight })
    else await jump.press('Enter')
    await expect(jump).toBeHidden()
  }
  await expect(page.locator('#sent-count')).toHaveText('150')
  await expect(page.locator('#received-count')).toHaveText('1,400')
  await scrollToOlderMessages(transcript)
  await receiveBurst(page, 1, received)
  await expect(jump).toHaveText('Jump to latest 1 new message')
  await expect(page.locator('#received-count')).toHaveText('1,401')
})

test('measures retained activity across several frames, a separator, and a pending send', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await sendBurst(page, 0, 150)
  const transcript = page.getByRole('region', { name: 'Chat messages' })
  await scrollToOlderMessages(transcript)
  const jump = page.getByRole('button', { name: /Jump to latest/ })
  await receiveBurst(page, 170)
  await expect(jump).toHaveText('Jump to latest 170 new messages')
  await receiveBurst(page, 180, 170)
  await expect(jump).toHaveText('Jump to latest 350 new messages · 300 still available', { timeout: 1500 })
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await expect(transcript.getByText('Reconnected', { exact: true })).toHaveCount(1)
  await expect(jump).toHaveText('Jump to latest 350 new messages · 299 still available')
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.fill('Pending across trims')
  await input.press('Enter')
  await expect(jump).toHaveText('Jump to latest 351 new messages · 299 still available')
  await expect(transcript.locator('.sent .delivery-label')).toHaveText('Pending')
  await emitSocket(page, 1, 'message', 'Pending across trims')
  await expect(jump).toHaveText('Jump to latest 352 new messages · 299 still available')
  await expect(transcript.locator('#messages > li')).toHaveCount(300)
  await expect(page.locator('#sent-count')).toHaveText('151')
  await expect(page.locator('#received-count')).toHaveText('501')
  await expect(input).toBeFocused()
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

test('validates each draft once while a multi-frame conversation retains many retries', async ({ page, context }) => {
  await sendBurst(page, 0, 148)
  await sendBurst(page, 148, 80, false)
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await expect(page.getByRole('button', { name: /Retry message/ })).toHaveCount(80)

  const anchor = page.locator('.received .message-bubble').getByText('Burst 90', { exact: true })
  const offset = element => element.getBoundingClientRect().top -
    element.closest('#transcript').getBoundingClientRect().top
  await anchor.evaluate(element => {
    const transcript = element.closest('#transcript')
    transcript.scrollTop += element.getBoundingClientRect().top - transcript.getBoundingClientRect().top - 25
  })
  const beforeOffset = await anchor.evaluate(offset)
  const cdp = await context.newCDPSession(page)
  await cdp.send('Performance.enable')
  const beforeLayouts = await layoutCount(cdp)
  const measurements = await page.evaluate(async () => {
    const doc = globalThis.document
    const input = doc.getElementById('message')
    const form = doc.getElementById('composer')
    const socket = globalThis.loopbackSockets[1]
    const proto = globalThis.TextEncoder.prototype
    const originalEncode = proto.encode
    const encodes = []
    const inputMs = []
    const frameMs = []
    let calls = 0
    proto.encode = function (text) {
      calls++
      return originalEncode.call(this, text)
    }
    try {
      for (let i = 0; i < 8; i++) {
        const start = globalThis.performance.now()
        const before = calls
        input.value = 'Frame café ' + i
        input.dispatchEvent(new globalThis.Event('input', { bubbles: true }))
        encodes.push(calls - before)
        inputMs.push(globalThis.performance.now() - start)
        form.requestSubmit()
        socket.emit('message', 'Frame café ' + i)
        await new Promise(resolve => globalThis.requestAnimationFrame(resolve))
        frameMs.push(globalThis.performance.now() - start)
      }
    } finally {
      proto.encode = originalEncode
    }
    return { encodes, inputMs, frameMs }
  })
  globalThis.console.log('Multi-frame workload:', JSON.stringify({
    ...measurements,
    layouts: (await layoutCount(cdp)) - beforeLayouts,
    retained: await page.locator('#messages > li').count()
  }))
  expect(measurements.encodes).toEqual(Array(8).fill(1))
  expect(await anchor.evaluate(offset)).toBeCloseTo(beforeOffset, 0)
  await expect(page.locator('#messages > li')).toHaveCount(300)
  const retry = page.getByRole('button', { name: 'Retry message 149', exact: true })
  await retry.click()
  await emitSocket(page, 1, 'message', 'Burst 148')
  await expect(page.locator('.sent .delivery-label').last()).toHaveText('Echoed')
})
