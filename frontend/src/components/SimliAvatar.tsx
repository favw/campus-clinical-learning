import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react'
import { LogLevel, SimliClient } from 'simli-client'
import { Resampler } from '../avatar/resample'
import type { Emotion, PatientCase } from '../types'

// Photo-realistic talking avatar (Simli). We generate the patient's voice with
// emotion (OpenAI TTS via /api/tts), stream it into Simli, and Simli streams
// back a lip-synced face. The mood is only heard and seen, never written.

export interface AvatarHandle {
  /** Speak a reply with the given emotion. Resolves once the audio has been sent. */
  speak: (text: string, emotion: Emotion) => Promise<void>
  /** Stop talking immediately (student interrupts) */
  interrupt: () => void
}

const CHUNK = 6000 // bytes; Simli recommends ~6000-byte PCM16 chunks
const RETRIES = 5 // Simli refuses a new session while the last one is still closing
const RETRY_MS = 3000
let closing: Promise<unknown> = Promise.resolve() // the session being closed, shared across mounts

export default function SimliAvatar({
  patient,
  ref,
  onSpeakingChange,
  onUnavailable,
  className = '',
}: {
  patient: PatientCase & { avatar: NonNullable<PatientCase['avatar']> }
  ref?: Ref<AvatarHandle>
  onSpeakingChange?: (speaking: boolean) => void
  /** Called if the avatar session can't start (e.g. quota, network): the page falls back */
  onUnavailable?: (reason: string) => void
  className?: string
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const clientRef = useRef<SimliClient | null>(null)
  const ttsAbort = useRef<AbortController | null>(null)
  const [state, setState] = useState<'connecting' | 'live' | 'error'>('connecting')

  // One Simli session per patient (free tier allows one at a time).
  // The page remounts this component per patient (key), so state starts fresh.
  useEffect(() => {
    let cancelled = false
    let client: SimliClient | null = null
    const close = () => {
      const c = client
      client = null
      clientRef.current = null
      if (c) closing = c.stop().catch(() => {})
    }
    window.addEventListener('pagehide', close) // free the session on reload, or Simli keeps it busy
    ;(async () => {
      // Free plan: one session at a time. Wait for the previous one to close, retry if Simli is still busy.
      for (let attempt = 1; !cancelled; attempt++) {
        try {
          await closing
          const r = await fetch('/api/avatar/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ faceId: patient.avatar.face_id }),
          })
          const data = await r.json()
          if (!r.ok) throw new Error(data.error ?? `token ${r.status}`)
          if (cancelled) return
          client = new SimliClient(data.session_token, videoRef.current!, audioRef.current!, null, LogLevel.ERROR)
          client.on('speaking', () => onSpeakingChange?.(true))
          client.on('silent', () => onSpeakingChange?.(false))
          client.on('error', (d) => console.warn('[simli]', d))
          clientRef.current = client
          await client.start()
          if (!cancelled) setState('live')
          return
        } catch (e) {
          if (cancelled) return
          close()
          if (attempt >= RETRIES) {
            setState('error')
            onUnavailable?.((e as Error).message)
            return
          }
          await new Promise((r) => setTimeout(r, RETRY_MS))
        }
      }
    })()
    return () => {
      cancelled = true
      ttsAbort.current?.abort()
      window.removeEventListener('pagehide', close)
      close()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [patient.avatar.face_id])

  useImperativeHandle(ref, () => ({
    async speak(text, emotion) {
      const client = clientRef.current
      if (!client) return
      ttsAbort.current?.abort()
      const abort = new AbortController()
      ttsAbort.current = abort
      const r = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, emotion, voice: patient.voice.voice, persona: patient.voice.instructions }),
        signal: abort.signal,
      })
      if (!r.ok || !r.body) throw new Error(`TTS ${r.status}`)
      const resampler = new Resampler()
      const reader = r.body.getReader()
      let pending = new Uint8Array(0)
      for (;;) {
        const { done, value } = await reader.read()
        if (done || abort.signal.aborted) break
        const pcm16k = resampler.push(value)
        const joined = new Uint8Array(pending.length + pcm16k.length)
        joined.set(pending)
        joined.set(pcm16k, pending.length)
        let off = 0
        for (; off + CHUNK <= joined.length; off += CHUNK) client.sendAudioData(joined.slice(off, off + CHUNK))
        pending = joined.slice(off)
      }
      if (pending.length && !abort.signal.aborted) client.sendAudioData(pending)
    },
    interrupt() {
      ttsAbort.current?.abort()
      clientRef.current?.ClearBuffer()
      onSpeakingChange?.(false)
    },
  }))

  return (
    <div className={`relative aspect-[4/5] overflow-hidden rounded-3xl bg-line ${className}`}>
      <video ref={videoRef} autoPlay playsInline className="h-full w-full object-cover" aria-label={patient.patient_name} />
      <audio ref={audioRef} autoPlay />
      {state === 'connecting' && (
        <div className="absolute inset-0 grid place-items-center text-sm text-muted">Connecting to {patient.patient_name.split(' ')[0]}…</div>
      )}
    </div>
  )
}
