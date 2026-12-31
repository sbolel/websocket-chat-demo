import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'

const distDirectory = new URL('../dist', import.meta.url)
const siteDirectory = new URL('../dist/websocket-chat-demo', import.meta.url)
const site = new URL(`${siteDirectory.href}/`)
const www = new URL('../www/', import.meta.url)
const assets = [
  'styles.css',
  'chat.mjs',
  'connection.mjs',
  'delivery.mjs',
  'transcript.mjs',
  'simulation.mjs',
  'scheduler.mjs',
  'echo-worker.mjs',
  'controls.mjs'
]
const outputFiles = ['index.html', 'pages.mjs', ...assets]
const policy = "default-src 'none'; script-src 'self'; style-src 'self'; worker-src 'self'; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'"

function replaceOnce (html, source, replacement) {
  const index = html.indexOf(source)
  if (index === -1 || index !== html.lastIndexOf(source)) {
    throw new Error(`Expected one Pages HTML source marker: ${source}`)
  }
  return html.replace(source, replacement)
}

function pagesHtml (html) {
  html = replaceOnce(html, '<meta charset="utf-8">', `<meta charset="utf-8">\n    <meta http-equiv="Content-Security-Policy" content="${policy}">`)
  html = replaceOnce(html, 'A WebSocket echo chat demo', 'A browser-only echo chat and network simulator')
  html = replaceOnce(html, 'Loopback · WebSocket Chat', 'Loopback · Browser Simulation')
  html = replaceOnce(html, '<script src="./loopback.js" defer></script>', '<script type="module" src="./pages.mjs"></script>')
  html = replaceOnce(html, '<p>WebSocket echo demo</p>', '<p>Browser echo demo</p>')
  return replaceOnce(
    html,
    '<p>The server sends each message back to you.</p>',
    '<p class="simulation-notice" id="simulation-notice"><strong>Browser simulation</strong> · A Web Worker echoes messages in this tab. Run Loopback locally to use a real WebSocket.</p>'
  )
}

const [html, entry, ...contents] = await Promise.all([
  readFile(new URL('index.html', www), 'utf8'),
  readFile(new URL('../pages/pages.mjs', import.meta.url)),
  ...assets.map(asset => readFile(new URL(asset, www)))
])
const bundle = [pagesHtml(html), entry, ...contents]

for (const directory of [distDirectory, siteDirectory]) {
  await mkdir(directory, { recursive: true })
  if (!(await lstat(directory)).isDirectory()) throw new Error(`Expected a real output directory: ${directory.pathname}`)
}
for (const file of await readdir(site, { withFileTypes: true })) {
  if (!file.isFile() || !outputFiles.includes(file.name)) {
    throw new Error(`Unexpected entry in Pages output: ${file.name}`)
  }
}
await Promise.all(outputFiles.map((file, index) => writeFile(new URL(file, site), bundle[index])))
