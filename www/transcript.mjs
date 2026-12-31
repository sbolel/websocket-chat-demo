import { deliveryStates, retryStates } from './delivery.mjs'

const maxEntries = 300
const individualEchoLimit = 6
const individualRetryLimit = 6
const followThreshold = 24
const deliveryLabels = {
  [deliveryStates.pending]: 'Pending',
  [deliveryStates.echoed]: 'Echoed',
  [deliveryStates.unconfirmed]: 'Unconfirmed'
}
const retryLabels = {
  [retryStates.pending]: 'Retrying',
  [retryStates.succeeded]: 'Retry succeeded',
  [retryStates.sendFailed]: 'Retry failed. Try again.',
  [retryStates.interrupted]: 'Retry failed'
}
const retryDescriptions = {
  [retryStates.succeeded]: message => `Retry succeeded for message ${message}.`,
  [retryStates.sendFailed]: message => `Retry failed for message ${message}. The message could not be sent.`,
  [retryStates.interrupted]: message => `Retry failed for message ${message}. The echo did not arrive before the connection ended.`
}
const retrySummaryVerbs = {
  [retryStates.succeeded]: () => 'succeeded',
  [retryStates.sendFailed]: () => 'could not be sent',
  [retryStates.interrupted]: singular => singular ? 'was interrupted' : 'were interrupted'
}

