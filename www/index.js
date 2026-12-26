// Cached versions of index.html still load this URL. Move those documents to
// the revalidated entry point once, even if an intermediary serves old HTML.
(function ({ location, URL }) {
  const current = new URL(location.href)
  if (current.searchParams.has('loopback')) return
  current.searchParams.set('loopback', '1')
  location.replace(current.href)
})(window)
