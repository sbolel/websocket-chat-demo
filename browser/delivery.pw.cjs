const { test, expect } = require('@playwright/test')
const { emitSocket, installSocketFixture, observeRetryBatches, startServer } = require('./fixtures.cjs')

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

test('expires the oldest outstanding send despite new traffic and discards old echoes', async ({ page }) => {
  await page.clock.install()
  await page.reload()
  await emitSocket(page, 0, 'open')
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.fill('timely')
  await input.press('Enter')
  await page.clock.fastForward(10000)
  await input.fill('same text')
  await input.press('Enter')
  await emitSocket(page, 0, 'message', 'timely')
  await page.clock.fastForward(14000)
  await expect(page.getByRole('status')).toHaveText('Connected')
  await input.fill('new traffic')
  await input.press('Enter')
  await input.fill('keep me')
  await page.clock.fastForward(1100)
  await expect(page.getByRole('status')).toHaveText('Disconnected', { timeout: 1200 })
  await expect(page.locator('.sent .delivery-label')).toHaveText(['Echoed', 'Unconfirmed', 'Unconfirmed'])
  await expect(input).toHaveValue('keep me')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await input.fill('same text')
  await input.press('Enter')
  await emitSocket(page, 0, 'message', 'same text')
  await expect(page.locator('.sent .delivery-label').last()).toHaveText('Pending')
  await emitSocket(page, 1, 'message', 'same text')
  await expect(page.locator('.sent .delivery-label')).toHaveText(['Echoed', 'Unconfirmed', 'Unconfirmed', 'Echoed'])
  await page.clock.fastForward(16000)
  await expect(page.getByRole('status')).toHaveText('Connected')
})

test('links one concurrent retry with its original and keeps distinct draft and retry errors', async ({ page }) => {
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.fill('retry me')
  await input.press('Enter')
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  const original = page.locator('.sent').first()
  const retry = original.getByRole('button', { name: 'Retry' })
  await input.fill('a'.repeat(16385))
  await page.evaluate(() => { globalThis.loopbackSockets[1].throwOnSend = true })
  await retry.click()
  await expect(original.locator('.retry-result')).toContainText('Retry failed', { timeout: 1200 })
  await expect(page.locator('#composer-error')).toContainText('16 KiB')
  await expect(input).toHaveAttribute('aria-describedby', /composer-error/)
  await expect(input).toHaveValue('a'.repeat(16385))
  await page.evaluate(() => { globalThis.loopbackSockets[1].throwOnSend = false })
  await retry.evaluate(button => {
    button.click()
    button.click()
  })
  await expect(original.locator('.retry-result')).toHaveText('Retrying')
  expect(await page.evaluate(() => globalThis.loopbackSockets[1].sent)).toEqual(['retry me'])
  await emitSocket(page, 1, 'close')
  await expect(original.locator('.retry-result')).toHaveText('Retry failed')
  await expect(page.locator('.sent .delivery-label')).toHaveText(['Unconfirmed', 'Unconfirmed'])
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 2, 'open')
  await expect(page.getByRole('button', { name: /Retry message/ })).toHaveCount(1, { timeout: 1200 })
  await retry.click()
  await emitSocket(page, 2, 'message', 'retry me')
  await expect(original.locator('.retry-result')).toHaveText('Retry succeeded')
  await expect(page.locator('.sent .delivery-label')).toHaveText(['Unconfirmed', 'Unconfirmed', 'Echoed'])
  await expect(original.locator('.delivery-label')).toHaveText('Unconfirmed')
  await expect(original.getByRole('button')).toHaveCount(0)
})

test('delivery transitions use retry state independently of the displayed copy', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { createDelivery, measureMessage } = await import(globalThis.location.origin + '/delivery.mjs')
    const original = { ...measureMessage('distinct from labels'), label: 'Translation pending' }
    const states = []
    let fail = true
    let sent = 0
    const socket = {
      readyState: globalThis.WebSocket.OPEN,
      bufferedAmount: 0,
      send () {
        if (fail) throw new Error('Fixture send failure')
        sent++
      }
    }
    const setState = (entry, state) => {
      entry.retryState = state
      states.push(state)
    }
    const delivery = createDelivery({
      getSocket: () => socket,
      disconnect: () => {},
      append: () => ({}),
      setDelivery: () => {},
      setRetryState: setState,
      onBufferChange: () => {}
    })
    const outcomes = [delivery.send(original, original)]
    fail = false
    outcomes.push(delivery.send(original, original))
    original.label = 'Already finished'
    outcomes.push(delivery.send(original, original))
    delivery.close()
    outcomes.push(delivery.send(original, original))
    original.label = 'Try again'
    delivery.receive(original.text)
    outcomes.push(delivery.send(original, original))
    delivery.close()
    return { outcomes, states, sent }
  })
  expect(result).toEqual({
    outcomes: ['send-error', null, 'retrying', null, 'retrying'],
    states: ['send-failed', 'pending', 'interrupted', 'pending', 'succeeded'],
    sent: 2
  })
})

