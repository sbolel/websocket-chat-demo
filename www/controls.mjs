const presets = {
  Instant: [0, 0, 0, 0],
  Normal: [300, 0, 0, 0],
  Slow: [1500, 250, 0, 0],
  Unstable: [800, 500, 15, 10],
  Offline: [0, 0, 0, 0]
}

export function createControls ({ onOffline, onDisconnect, onFault }) {
  const details = document.getElementById('connection-details')
  document.getElementById('connection-toggle').textContent = 'Simulation controls'
  const endpoint = document.getElementById('endpoint')
  endpoint.closest('.endpoint').querySelector('dt').textContent = 'Transport'
  endpoint.textContent = 'Dedicated Web Worker'

  const panel = document.createElement('div')
  panel.className = 'simulation-controls'
  panel.innerHTML = `
    <div class="simulation-network">
      <label for="simulation-preset">Network preset</label>
      <select id="simulation-preset">
        <option>Instant</option>
        <option selected>Normal</option>
        <option>Slow</option>
        <option>Unstable</option>
        <option>Offline</option>
        <option disabled>Custom</option>
      </select>
    </div>
    <div class="simulation-ranges">
      <label>Echo delay
        <span class="simulation-range">
          <input id="simulation-delay" type="range" min="0" max="3000" step="100" value="300">
          <span aria-hidden="true"></span>
        </span>
      </label>
      <label>Jitter
        <span class="simulation-range">
          <input id="simulation-jitter" type="range" min="0" max="1000" step="50" value="0">
          <span aria-hidden="true"></span>
        </span>
      </label>
      <label>Stall chance per send
        <span class="simulation-range">
          <input id="simulation-stall-chance" type="range" min="0" max="100" value="0">
          <span aria-hidden="true"></span>
        </span>
      </label>
      <label>Disconnect chance per send
        <span class="simulation-range">
          <input id="simulation-disconnect-chance" type="range" min="0" max="100" value="0">
          <span aria-hidden="true"></span>
        </span>
      </label>
    </div>
    <label class="simulation-stall"><input id="simulation-stall-next" type="checkbox" disabled> Stall next echo</label>
    <div class="simulation-actions">
      <button id="simulation-disconnect" type="button" disabled>Disconnect</button>
      <button id="simulation-reset" type="button">Reset settings</button>
    </div>`
  details.querySelector('.session-caption').before(panel)

  const select = panel.querySelector('select')
  const ranges = [...panel.querySelectorAll('input[type="range"]')]
  const [delay, jitter, stall, disconnectChance] = ranges
  const stallNext = panel.querySelector('#simulation-stall-next')
  const disconnect = panel.querySelector('#simulation-disconnect')
  let offline = false

  function showValues () {
    const values = [`${delay.value} ms`, `±${jitter.value} ms`, `${stall.value}%`, `${disconnectChance.value}%`]
    const descriptions = [
      `${delay.value} milliseconds`,
      `plus or minus ${jitter.value} milliseconds`,
      `${stall.value} percent`,
      `${disconnectChance.value} percent`
    ]
    ranges.forEach((range, i) => {
      range.nextElementSibling.textContent = values[i]
      range.setAttribute('aria-valuetext', descriptions[i])
    })
  }

  function applyPreset (name) {
    select.value = name
    const wasOffline = offline
    offline = name === 'Offline'
    ranges.forEach((range, i) => {
      range.value = presets[name][i]
      range.disabled = offline
    })
    stallNext.checked = false
    showValues()
    if (offline !== wasOffline) onOffline(offline)
  }

  select.addEventListener('change', () => applyPreset(select.value))
  for (const range of ranges) {
    range.addEventListener('input', () => {
      select.value = 'Custom'
      if (stall.valueAsNumber + disconnectChance.valueAsNumber > 100) {
        const other = range === disconnectChance ? stall : disconnectChance
        other.value = 100 - range.valueAsNumber
      }
      showValues()
    })
  }
  disconnect.addEventListener('click', onDisconnect)
  panel.querySelector('#simulation-reset').addEventListener('click', () => applyPreset('Normal'))
  showValues()

  return {
    takeSettings () {
      const settings = {
        delay: delay.valueAsNumber,
        jitter: jitter.valueAsNumber,
        stall: stall.valueAsNumber,
        disconnect: disconnectChance.valueAsNumber,
        stallNext: stallNext.checked
      }
      stallNext.checked = false
      return settings
    },
    onConnectionState (state) {
      const open = state === 'connected' || state === 'stalled'
      stallNext.disabled = !open
      disconnect.disabled = !open && state !== 'connecting' && state !== 'reconnecting'
      if (!open) stallNext.checked = false
    },
    get offline () { return offline },
    onFault
  }
}
