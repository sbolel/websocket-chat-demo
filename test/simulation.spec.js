const defaults = { delay: 0, jitter: 0, stall: 0, disconnect: 0, stallNext: false }

let createEchoScheduler
let createSimulation

beforeAll(async () => {
  const scheduler = await import('../www/scheduler.mjs')
  const simulation = await import('../www/simulation.mjs')
  createEchoScheduler = scheduler.createEchoScheduler
  createSimulation = simulation.createSimulation
})

beforeEach(() => jest.useFakeTimers({ doNotFake: ['performance'] }))
afterEach(() => jest.useRealTimers())

describe('echo scheduler', () => {
  function setup (random = () => 0.5) {
    const events = []
    const scheduler = createEchoScheduler(message => events.push(message), { now: jest.now, random })
    return {
      events,
      send: (text, settings) => scheduler.enqueue({ text, settings: { ...defaults, ...settings }, sentAt: jest.now() })
    }
  }

  test('uses each send time and preserves FIFO when later replies are due first', () => {
    const { send, events } = setup()
    const settings = { delay: 200 }
    send('first', settings)
    settings.delay = 0
    jest.advanceTimersByTime(50)
    send('second', { delay: 25 })
    jest.advanceTimersByTime(50)
    send('third', { delay: 250 })
    jest.advanceTimersByTime(99)
    expect(events).toEqual([])
    jest.advanceTimersByTime(1)
    expect(events).toEqual([{ type: 'echo', text: 'first' }, { type: 'echo', text: 'second' }])
    jest.advanceTimersByTime(149)
    expect(events).toHaveLength(2)
    jest.advanceTimersByTime(1)
    expect(events[2]).toEqual({ type: 'echo', text: 'third' })
  })

  test('samples both ends of the jitter range and clamps negative delays to zero', () => {
    const random = jest.fn().mockReturnValueOnce(0).mockReturnValueOnce(0.5).mockReturnValue(0.99)
    const { send, events } = setup(random)
    send('zero', { delay: 50, jitter: 100 })
    send('positive', { delay: 50, jitter: 100 })
    jest.advanceTimersByTime(0)
    expect(events).toEqual([{ type: 'echo', text: 'zero' }])
    jest.advanceTimersByTime(147)
    expect(events).toHaveLength(1)
    jest.advanceTimersByTime(1)
    expect(events[1]).toEqual({ type: 'echo', text: 'positive' })
  })

  test('caps delay and jitter at their configured limits', () => {
    const { send, events } = setup(() => 0.9999)
    send('message', { delay: 8000, jitter: 8000 })
    jest.advanceTimersByTime(3999)
    expect(events).toEqual([])
    jest.advanceTimersByTime(1)
    expect(events).toEqual([{ type: 'echo', text: 'message' }])
  })

  test.each([
    [0, 0, 0, 'echo'],
    [0.2499, 25, 50, 'stall'],
    [0.25, 25, 50, 'disconnect'],
    [0.7499, 25, 50, 'disconnect'],
    [0.75, 25, 50, 'echo'],
    [0.9999, 70, 100, 'disconnect'],
    [0.9999, 100, 0, 'stall'],
    [0, 0, 100, 'disconnect']
  ])('assigns roll %f to the correct outcome at %i%% stall and %i%% disconnect', (roll, stall, disconnect, expected) => {
    const { send, events } = setup(() => roll)
    send('message', { stall, disconnect })
    jest.advanceTimersByTime(0)
    expect(events).toEqual([expect.objectContaining({ type: expected })])
  })

  test('a manual stall wins over random faults and holds later replies when it reaches the front', () => {
    const { send, events } = setup(() => 0.1)
    send('first', { delay: 250 })
    send('stalled', { disconnect: 100, stallNext: true })
    send('held')
    jest.advanceTimersByTime(249)
    expect(events).toEqual([])
    jest.advanceTimersByTime(1)
    expect(events).toEqual([{ type: 'echo', text: 'first' }, { type: 'stall', manual: true }])
    send('also held')
    jest.advanceTimersByTime(15000)
    expect(events).toHaveLength(2)
  })

  test('disconnect waits for older replies and drops all later replies', () => {
    const { send, events } = setup()
    send('first', { delay: 100 })
    send('disconnected', { disconnect: 100 })
    send('dropped')
    jest.advanceTimersByTime(99)
    expect(events).toEqual([])
    jest.advanceTimersByTime(1)
    expect(events).toEqual([{ type: 'echo', text: 'first' }, { type: 'disconnect' }])
    jest.advanceTimersByTime(1000)
    expect(events).toHaveLength(2)
  })
})

