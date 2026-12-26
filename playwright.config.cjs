const { defineConfig } = require('@playwright/test')
const process = require('node:process')

module.exports = defineConfig({
  testDir: './browser',
  testMatch: '**/*.pw.cjs',
  reporter: 'list',
  use: {
    browserName: 'chromium',
    trace: process.env.CI ? 'retain-on-failure' : 'off',
    screenshot: process.env.CI ? 'only-on-failure' : 'off'
  }
})
