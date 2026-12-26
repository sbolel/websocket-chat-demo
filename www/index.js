// Cached versions of index.html still load this URL. Move those documents to
// the revalidated entry point once, even if an intermediary serves old HTML.
(function ({ document, location, URL }) {
  for (const form of document.forms) {
    form.addEventListener('submit', event => event.preventDefault())
    for (const control of form.elements) control.disabled = true
  }
  const current = new URL(location.href)
  if (current.searchParams.has('loopback')) {
    current.pathname = current.pathname === '/index.html' ? '/' : '/index.html'
    const recovery = document.createElement('p')
    const link = document.createElement('a')
    link.href = current.href
    link.textContent = 'Open Loopback'
    recovery.append('This copy of the chat page is out of date. ', link)
    document.body.append(recovery)
    return
  }
  current.searchParams.set('loopback', '1')
  location.replace(current.href)
})(window)