export function createTranscript ({ onRetry, onRender, echoAuthor = 'Server' }) {
  const region = document.getElementById('transcript')
  const messages = document.getElementById('messages')
  const announcements = document.getElementById('echo-announcements')
  const retryAnnouncements = document.getElementById('retry-announcements')
  const latestActions = document.getElementById('latest-actions')
  const jumpToLatest = document.getElementById('jump-to-latest')
  const unseenCount = document.getElementById('unseen-count')
  const empty = document.getElementById('empty')
  const template = document.getElementById('message-template')
  const counters = {
    sent: document.getElementById('sent-count'),
    received: document.getElementById('received-count')
  }
  const totals = { sent: 0, received: 0 }
  const entries = []
  const deliveryUpdates = new Set()
  const retryEntries = new WeakMap()
  const retryRows = new Set()
  const incoming = []
  const retryNotices = []
  const retryOverflow = new Map()
  const number = new Intl.NumberFormat(document.documentElement.lang)
  let revision = 0
  let overflow = 0
  let renderFrame
  let following = true
  let regionHeight = region.clientHeight
  let followedTop = 0
  let unseen = 0
  let unseenAvailable = 0
  let renderedBubble = 0
  let lastFollowedBubble = 0

  function isNearEnd () {
    return region.scrollHeight - region.scrollTop - region.clientHeight <= followThreshold
  }

  function scrollToEnd () {
    region.scrollTop = region.scrollHeight
    followedTop = region.scrollTop
  }

  function accountForResize () {
    // A reader can scroll up before the scroll event and resize observer run.
    if (following && region.scrollTop + followThreshold < followedTop && !isNearEnd()) following = false
  }

  function focus () {
    region.focus({ preventScroll: true })
  }

  function setUnseen (count, available) {
    if (unseen === count && unseenAvailable === available) return
    unseen = count
    unseenAvailable = available
    if (!count && document.activeElement === jumpToLatest) focus()
    latestActions.hidden = count === 0
    const label = count === 1 ? 'new message' : 'new messages'
    const qualifier = available < count ? ` · ${number.format(available)} still available` : ''
    unseenCount.textContent = count ? `${number.format(count)} ${label}${qualifier}` : ''
  }

  function markFollowed () {
    lastFollowedBubble = renderedBubble
    setUnseen(0, 0)
  }

  function appendEntry (entry) {
    entries.push(entry)
    if (entries.length > maxEntries) {
      // Preserve pending sends and any original rows linked to their retries.
      const oldestSettled = entries.findIndex(row =>
        row.deliveryState !== deliveryStates.pending && row.retryState !== retryStates.pending)
      const [removed] = entries.splice(oldestSettled, 1)
      deliveryUpdates.delete(removed)
      if (removed.retryButton) retryEntries.delete(removed.retryButton)
      if (retryRows.delete(removed)) revision++
    }
    scheduleRender()
  }

  function scheduleRender () {
    renderFrame ??= requestAnimationFrame(render)
  }

  function render () {
    renderFrame = undefined
    const height = region.clientHeight
    // A resize can create scrollable space before the observer updates it.
    if (height === regionHeight) following = isNearEnd()
    else accountForResize()
    regionHeight = height
    const rendered = [...messages.children]
    const retained = new Set(entries.map(row => row.element))
    let anchor
    let previousTop
    if (!following) {
      const viewportTop = region.getBoundingClientRect().top
      anchor = rendered.find(element => retained.has(element) && element.getBoundingClientRect().bottom > viewportTop)
      previousTop = anchor?.getBoundingClientRect().top
    }
    for (const element of rendered) {
      if (retained.has(element)) continue
      if (element.contains(document.activeElement)) focus()
      element.remove()
    }
    for (const entry of deliveryUpdates) renderDelivery(entry)
    deliveryUpdates.clear()

    const additions = document.createDocumentFragment()
    for (const { element } of entries) {
      if (element.parentNode !== messages) additions.append(element)
    }
    messages.append(additions)
    announceEchoes()
    announceRetryResults()
    empty.hidden = entries.length > 0
    for (const direction of ['sent', 'received']) {
      const total = number.format(totals[direction])
      if (counters[direction].textContent !== total) counters[direction].textContent = total
    }
    renderedBubble = totals.sent + totals.received
    if (following) {
      markFollowed()
      scrollToEnd()
    } else {
      let available = 0
      for (const entry of entries) {
        if (entry.bubbleNumber > lastFollowedBubble) available++
      }
      setUnseen(renderedBubble - lastFollowedBubble, available)
      if (anchor) region.scrollTop += anchor.getBoundingClientRect().top - previousTop
    }
    onRender()
  }

  function announceEchoes () {
    if (!incoming.length) return
    const batch = document.createDocumentFragment()
    for (const text of incoming) {
      const announcement = document.createElement('p')
      const content = document.createElement('bdi')
      content.textContent = text
      announcement.dataset.echoCount = '1'
      announcement.append(`${echoAuthor}: `, content)
      batch.append(announcement)
    }
    if (overflow) {
      const summary = document.createElement('p')
      summary.dataset.echoCount = String(overflow)
      const noun = overflow === 1 ? 'echo' : 'echoes'
      summary.textContent = echoAuthor === 'Server'
        ? `${number.format(overflow)} more ${noun} received.`
        : `${number.format(overflow)} more local ${noun} received.`
      batch.append(summary)
    }
    announcements.replaceChildren(batch)
    incoming.length = 0
    overflow = 0
  }

  function announceRetryResults () {
    if (!retryNotices.length) return
    const batch = document.createDocumentFragment()
    for (const notice of retryNotices) {
      const paragraph = document.createElement('p')
      paragraph.textContent = notice
      batch.append(paragraph)
    }
    if (retryOverflow.size) {
      const outcomes = []
      for (const [state, verb] of Object.entries(retrySummaryVerbs)) {
        const count = retryOverflow.get(state)
        if (!count) continue
        const singular = count === 1
        const noun = singular ? 'retry' : 'retries'
        outcomes.push(`${number.format(count)} more ${noun} ${verb(singular)}.`)
      }
      const summary = document.createElement('p')
      summary.textContent = outcomes.join(' ')
      batch.append(summary)
    }
    retryAnnouncements.replaceChildren(batch)
    retryNotices.length = 0
    retryOverflow.clear()
  }

  function append (direction, { text, bytes }, isRetry = false) {
    const element = template.content.firstElementChild.cloneNode(true)
    element.classList.add(direction)
    element.querySelector('.message-author').textContent = direction === 'sent' ? 'You' : echoAuthor
    element.querySelector('.message-bubble').textContent = text
    const entry = { element, text, bytes, isRetry }
    if (direction === 'sent') {
      const retry = element.querySelector('.message-retry')
      entry.messageNumber = totals.sent + 1
      retry.setAttribute('aria-label', `Retry message ${number.format(entry.messageNumber)}`)
      entry.retryButton = retry
      if (!isRetry) retryEntries.set(retry, entry)
      setDelivery(entry, deliveryStates.pending)
    } else if (incoming.length < individualEchoLimit) {
      incoming.push(text)
    } else {
      overflow++
    }
    totals[direction]++
    entry.bubbleNumber = totals.sent + totals.received
    appendEntry(entry)
    return entry
  }

  function reconnectSeparator () {
    const element = document.createElement('li')
    element.className = 'session-separator'
    element.textContent = 'Reconnected'
    appendEntry({ element })
  }

  function setDelivery (entry, state) {
    entry.deliveryState = state
    if (state === deliveryStates.unconfirmed && !entry.isRetry) {
      retryRows.add(entry)
      revision++
    }
    deliveryUpdates.add(entry)
    scheduleRender()
  }

  function setRetryState (entry, state) {
    if (!entry) return
    entry.retryState = state
    if (state === retryStates.succeeded) retryRows.delete(entry)
    const describe = retryDescriptions[state]
    if (describe) {
      if (retryNotices.length < individualRetryLimit) {
        retryNotices.push(describe(number.format(entry.messageNumber)))
      } else {
        retryOverflow.set(state, (retryOverflow.get(state) ?? 0) + 1)
      }
    }
    revision++
    deliveryUpdates.add(entry)
    scheduleRender()
  }

  function renderDelivery (entry) {
    const delivery = entry.element.querySelector('.delivery')
    delivery.hidden = false
    delivery.querySelector('.delivery-label').textContent = deliveryLabels[entry.deliveryState]
    const retry = entry.retryButton
    const result = delivery.querySelector('.retry-result')
    result.hidden = !entry.retryState
    result.textContent = retryLabels[entry.retryState] || ''
    const showRetry = !entry.isRetry && entry.deliveryState === deliveryStates.unconfirmed && entry.retryState !== retryStates.succeeded
    if (!showRetry && document.activeElement === retry) focus()
    retry.hidden = !showRetry
    retry.setAttribute('aria-disabled', String(entry.retryState === retryStates.pending))
  }

  messages.addEventListener('click', event => {
    const button = event.target.closest('.message-retry')
    if (!button || button.hidden || button.disabled) return
    const original = retryEntries.get(button)
    if (original) onRetry(original)
  })
  jumpToLatest.addEventListener('click', () => {
    following = true
    markFollowed()
    scrollToEnd()
  })
  region.addEventListener('scroll', () => {
    if (region.clientHeight !== regionHeight) return
    following = isNearEnd()
    if (following) {
      followedTop = region.scrollTop
      markFollowed()
    }
  })
  const resize = new ResizeObserver(() => {
    accountForResize()
    regionHeight = region.clientHeight
    if (following || (unseen && isNearEnd())) {
      following = true
      markFollowed()
      scrollToEnd()
    }
  })
  resize.observe(region)

  return {
    append,
    reconnectSeparator,
    setDelivery,
    setRetryState,
    focus,
    get retryRows () { return retryRows.values() },
    get retryRevision () { return revision }
  }
}
