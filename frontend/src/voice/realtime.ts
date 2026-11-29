// Patient voice with OpenAI Live (gpt-live-1) over WebRTC.
// The browser's SDP offer goes to our backend, which starts the Live session and returns OpenAI's answer.
// Live sends transcripts as deltas without turn boundaries, so turns are built by grouping
// consecutive deltas per speaker. "Listening"/"speaking" are inferred from recent deltas.
import type { Turn } from '../types'

export interface VoiceState {
  phase: 'connecting' | 'ready'
  listening: boolean
  responding: boolean
  speaking: boolean
  pendingTranscripts: boolean
  caption: string
  playbackBlocked: boolean
}

interface VoiceCallbacks {
  state: (state: VoiceState) => void
  turns: (turns: Turn[]) => void
  error: (message: string) => void
  notice: (message: string) => void
}

interface VoiceSession {
  close: (preserveTranscript?: boolean) => void
  sendText: (text: string) => boolean
  setMuted: (muted: boolean) => void
  play: () => void
}

type LiveEvent =
  | { type: 'session.started' }
  | { type: 'session.input_transcript.delta' | 'session.output_transcript.delta'; delta: string }
  | { type: 'session.usage.updated'; usage: Usage }
  | { type: 'session.closed'; reason: string; usage: Usage }
  | { type: 'error'; error: { code?: string; message?: string; param?: string } }

interface Usage { seconds: number; active_seconds?: number; paused_seconds?: number }

// USD per minute for gpt-live-1 (active / standby), from developers.openai.com/api/docs/pricing, 2026-11-28
const ACTIVE_USD_PER_MIN = 0.05
const PAUSED_USD_PER_MIN = 0.02
// No speech start/stop events in Live over WebRTC: a speaker counts as active this long after its last delta
const ACTIVE_MS = 1200

export const connectingVoice: VoiceState = {
  phase: 'connecting', listening: false, responding: false, speaking: false,
  pendingTranscripts: false, caption: '', playbackBlocked: false,
}

const logCost = (u: Usage) => {
  const active = u.active_seconds ?? u.seconds
  const paused = u.paused_seconds ?? 0
  const usd = (active * ACTIVE_USD_PER_MIN + paused * PAUSED_USD_PER_MIN) / 60
  console.info(`[live] voice session ${Math.round(u.seconds)} s billed ≈ $${usd.toFixed(3)}`)
}

