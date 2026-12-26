const { defineConfig } = require('@playwright/test')

module.exports = defineConfig({
  testDir: './browser',
  testMatch: '**/*.pw.cjs',
  reporter: 'list',
  use: { browserName: 'chromium' }
})