describe('worker connection', () => {
  let workers
  let workerDescriptor

  class FakeWorker extends EventTarget {
    constructor (url, options) {
      super()
      this.url = url
      this.options = options
      this.postMessage = jest.fn(data => structuredClone(data))
      this.terminate = jest.fn()
      workers.push(this)
    }

    receive (data) {
      this.dispatchEvent(new MessageEvent('message', { data }))
    }
  }

  function mockWorker (worker) {
    Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: worker })
  }

  beforeEach(() => {
    workers = []
    workerDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'Worker')
    mockWorker(FakeWorker)
  })

  afterEach(() => {
    if (workerDescriptor) Object.defineProperty(globalThis, 'Worker', workerDescriptor)
    else Reflect.deleteProperty(globalThis, 'Worker')
  })

  function setup () {
    const onState = jest.fn()
    const onOpen = jest.fn()
    const onText = jest.fn()
    const onClose = jest.fn()
    const onFault = jest.fn()
    const takeSettings = jest.fn().mockReturnValue({ ...defaults })
    const connection = createSimulation({ onState, onOpen, onText, onClose }, { takeSettings, onFault })
    return { connection, onState, onOpen, onText, onClose, onFault, takeSettings }
  }

  test('reports a failed handshake and reconnects on a fresh module worker', () => {
    const { connection, onState, onOpen, onText, onClose } = setup()
    connection.connect()
    const [first] = workers
    expect(first.url.pathname).toMatch(/\/www\/echo-worker\.mjs$/)
    expect(first.options).toEqual({ type: 'module' })
    expect(connection.socket.readyState).toBe(0)
    jest.advanceTimersByTime(9999)
    expect(onClose).not.toHaveBeenCalled()
    jest.advanceTimersByTime(1)
    expect(onState).toHaveBeenLastCalledWith('failed', expect.stringContaining('10 seconds'))
    expect(first.terminate).toHaveBeenCalledTimes(1)
    expect(connection.socket).toBeUndefined()

    connection.connect(true)
    connection.connect(true)
    expect(workers).toHaveLength(2)
    const [, second] = workers
    expect(onState).toHaveBeenLastCalledWith('reconnecting')
    first.receive({ type: 'ready' })
    expect(connection.socket.readyState).toBe(0)
    second.receive({ type: 'ready' })
    expect(onState).toHaveBeenLastCalledWith('connected')
    expect(connection.socket.readyState).toBe(1)
    expect(onOpen).not.toHaveBeenCalled()

    second.dispatchEvent(new Event('error'))
    expect(onState).toHaveBeenLastCalledWith('lost', expect.stringContaining('worker stopped'))
    connection.connect(true)
    const [, , third] = workers
    third.receive({ type: 'ready' })
    expect(onOpen).toHaveBeenCalledTimes(1)
    first.receive({ type: 'echo', text: 'stale first' })
    second.receive({ type: 'echo', text: 'stale second' })
    expect(onText).not.toHaveBeenCalled()
    jest.advanceTimersByTime(10000)
    expect(onState).toHaveBeenLastCalledWith('connected')
  })

  test('reports worker construction errors and permits another attempt', () => {
    const { connection, onClose, onState } = setup()
    mockWorker(class {
      constructor () { throw new Error('unavailable') }
    })
    connection.connect()
    expect(connection.socket).toBeUndefined()
    expect(onClose).not.toHaveBeenCalled()
    expect(onState).toHaveBeenLastCalledWith('failed', expect.stringContaining('start the simulation worker'))
    mockWorker(FakeWorker)
    connection.connect(true)
    workers[0].receive({ type: 'ready' })
    expect(onState).toHaveBeenLastCalledWith('connected')
  })

  test('accounts for UTF-8 bytes and snapshots settings only for accepted sends', () => {
    const { connection, onText, takeSettings } = setup()
    connection.connect()
    const { socket } = connection
    expect(() => socket.send('before ready')).toThrow('disconnected')
    const [worker] = workers
    worker.receive({ type: 'ready' })
    const settings = { ...defaults, delay: 150, stallNext: true }
    takeSettings.mockReturnValueOnce(settings)
    const text = 'é'.repeat(8192)
    for (let i = 0; i < 4; i += 1) socket.send(text)
    expect(socket.bufferedAmount).toBe(65536)
    expect(() => socket.send('é')).toThrow('queue is full')
    expect(() => socket.send(`${text}é`)).toThrow('size is invalid')
    expect(takeSettings).toHaveBeenCalledTimes(4)
    settings.delay = 0
    expect(worker.postMessage.mock.results[0].value).toEqual({
      type: 'send',
      text,
      bytes: 16384,
      settings: { ...defaults, delay: 150, stallNext: true },
      sentAt: expect.any(Number)
    })
    expect(worker.postMessage.mock.results[1].value.settings.stallNext).toBe(false)
    worker.receive({ type: 'accepted', bytes: 16384 })
    expect(socket.bufferedAmount).toBe(49152)
    socket.send('é')
    expect(socket.bufferedAmount).toBe(49154)
    worker.receive({ type: 'echo', text })
    expect(onText).toHaveBeenCalledWith(text)
  })

  test('bounds pending work after the worker buffer drains and clears it on close', () => {
    const { connection, onClose, onState, onFault } = setup()
    connection.connect()
    const [worker] = workers
    worker.receive({ type: 'ready' })
    const { socket } = connection
    for (let i = 0; i < 100; i += 1) {
      socket.send('x')
      worker.receive({ type: 'accepted', bytes: 1 })
    }
    expect(socket.bufferedAmount).toBe(0)
    expect(() => socket.send('x')).toThrow('queue is full')
    worker.receive({ type: 'echo', text: 'x' })
    expect(() => socket.send('x')).not.toThrow()
    worker.receive({ type: 'stall', manual: true })
    expect(onFault).toHaveBeenCalledWith('Stall next echo held this reply.')
    expect(onClose).not.toHaveBeenCalled()
    connection.disconnect('Delivery timed out.')
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onState).toHaveBeenLastCalledWith('lost', 'Delivery timed out.')
    expect(socket.readyState).toBe(3)
    expect(socket.bufferedAmount).toBe(0)
    expect(worker.terminate).toHaveBeenCalledTimes(1)
  })

  test('passes the simulated disconnect cause after closing and suppresses later events', () => {
    const { connection, onClose, onState, onText } = setup()
    connection.connect()
    const [worker] = workers
    worker.receive({ type: 'ready' })
    worker.receive({ type: 'disconnect' })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onState).toHaveBeenLastCalledWith('lost', expect.stringContaining('randomly disconnected'))
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(onState.mock.invocationCallOrder.at(-1))
    worker.receive({ type: 'echo', text: 'late' })
    expect(onText).not.toHaveBeenCalled()
    expect(worker.terminate).toHaveBeenCalledTimes(1)
  })
})
