import { useCallback, useEffect, useRef, useState } from 'react'
import { startVoiceSession } from '../api/client'
import type { PatientCase, Turn } from '../types'
import { connectingVoice, connectVoice, type VoiceState } from '../voice/realtime'

export function useRealtimeVoice(onTurns: (turns: Turn[]) => void) {
  const sessionRef = useRef<ReturnType<typeof connectVoice> | null>(null)
  const [state, setState] = useState<VoiceState | null>(null)
  const [message, setMessage] = useState('')
  const supported = typeof RTCPeerConnection !== 'undefined' && !!navigator.mediaDevices?.getUserMedia

  const stop = useCallback((preserveTranscript = true) => {
    sessionRef.current?.close(preserveTranscript)
    sessionRef.current = null
    setState(null)
    setMessage('')
  }, [])

  const start = (patient: PatientCase, history: Turn[], muted: boolean) => {
    if (!supported || sessionRef.current) return
    setMessage('')
    setState(connectingVoice)
    try {
      sessionRef.current = connectVoice(history, muted, {
        state: setState,
        turns: onTurns,
        notice: setMessage,
        error: (error) => {
          sessionRef.current = null
          setState(null)
          setMessage(error)
        },
      }, (sdp, signal) => startVoiceSession(patient, sdp, history, signal))
    } catch {
      setState(null)
      setMessage('Could not start patient voice.')
    }
  }

  useEffect(() => () => sessionRef.current?.close(), [])

  return {
    supported, state, message, start, stop,
    sendText: (text: string) => sessionRef.current?.sendText(text),
    setMuted: (muted: boolean) => sessionRef.current?.setMuted(muted),
    play: () => sessionRef.current?.play(),
  }
}
