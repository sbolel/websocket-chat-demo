try {
  const [{ startChat }, { createSimulation }, { createControls }] = await Promise.all([
    import('./chat.mjs'),
    import('./simulation.mjs'),
    import('./controls.mjs')
  ])
  startChat({ createSimulation, createControls })
} catch {
  document.getElementById('connection-status').dataset.state = 'failed'
  document.getElementById('connection-label').textContent = 'Browser simulation could not load'
  document.getElementById('composer-hint').textContent = 'Reload the page to try again.'
  document.getElementById('endpoint').textContent = 'Unavailable'
}
