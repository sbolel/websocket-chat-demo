/* eslint-env jest */
const chalk = require('chalk').default
const log = require('../lib/log')

describe.each([0, 1])('log with Chalk color level %i', level => {
  let previousLevel

  beforeEach(() => {
    previousLevel = chalk.level
    chalk.level = level
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'debug').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    chalk.level = previousLevel
    jest.restoreAllMocks()
  })

  test('logs the key and message', () => {
    log('test', 'message')
    expect(console.log).toHaveBeenCalledWith(`  ${chalk.white.bold('test')} : ${chalk.cyan('message')}`)
  })

  test('logs debug messages in grey', () => {
    log.debug('test', 'message')
    expect(console.debug).toHaveBeenCalledWith(`  ${chalk.grey('test')} : ${chalk.grey('message')}`)
  })

  test('logs errors in red', () => {
    log.error('test', 'message')
    expect(console.error).toHaveBeenCalledWith(`  ${chalk.black.bgRed.bold('test')} : ${chalk.red('message')}`)
  })
})
