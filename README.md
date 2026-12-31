# Loopback

[![Test](https://github.com/sbolel/websocket-chat-demo/actions/workflows/test.yml/badge.svg?branch=master)](https://github.com/sbolel/websocket-chat-demo/actions/workflows/test.yml)

Send a message and watch it come back to the same tab. Each tab has its own transcript.

- **Local WebSocket demo.** Run `yarn start` and open [localhost:8000](http://localhost:8000). The browser connects to the Node.js server using a real WebSocket. Inspect the frames in your browser’s Network panel.
- **[GitHub Pages simulator](https://sbolel.github.io/websocket-chat-demo/).** A dedicated Web Worker echoes messages inside the tab. Chat text stays in the browser. The controls simulate timing and failures so you can explore recovery without running a server.

## Try a failure

Start with **Normal** and send a message. Select **Stall next echo**, then send two more messages. The worker holds both replies to preserve their order. After 15 seconds the outstanding sends become unconfirmed. Reconnect and retry one message. The other stays unconfirmed, and any draft stays in the composer.

On small screens, expand **Simulation controls** to change the settings.

| Preset | Echo delay | Jitter | Stall chance | Disconnect chance |
| --- | ---: | ---: | ---: | ---: |
| Instant | 0 ms | 0 ms | 0% | 0% |
| Normal | 300 ms | 0 ms | 0% | 0% |
| Slow | 1,500 ms | ±250 ms | 0% | 0% |
| Unstable | 800 ms | ±500 ms | 15% | 10% |

**Offline** disconnects immediately. Choose an online preset and reconnect to continue.
Jitter varies each delay, with a minimum of zero. Each send or retry uses the current settings and gets one outcome. A manual stall takes priority over random failures. Reset settings to return to Normal, or reload to start a new session.

## Prerequisites

Use [Node.js](https://nodejs.org/en/) 24.15 or later in the 24.x line, or Node.js 26. The repository includes [Yarn](https://yarnpkg.com/) 4.19.0. Run it with `node .yarn/releases/yarn-4.19.0.cjs` if Yarn is unavailable on your PATH.

## Getting Started

`yarn install --immutable` - install dependencies

`yarn test` - run lint and tests and report coverage

`yarn playwright install chromium` - install Chromium for the browser suite

`yarn test:browser` - build the Pages site and run Chromium tests against both the local app and the staged site

`yarn lint` - check source style without editing files. Run `yarn lint:fix` to apply fixes.

`yarn debug` - start server for development, and open client app in default browser

`yarn start` - start the local HTTP and WebSocket servers

## Preview and publish the Pages site

Run `yarn build:pages` to stage the site in `dist/websocket-chat-demo/`. Serve the parent directory to preserve the project path. For example, with Python 3 installed, run the following command and open the [local Pages preview](http://127.0.0.1:8001/websocket-chat-demo/).

```sh
python3 -m http.server 8001 --bind 127.0.0.1 --directory dist
```

When updating `actions/upload-pages-artifact` or `actions/deploy-pages`, verify the release tag and add the new full commit SHA to the repository’s Actions allowlist before pushing the workflow change. GitHub checks both references before starting any jobs, even on pull requests that skip deployment.

In the repository’s **Settings → Pages**, select **GitHub Actions** as the source. Restrict the `github-pages` environment to the `master` branch.

Pull requests run checks only. A push to `master` automatically publishes the tested site after both Node.js jobs and Chromium pass. To rerun the checks and deployment manually, choose **Actions → Test → Run workflow** on `master`. Confirm the deployment URL in the workflow, reload it, and try the failure exercise above.

## Message limits

The chat composer accepts up to 16 KiB of UTF-8 text per message. It pauses
sending when the next message would take the WebSocket's outbound buffer
over 64 KiB or when 100 sends are waiting for echoes. The draft stays in
the composer while sending is paused.

The browser retains up to 300 transcript entries, including reconnect
separators. It clears the oldest settled entries first, including older
unconfirmed messages and their retry buttons. Page session totals survive
transcript trimming.

Both server listeners accept text and binary messages up to 1 MiB and
echo supported frames unchanged. Oversize messages close the socket with
WebSocket code 1009. Server logs include frame types, byte counts, and
close and error codes.

## Dependency resolutions

Jest’s coverage and reporting tools and nodemon still declare affected `glob` or `minimatch` ranges. Yarn resolves only those ranges to patched versions. Remove each resolution when its parent accepts a patched release, then rerun Jest coverage and the debug restart check.