test('uses stable delivery states and renders their labels at the transcript boundary', async ({ page }) => {
  await page.route('**/loopback.js', route => route.fulfill({ contentType: 'text/javascript', body: '' }))
  await page.reload()
  const result = await page.evaluate(async () => {
    const origin = globalThis.location.origin
    const { createDelivery, deliveryStates, measureMessage } = await import(origin + '/delivery.mjs')
    const { createTranscript } = await import(origin + '/transcript.mjs')
    const transcript = createTranscript({ onRetry: () => {}, onRender: () => {} })
    const sent = []
    const socket = {
      readyState: globalThis.WebSocket.OPEN,
      bufferedAmount: 0,
      send () {}
    }
    const delivery = createDelivery({
      getSocket: () => socket,
      disconnect: () => {},
      append (direction, payload, isRetry) {
        const entry = transcript.append(direction, payload, isRetry)
        if (direction === 'sent') sent.push(entry)
        return entry
      },
      setDelivery: transcript.setDelivery,
      setRetryState: transcript.setRetryState,
      onBufferChange: () => {}
    })
    const payload = measureMessage('Identical delivery')
    delivery.send(payload)
    delivery.send(payload)
    await new Promise(resolve => globalThis.requestAnimationFrame(resolve))
    const pending = sent.map(entry => entry.deliveryState ?? null)
    for (const entry of sent) entry.element.querySelector('.delivery-label').textContent = 'Translated pending'
    delivery.receive(payload.text)
    delivery.close()
    return { states: deliveryStates ?? null, pending, settled: sent.map(entry => entry.deliveryState ?? null) }
  })
  expect(result).toEqual({
    states: { pending: 'pending', echoed: 'echoed', unconfirmed: 'unconfirmed' },
    pending: ['pending', 'pending'],
    settled: ['echoed', 'unconfirmed']
  })
  await expect(page.locator('.sent .delivery-label')).toHaveText(['Echoed', 'Unconfirmed'])
  await expect(page.getByRole('button', { name: 'Retry message 2', exact: true })).toBeVisible()
})

test('announces an interrupted retry when its echo times out', async ({ page }) => {
  await page.clock.install()
  await page.reload()
  await emitSocket(page, 0, 'open')
  const input = page.getByRole('textbox', { name: 'Message' })
  await input.fill('Unconfirmed original')
  await input.press('Enter')
  await emitSocket(page, 0, 'close')
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await page.getByRole('button', { name: 'Retry message 1', exact: true }).click()
  await page.clock.fastForward(15100)
  await expect(page.getByRole('status')).toHaveText('Disconnected')
  const notice = page.locator('#retry-announcements > p')
  await expect(notice).toHaveText(['Retry failed for message 1. The echo did not arrive before the connection ended.'], { timeout: 1200 })
  await emitSocket(page, 1, 'message', 'Unconfirmed original')
  await page.clock.fastForward(1000)
  await expect(notice).toHaveCount(1)
})

test('accounts for 100 interrupted retries when their render is delayed', async ({ page }) => {
  const batches = await observeRetryBatches(page)
  await page.evaluate(() => {
    const doc = globalThis.document
    const input = doc.getElementById('message')
    for (let index = 1; index <= 100; index++) {
      input.value = 'Private payload ' + index
      doc.getElementById('composer').requestSubmit()
    }
    globalThis.loopbackSockets[0].emit('close')
  })
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 1, 'open')
  await expect(page.getByRole('button', { name: /Retry message/ })).toHaveCount(100)
  const { queuedFrames, noticeCount } = await page.evaluate(async () => {
    const frames = []
    const requestFrame = globalThis.requestAnimationFrame
    globalThis.requestAnimationFrame = callback => frames.push(callback)
    try {
      const activate = start => {
        const buttons = globalThis.document.querySelectorAll('.message-retry:not([hidden])')
        for (let index = start; index < start + 50; index++) buttons[index].click()
      }
      activate(0)
      await new Promise(resolve => globalThis.setTimeout(resolve, 0))
      activate(50)
      globalThis.loopbackSockets[1].emit('close')
      return {
        queuedFrames: frames.length,
        noticeCount: globalThis.document.getElementById('retry-announcements').childElementCount
      }
    } finally {
      globalThis.requestAnimationFrame = requestFrame
      globalThis.flushRetryFrames = () => {
        for (const callback of frames.splice(0)) globalThis.requestAnimationFrame(callback)
      }
    }
  })
  expect(queuedFrames).toBe(1)
  expect(noticeCount).toBe(0)
  expect(await batches()).toEqual([])
  await page.evaluate(() => globalThis.flushRetryFrames())
  const expected = Array.from({ length: 6 }, (_, index) =>
    `Retry failed for message ${index + 1}. The echo did not arrive before the connection ended.`)
  expected.push('94 more retries were interrupted.')
  await expect.poll(batches, { timeout: 1500 }).toEqual([expected])
  await expect(page.locator('.retry-result:visible')).toHaveCount(100)

  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: 'Reconnect' }).click()
  await emitSocket(page, 2, 'open')
  await page.evaluate(() => {
    for (let index = 0; index < 330; index++) globalThis.loopbackSockets[2].emit('message', 'Prune ' + index)
  })
  await expect(page.locator('.retry-result:visible')).toHaveCount(0)
  await expect(page.locator('#messages > li')).toHaveCount(300)
  expect(await batches()).toEqual([expected])
})
