/** @module ws/www/loopback */

(function ({ document, location }) {
  function showStartupError (state, label, instruction) {
    document.getElementById('connection-status').dataset.state = state
    document.getElementById('connection-label').textContent = label
    document.getElementById('composer-hint').textContent = instruction
    document.getElementById('endpoint').textContent = 'Unavailable'
  }

  if (!['http:', 'https:'].includes(location.protocol) || !location.host) {
    showStartupError('local', 'Local server required', 'Run yarn start and open http://localhost:8000 in your browser.')
    return
  }

  import('./chat.mjs').then(({ startChat }) => startChat()).catch(() => {
    showStartupError('failed', 'Chat could not load', 'Reload the page to try again.')
  })
})(window)
