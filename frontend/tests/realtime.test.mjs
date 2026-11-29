import assert from 'node:assert/strict'
import test from 'node:test'
import { connectVoice } from '../src/voice/realtime.ts'

class BrowserEvents extends EventTarget {
  emit(type, fields = {}) {
    const event = Object.assign(new Event(type), fields)
    this[`on${type}`]?.(event)
    this.dispatchEvent(event)
  }
}

function replaceGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, value })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else delete globalThis[name]
  })
}

function mockBrowser(t, getUserMedia) {
  const microphone = { enabled: true, stop: t.mock.fn() }
  const stream = { getTracks: () => [microphone], getAudioTracks: () => [microphone] }
  const audio = Object.assign(new BrowserEvents(), {
    muted: false, srcObject: null, play: t.mock.fn(async () => {}), pause: t.mock.fn(),
  })
  const channel = Object.assign(new BrowserEvents(), {
    readyState: 'open',
    sent: [],
    send(value) { this.sent.push(JSON.parse(value)) },
    close() { this.readyState = 'closed' },
    receive(type, fields = {}) { this.emit('message', { data: JSON.stringify({ type, ...fields }) }) },
  })
  const peer = Object.assign(new BrowserEvents(), {
    connectionState: 'new',
    iceGatheringState: 'complete',
    createDataChannel: () => channel,
    addTrack: t.mock.fn(),
    createOffer: async () => ({ type: 'offer', sdp: 'offer-sdp' }),
    async setLocalDescription(description) { this.localDescription = description },
    async setRemoteDescription(description) { this.remoteDescription = description },
    close() { this.connectionState = 'closed' },
  })
  replaceGlobal(t, 'RTCPeerConnection', function () { return peer })
  replaceGlobal(t, 'Audio', function () { return audio })
  replaceGlobal(t, 'navigator', { mediaDevices: { getUserMedia: () => getUserMedia ? getUserMedia(stream) : Promise.resolve(stream) } })
  t.mock.method(console, 'debug', () => {})
  t.mock.method(console, 'info', () => {})
  return { audio, channel, microphone, peer }
}

function start(t, { history = [], getUserMedia, answer = async () => 'answer-sdp' } = {}) {
  const browser = mockBrowser(t, getUserMedia)
  const callbacks = Object.fromEntries(['state', 'turns', 'error', 'notice'].map((name) => [name, t.mock.fn()]))
  const requestAnswer = t.mock.fn(answer)
  const voice = connectVoice(history, false, callbacks, requestAnswer)
  t.after(() => voice.close(false))
  const last = (name) => callbacks[name].mock.calls.at(-1)?.arguments[0]
  return { ...browser, callbacks, requestAnswer, voice, last }
}

async function waitFor(check) {
  for (let attempt = 0; attempt < 20 && !check(); attempt++) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(check(), 'condition was not reached')
}

test('sends the offer to the backend, applies the answer and opens the mic on session.started', async (t) => {
  const { peer, microphone, channel, requestAnswer, last } = start(t)
  await waitFor(() => peer.remoteDescription)
  assert.equal(requestAnswer.mock.calls[0].arguments[0], 'offer-sdp')
  assert.deepEqual(peer.remoteDescription, { type: 'answer', sdp: 'answer-sdp' })
  assert.equal(microphone.enabled, false)
  channel.receive('session.started')
  assert.equal(microphone.enabled, true)
  assert.equal(last('state').phase, 'ready')
})

test('groups transcript deltas into alternating turns after the history', async (t) => {
  const history = [{ id: 1, role: 'student', text: 'Hi' }, { id: 2, role: 'patient', text: 'Hello' }]
  const { peer, channel, last } = start(t, { history })
  await waitFor(() => peer.remoteDescription)
  channel.receive('session.started')
  channel.receive('session.input_transcript.delta', { delta: 'Do you ' })
  channel.receive('session.input_transcript.delta', { delta: 'smoke?' })
  channel.receive('session.output_transcript.delta', { delta: 'Now and ' })
  channel.receive('session.output_transcript.delta', { delta: 'then.' })
  const turns = last('turns')
  assert.deepEqual(turns.map(({ id, role, text }) => ({ id, role, text })), [
    ...history,
    { id: 3, role: 'student', text: 'Do you smoke?' },
    { id: 4, role: 'patient', text: 'Now and then.' },
  ])
  assert.equal(typeof turns[3].latency_ms, 'number')
  assert.equal(last('state').speaking, true)
  assert.equal(last('state').caption, 'Now and then.')
})

test('close asks Live to end the session', async (t) => {
  const { peer, channel, voice } = start(t)
  await waitFor(() => peer.remoteDescription)
  channel.receive('session.started')
  voice.close()
  assert.deepEqual(channel.sent.at(-1), { type: 'session.close' })
})

test('reports microphone permission denial without contacting the backend', async (t) => {
  const denied = () => Promise.reject(new DOMException('denied', 'NotAllowedError'))
  const { requestAnswer, callbacks, last } = start(t, { getUserMedia: denied })
  await waitFor(() => callbacks.error.mock.callCount() > 0)
  assert.equal(requestAnswer.mock.callCount(), 0)
  assert.match(last('error'), /Allow microphone access/)
})

test('shows the backend error when the session cannot start', async (t) => {
  const { callbacks, last } = start(t, { answer: async () => { throw new Error('OpenAI rejected the voice session (HTTP 400)') } })
  await waitFor(() => callbacks.error.mock.callCount() > 0)
  assert.equal(last('error'), 'OpenAI rejected the voice session (HTTP 400)')
})

test('typed text is not sent during live voice', async (t) => {
  const { voice, last } = start(t)
  assert.equal(voice.sendText('hello'), false)
  assert.match(last('notice'), /End voice to type/)
})
