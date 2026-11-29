import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useRef, useState } from 'react'
import { Mic, MicOff, Plus, Send, Square } from 'lucide-react'
import { listCases, recordEmotionTimeline, sendToPatient } from '../api/client'
import AvatarStage from '../components/AvatarStage'
import OrbAvatar from '../components/OrbAvatar'
import type { AvatarHandle } from '../components/SimliAvatar'
import Transcript from '../components/Transcript'
import { useRealtimeVoice } from '../hooks/useRealtimeVoice'
import { isInterviewGoodbye } from '../interviewClosing'
import type { Emotion, PatientCase, Turn } from '../types'
import CaseCreator from './CaseCreator'
import Review from './Review'

const SimliAvatar = lazy(() => import('../components/SimliAvatar'))

export default function Practice() {
  const [cases, setCases] = useState<PatientCase[]>([])
  const [patient, setPatient] = useState<PatientCase>()
  const [turns, setTurns] = useState<Turn[]>([])
  const [voiceMood, setVoiceMood] = useState<{ turnId: number; emotion: Emotion }>()
  const [view, setView] = useState<'consult' | 'review' | 'create'>('consult')
  const [draft, setDraft] = useState('')
  const [thinking, setThinking] = useState(false)
  const [error, setError] = useState('')
  const voice = useRealtimeVoice(setTurns)
  const stopVoice = voice.stop
  const textRequest = useRef<AbortController | null>(null)

  // Simli mode: a talking face instead of the orb, off by default, remembered in this browser.
  // The face speaks typed replies only; during a Realtime voice session the orb is shown.
  const [realistic, setRealistic] = useState(() => localStorage.getItem('clinicatrace.realistic') === '1')
  const [avatarKeys, setAvatarKeys] = useState(false)
  const [avatarFailed, setAvatarFailed] = useState(false)
  const [avatarSpeaking, setAvatarSpeaking] = useState(false)
  const avatarRef = useRef<AvatarHandle>(null)
  useEffect(() => {
    fetch('/api/avatar/status')
      .then((r) => r.json())
      .then((s: { avatar: boolean; tts: boolean }) => setAvatarKeys(s.avatar && s.tts))
      .catch(() => setAvatarKeys(false)) // e.g. production build without the dev API
  }, [])
  const liveAvatar = realistic && avatarKeys && !avatarFailed && patient?.avatar?.provider === 'simli' && !voice.state
  // Stops the Simli face mid-sentence (live voice is stopped with the mic button)
  const stopTalking = useCallback(() => {
    avatarRef.current?.interrupt()
    setAvatarSpeaking(false)
  }, [])
  const endInterview = useCallback(() => {
    stopVoice()
    stopTalking()
    setView('review')
  }, [stopVoice, stopTalking])

  const voiceReady = voice.state?.phase === 'ready'
  const voiceActive = Boolean(voice.state?.listening || voice.state?.responding ||
    voice.state?.speaking || voice.state?.pendingTranscripts)
  useEffect(() => {
    if (view !== 'consult' || !voiceReady || voiceActive) return
    const lastStudent = turns.findLast((turn) => turn.role === 'student')
    if (lastStudent?.source !== 'voice' || !isInterviewGoodbye(lastStudent.text)) return
    const timer = window.setTimeout(endInterview, 800)
    return () => window.clearTimeout(timer)
  }, [endInterview, turns, view, voiceActive, voiceReady])
  const lastPatient = turns.findLast((turn) => turn.role === 'patient')
  const voiceReplyId = lastPatient?.source === 'voice' ? lastPatient.id : undefined
  const voiceReplyText = voiceReplyId === undefined ? undefined : lastPatient?.text
  const caseId = patient?.id
  const updateVoiceMood = useEffectEvent(async (id: string, turnId: number, signal: AbortSignal) => {
    const replyIndex = turns.findIndex((turn) => turn.id === turnId)
    const recent = turns.slice(Math.max(0, replyIndex - 5), replyIndex + 1)
    try {
      const { observations } = await recordEmotionTimeline(id, recent, signal, turnId)
      const mood = observations.find((observation) => observation.turn_id === turnId)?.emotion
      if (!signal.aborted && mood) setVoiceMood({ turnId, emotion: mood })
    } catch (error) {
      if (!signal.aborted) console.warn('[avatar] could not update voice mood:', error)
    }
  })

  useEffect(() => {
    if (view !== 'consult' || !voiceReady || !caseId || voiceReplyId === undefined || !voiceReplyText) return
    const request = new AbortController()
    const timer = window.setTimeout(() => { void updateVoiceMood(caseId, voiceReplyId, request.signal) }, 650)
    return () => {
      window.clearTimeout(timer)
      request.abort()
    }
  }, [caseId, view, voiceReady, voiceReplyId, voiceReplyText])

  const toggleRealistic = () => {
    stopTalking()
    localStorage.setItem('clinicatrace.realistic', realistic ? '0' : '1')
    setRealistic(!realistic)
    setAvatarFailed(false) // give the face another try
  }

  // Esc stops the patient mid-sentence
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && stopTalking()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const reset = (p: PatientCase) => {
    voice.stop(false)
    stopTalking()
    textRequest.current?.abort()
    textRequest.current = null
    setPatient(p)
    setTurns([])
    setVoiceMood(undefined)
    setView('consult')
    setDraft('')
    setError('')
    setThinking(false)
  }

  useEffect(() => {
    let cancelled = false
    listCases().then((cs) => {
      if (cancelled) return
      setCases(cs) // every patient in cases/, including ones saved from "+ New patient"
      const wanted = new URLSearchParams(window.location.search).get('patient')
      setPatient(cs.find((c) => c.id === wanted) ?? cs[0])
    }).catch((e: Error) => {
      if (!cancelled) setError(e.message)
    })
    return () => {
      cancelled = true
      textRequest.current?.abort()
    }
  }, [])

  const send = async () => {
    const text = draft.trim()
    if (!patient || !text || textRequest.current) return
    setError('')
    if (isInterviewGoodbye(text)) {
      endInterview()
      setTurns((previous) => [...previous, { id: previous.length + 1, role: 'student', text }])
      setDraft('')
      return
    }
    const sentByVoice = voice.sendText(text)
    if (sentByVoice !== undefined) {
      if (sentByVoice) setDraft('')
      return
    }
    const request = new AbortController()
    textRequest.current = request
    const studentTurn: Turn = { id: turns.length + 1, role: 'student', text }
    const withStudent = [...turns, studentTurn]
    setTurns(withStudent)
    setDraft('')
    setThinking(true)
    const t0 = performance.now()
    try {
      const r = await sendToPatient(patient, turns, text, request.signal)
      if (request.signal.aborted) return
      const patientTurn: Turn = {
        id: withStudent.length + 1,
        role: 'patient',
        text: r.reply,
        emotion: r.current_emotion,
        latency_ms: Math.round(performance.now() - t0),
        revealed_fact_ids: r.revealed_fact_ids,
        deflected_fact_ids: r.deflected_fact_ids,
      }
      setTurns([...withStudent, patientTurn])
      if (liveAvatar) {
        avatarRef.current?.speak(r.reply, r.current_emotion).catch((err) => console.warn('[avatar] speak failed:', err))
      }
    } catch (e) {
      if (request.signal.aborted) return
      setTurns(turns)
      setDraft(text)
      setError((e as Error).message)
    } finally {
      if (textRequest.current === request) {
        textRequest.current = null
        setThinking(false)
      }
    }
  }

  if (!patient) return <p className={error ? 'text-error' : 'text-muted'}>{error || 'Loading patient…'}</p>

  if (view === 'create') {
    return (
      <CaseCreator
        onCancel={() => setView('consult')}
        onSaved={(saved) => {
          setCases((cs) => [...cs, saved])
          reset(saved)
        }}
      />
    )
  }

  if (view === 'review') {
    return (
      <Review
        patient={patient}
        turns={turns}
        onRestart={() => reset(patient)}
        onSwitch={() => reset(cases.find((c) => c.id !== patient.id) ?? patient)}
      />
    )
  }


  const switchTo = (c: PatientCase) => {
    if (c.id === patient.id) return
    if (turns.length && !confirm(`Start over with ${c.patient_name}? This conversation will be lost.`)) return
    reset(c)
  }

  const first = patient.patient_name.split(' ')[0]
  const replies = turns.filter((t) => t.role === 'patient')
  const lastTaggedReply = replies.findLast((turn) => turn.emotion)
  const avatarMood = voiceMood && voiceMood.turnId > (lastTaggedReply?.id ?? 0)
    ? voiceMood.emotion
    : lastTaggedReply?.emotion ?? patient.start_emotion
  const connecting = voice.state?.phase === 'connecting'
  const responding = thinking || !!voice.state?.responding
  const micLabel = voice.state ? (connecting ? 'Cancel voice connection' : 'End voice') : 'Start voice'
  const voiceBusy = connecting || voice.state?.listening || voice.state?.responding || voice.state?.speaking
  const canReview = replies.length >= 2 && !responding && !voice.state?.listening && !voice.state?.pendingTranscripts

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[1fr_360px]">
      {/* ---------- Main stage: the patient ---------- */}
      <section className="relative flex min-h-[calc(100vh-6.5rem)] flex-col rounded-3xl border border-line bg-surface">
        {/* top bar */}
        <div className="flex items-center justify-between gap-3 p-4">
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pl-2">
            <div className="flex flex-wrap gap-x-5 gap-y-2" role="tablist" aria-label="Patient">
              {cases.map((c) => {
                const on = c.id === patient.id
                return (
                  <button key={c.id} role="tab" aria-selected={on} onClick={() => switchTo(c)}
                    className={`border-b-2 pb-1 text-sm transition ${on ? 'border-ink text-ink' : 'border-transparent font-medium text-muted hover:text-ink'}`}>
                    {c.patient_name}
                  </button>
                )
              })}
            </div>
            <button onClick={() => { if (!turns.length || confirm('Leave this interview to create a new patient? This conversation will be lost.')) { voice.stop(); stopTalking(); setView('create') } }}
              className="flex items-center gap-1 pb-1 text-sm font-medium text-muted hover:text-action">
              <Plus size={15} /> New patient
            </button>
          </div>
          <div className="flex items-center gap-2">
            {/* On/off switch: Simli talking face (on) or orb (off) */}
            <button role="switch" aria-checked={realistic} onClick={toggleRealistic} title={realistic ? 'Avatar on: talking face for typed questions' : 'Avatar off: orb'}
              className="flex h-9 items-center gap-2 rounded-full px-2 text-sm text-muted transition hover:text-ink">
              Avatar
              <span className={`relative h-5 w-9 rounded-full transition-colors ${realistic ? 'bg-action' : 'bg-line-strong'}`}>
                <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-surface shadow transition-all ${realistic ? 'left-[18px]' : 'left-0.5'}`} />
              </span>
            </button>
          </div>
        </div>

        {/* patient */}
        <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          {liveAvatar && patient.avatar ? (
            <Suspense fallback={<AvatarStage patient={patient} className="w-full max-w-[280px]" />}>
              <SimliAvatar
                key={patient.id}
                ref={avatarRef}
                patient={{ ...patient, avatar: patient.avatar }}
                onSpeakingChange={setAvatarSpeaking}
                onUnavailable={(reason) => {
                  console.warn('[avatar] falling back to the orb:', reason)
                  setAvatarFailed(true)
                }}
                className="w-full max-w-[300px]"
              />
            </Suspense>
          ) : (
            <OrbAvatar emotion={avatarMood} speaking={!!voice.state?.speaking}
              label={patient.patient_name} className="w-full max-w-[300px]" />
          )}
          {realistic && !liveAvatar && (
            <p className="text-xs text-muted">
              {voice.state ? 'Simli face is paused during live voice.'
                : !avatarKeys ? 'Simli needs SIMLI_API_KEY and OPENAI_API_KEY in frontend/.env.local.'
                : !patient.avatar ? `No face set for ${first} yet.` : `Couldn't connect the face, showing the orb instead.`}
            </p>
          )}
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight">{patient.patient_name}</h1>
            <p className="mt-0.5 text-sm text-muted">{patient.age} years old · {patient.occupation.split(',')[0]}</p>
          </div>

          {/* status only: connecting, listening, thinking, or Stop while the Simli face talks.
              What the patient says shows only in the conversation panel. */}
          <div className="flex min-h-[5.5rem] max-w-2xl items-center justify-center" aria-live="polite">
            {avatarSpeaking ? (
              <button onClick={stopTalking} title="Stop the patient (Esc)"
                className="flex items-center gap-2 rounded-full border border-line-strong bg-surface px-4 py-2 text-sm text-muted transition hover:border-ink/30 hover:text-ink">
                <Square size={12} className="fill-current" /> Stop
              </button>
            ) : connecting ? (
              <p className="text-muted">Connecting patient voice…</p>
            ) : voice.state?.listening ? (
              <p className="text-muted">Listening…</p>
            ) : thinking ? (
              <p className="text-lg text-muted"><span className="animate-pulse">● ● ●</span> {first} is thinking</p>
            ) : error && !voice.state ? (
              <p className="text-sm text-error">Could not get a reply: {error}</p>
            ) : null}
          </div>
        </div>

        {/* controls */}
        <div className="flex flex-col items-center gap-6 border-t border-line px-4 pb-5 pt-4">
          <form onSubmit={(e) => { e.preventDefault(); void send() }} className="flex w-full max-w-2xl items-center gap-2">
            <button type="button" onClick={() => { if (voice.state) voice.stop(); else if (!textRequest.current) voice.start(patient, turns, false) }}
              disabled={!voice.supported || thinking}
              title={voice.supported ? micLabel : 'Voice needs WebRTC and a secure connection'}
              className={`grid h-14 w-14 shrink-0 place-items-center rounded-full text-on-action shadow-lg transition disabled:bg-line-strong disabled:shadow-none ${voice.state ? 'bg-error shadow-error/20' : 'bg-action shadow-action/25 hover:brightness-110'}`}
              aria-label={micLabel}>
              {voice.state ? <MicOff size={22} /> : <Mic size={22} />}
            </button>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="Type a question" placeholder={voice.state ? 'Speak or type a question…' : 'Tap the mic, or type a question…'}
              className="h-12 flex-1 rounded-full border border-line-strong bg-workspace px-5 outline-none focus:border-action focus:ring-2 focus:ring-action/20" />
            <button disabled={!draft.trim() || thinking || !!voiceBusy} aria-label="Send"
              className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-ink text-surface transition hover:opacity-90 disabled:opacity-30">
              <Send size={18} />
            </button>
          </form>
          {voice.message && <p className="text-sm text-error" role="status">{voice.message}</p>}
          {voice.state?.playbackBlocked && (
            <button onClick={voice.play} className="text-sm text-action underline">Enable patient audio</button>
          )}
          <button onClick={endInterview} disabled={!canReview}
            className="rounded-full border border-line-strong px-6 py-2 text-sm transition hover:border-ink/40 disabled:opacity-40"
            title={replies.length < 2 ? 'Ask at least two questions first' : undefined}>
            End Interview & Grade →
          </button>
        </div>
      </section>

      {/* ---------- Side: conversation log ---------- */}
      <aside className="flex h-[480px] flex-col rounded-3xl border border-line bg-surface/70 lg:sticky lg:top-4 lg:h-[calc(100vh-6.5rem)]">
        <div className="flex items-center justify-between border-b border-line px-5 py-3 text-sm">
          <span className="font-display font-bold">Conversation</span>
        </div>
        <Transcript
          turns={turns}
          patientName={patient.patient_name}
          thinking={responding}
          compact
          empty={<p className="p-2 text-center text-sm text-muted">The transcript appears here as you talk.</p>}
        />
      </aside>
    </div>
  )
}