export function connectVoice(
  history: Turn[],
  muted: boolean,
  callbacks: VoiceCallbacks,
  requestAnswer: (offerSdp: string, signal: AbortSignal) => Promise<string>,
): VoiceSession {
  const abort = new AbortController()
  const peer = new RTCPeerConnection()
  const channel = peer.createDataChannel('oai-events')
  const audio = new Audio()
  audio.autoplay = true
  audio.muted = muted

  const state = { ...connectingVoice }
  const live: { role: Turn['role']; text: string; latency_ms?: number }[] = []
  let mic: MediaStreamTrack | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  let ticker: ReturnType<typeof setInterval> | undefined
  let lastInput = 0
  let lastOutput = 0

  const publish = () => callbacks.turns([
    ...history,
    ...live.filter((t) => t.text.trim()).map((t, i) => ({
      id: history.length + i + 1, role: t.role, text: t.text.trim(), latency_ms: t.latency_ms,
      source: 'voice' as const,
    })),
  ])

  const emit = () => {
    const now = performance.now()
    const current = live.at(-1)
    state.listening = now - lastInput < ACTIVE_MS
    state.speaking = now - lastOutput < ACTIVE_MS
    state.responding = state.speaking
    state.caption = state.speaking && current?.role === 'patient' ? current.text : ''
    callbacks.state({ ...state })
  }

  const append = (role: Turn['role'], delta: string) => {
    const now = performance.now()
    const current = live.at(-1)
    if (current?.role === role) current.text += delta
    else {
      const previous = current?.role === 'student' ? current : undefined
      live.push({ role, text: delta, latency_ms: previous ? Math.round(now - lastInput) : undefined })
    }
    if (role === 'student') lastInput = now
    else lastOutput = now
    publish()
  }

  const teardown = () => {
    clearTimeout(timeout)
    clearInterval(ticker)
    mic?.stop()
    channel.close()
    peer.close()
    audio.pause()
    audio.srcObject = null
  }

  const close = (preserveTranscript = true) => {
    if (abort.signal.aborted) return
    abort.abort()
    if (mic) mic.enabled = false
    if (preserveTranscript) publish()
    if (channel.readyState === 'open') {
      // Ask Live to finish (final usage arrives in session.closed), then hang up shortly after
      try { channel.send(JSON.stringify({ type: 'session.close' })) } catch { /* already closing */ }
      setTimeout(teardown, 1500)
    } else teardown()
  }

  const fail = (message: string) => {
    if (abort.signal.aborted) return
    close(true)
    callbacks.error(message)
  }

  const play = () => {
    if (!audio.srcObject) return
    void audio.play().then(() => {
      state.playbackBlocked = false
      if (!abort.signal.aborted) emit()
    }).catch(() => {
      state.playbackBlocked = true
      if (!abort.signal.aborted) emit()
    })
  }

  channel.onmessage = ({ data }: MessageEvent<string>) => {
    const event = JSON.parse(data) as LiveEvent
    console.debug('[live]', event.type, event) // debug: every Live event, in order
    switch (event.type) {
      case 'session.started':
        clearTimeout(timeout)
        state.phase = 'ready'
        if (mic) mic.enabled = true
        ticker = setInterval(() => { if (!abort.signal.aborted) emit() }, 250)
        break
      case 'session.input_transcript.delta':
        if (abort.signal.aborted) break
        callbacks.notice('')
        append('student', event.delta)
        break
      case 'session.output_transcript.delta':
        if (abort.signal.aborted) break
        append('patient', event.delta)
        break
      case 'session.usage.updated':
        logCost(event.usage)
        break
      case 'session.closed':
        logCost(event.usage)
        if (!abort.signal.aborted) {
          fail(event.reason === 'expired' ? 'The voice session reached its time limit. Start voice again.'
            : event.reason === 'content' ? 'The voice session was stopped by a safety filter.'
            : 'The patient voice session ended.')
        }
        return
      case 'error':
        console.error('[live] error', event.error)
        callbacks.notice(`Voice error: ${event.error?.message ?? event.error?.code ?? 'unknown'}`)
        return
      default:
        return
    }
    if (!abort.signal.aborted) emit()
  }

  channel.onclose = () => fail('The patient voice connection closed.')
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed') fail('The patient voice connection failed.')
  }
  peer.ontrack = ({ streams, track }) => {
    if (abort.signal.aborted) return
    audio.srcObject = streams[0] ?? new MediaStream([track])
    play()
  }

  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true } })
      if (abort.signal.aborted) {
        stream.getTracks().forEach((track) => track.stop())
        return
      }
      mic = stream.getAudioTracks()[0]
      mic.enabled = false // on once Live confirms session.started
      mic.onended = () => fail('The microphone disconnected.')
      timeout = setTimeout(() => fail('Connecting patient voice timed out.'), 20_000)
      peer.addTrack(mic, stream)
      await peer.setLocalDescription(await peer.createOffer())
      // Live expects the complete offer: wait for ICE gathering (capped at 3 s)
      await new Promise<void>((resolve) => {
        if (peer.iceGatheringState === 'complete') return resolve()
        const done = setTimeout(resolve, 3000)
        peer.addEventListener('icegatheringstatechange', () => {
          if (peer.iceGatheringState === 'complete') { clearTimeout(done); resolve() }
        })
      })
      const answer = await requestAnswer(peer.localDescription?.sdp ?? '', abort.signal)
      if (abort.signal.aborted) return
      await peer.setRemoteDescription({ type: 'answer', sdp: answer })
    } catch (error) {
      if (abort.signal.aborted) return
      fail(error instanceof DOMException && error.name === 'NotAllowedError'
        ? 'Allow microphone access to start voice, or type your question.'
        : error instanceof Error ? error.message : 'Could not start patient voice.')
    }
  }
  queueMicrotask(() => { void start() })

  return {
    close,
    sendText() {
      // Live has no frontend event for typed user text without delegation: end voice to type
      callbacks.notice('Typing is paused during live voice. End voice to type a question.')
      return false
    },
    setMuted(value) {
      audio.muted = value
      if (!value) play()
    },
    play,
  }
}
