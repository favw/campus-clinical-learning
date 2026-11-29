import { useEffect, useRef } from 'react'
import type { Turn } from '../types'
import { EMOTION_LABEL } from '../emotions'

// Message stream. Each turn has an anchor (#turn-3) so the feedback
// view can jump straight to the evidence behind any judgment.

export default function Transcript({
  turns,
  patientName,
  highlightId = null,
  thinking = false,
  interim = '',
  autoScroll = true,
  compact = false,
  showMood = false,
  empty,
}: {
  turns: Turn[]
  patientName: string
  highlightId?: number | null
  thinking?: boolean
  interim?: string
  autoScroll?: boolean
  compact?: boolean
  /** Mood labels per patient turn. Off during the interview: students should hear it, not read it. */
  showMood?: boolean
  empty?: React.ReactNode
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const first = patientName.split(' ')[0]

  useEffect(() => {
    if (!autoScroll) return
    boxRef.current?.scrollTo({ top: boxRef.current.scrollHeight, behavior: 'smooth' })
  }, [turns.length, thinking, interim, autoScroll])

  useEffect(() => {
    if (highlightId == null) return
    document.getElementById(`turn-${highlightId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [highlightId])

  return (
    <div ref={boxRef} className={`flex-1 overflow-y-auto ${compact ? 'space-y-2.5 p-4 text-sm' : 'space-y-3 p-5'}`}>
      {turns.length === 0 && empty}
      {turns.map((t) => {
        const mine = t.role === 'student'
        const hl = t.id === highlightId
        return (
          <div key={t.id} id={`turn-${t.id}`} className={`flex scroll-mt-24 ${mine ? 'justify-end' : 'justify-start'}`}>
            <div className={`${compact ? 'max-w-[88%]' : 'max-w-[80%]'} ${mine ? 'text-right' : ''}`}>
              <div className="mb-1 flex items-center gap-2 text-[11px] font-medium text-muted" style={{ justifyContent: mine ? 'flex-end' : 'flex-start' }}>
                <span>{mine ? 'You' : first}</span>
                {showMood && !mine && t.emotion && <span>· {EMOTION_LABEL[t.emotion]}</span>}
              </div>
              <div
                className={`inline-block rounded-2xl text-left ${compact ? 'px-3 py-2' : 'px-4 py-2.5'} transition-shadow duration-300 ${
                  mine ? 'rounded-br-sm bg-action text-on-action' : 'rounded-bl-sm bg-line'
                } ${hl ? 'ring-4 ring-accent ring-offset-2 ring-offset-surface' : ''}`}
              >
                {t.text}
              </div>
            </div>
          </div>
        )
      })}
      {interim && (
        <div className="flex justify-end"><div className="max-w-[80%] rounded-2xl border border-dashed border-action/50 bg-action/5 px-4 py-2.5 italic text-ink">{interim}…</div></div>
      )}
      {thinking && (
        <div className="flex items-center gap-2 text-sm text-muted">
          <span className="rounded-2xl bg-line px-4 py-2.5"><span className="animate-pulse">● ● ●</span></span>
          {first} is thinking…
        </div>
      )}
    </div>
  )
}
