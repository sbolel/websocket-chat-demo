# @sbolel/ws

[![build](https://github.com/sbolel/ws/workflows/Node.js%20CI%20Using%20Yarn/badge.svg?branch=master)](https://github.com/sbolel/ws/actions?query=workflow%3A%22Node.js+CI+Using+Yarn%22)

Demo WebSocket implementation for sending messages between server & client.

## Prerequisites

Use [Node.js](https://nodejs.org/en/) 24.15 or later in the 24.x line, or Node.js 26. The repository includes [Yarn](https://yarnpkg.com/) 4.19.0. Run it with `node .yarn/releases/yarn-4.19.0.cjs` if Yarn is unavailable on your PATH.

## Getting Started

`yarn install --immutable` - install dependencies

`yarn test` - run lint and tests and report coverage

`yarn playwright install chromium` - install Chromium for the browser suite

`yarn test:browser` - run the browser suite against test-owned local servers

`yarn lint` - check source style without editing files. Run `yarn lint:fix` to apply fixes.

`yarn debug` - start server for development, and open client app in default browser

`yarn start` - start server for production

## Dependency resolutions

Jest’s coverage and reporting tools and nodemon still declare affected `glob` or `minimatch` ranges. Yarn resolves only those ranges to patched versions. Remove each resolution when its parent accepts a patched release, then rerun Jest coverage and the debug restart check.
