import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, CircleDashed, RotateCcw, Users, XCircle } from 'lucide-react'
import { getFeedback, recordEmotionTimeline } from '../api/client'
import Transcript from '../components/Transcript'
import { historyChecklist } from '../historyChecklist'
import { recordInterview } from '../hooks/useProgress'
import type { FeedbackReport, Finding, FindingStatus, PatientCase, Turn } from '../types'

function EmotionRecording({ caseId, turns }: { caseId: string; turns: Turn[] }) {
  const [id] = useState(() => globalThis.crypto.randomUUID())
  const [recording, setRecording] = useState('')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const request = new AbortController()
    const timer = window.setTimeout(async () => {
      setRecording('')
      setError('')
      try {
        const timeline = await recordEmotionTimeline(caseId, turns, request.signal)
        if (request.signal.aborted) return
        const json = JSON.stringify({ id, recorded_at: new Date().toISOString(), ...timeline }, null, 2)
        localStorage.setItem(`clinicatrace.emotions.${id}`, json)
        setRecording(json)
      } catch {
        if (!request.signal.aborted) setError('Could not save the patient state.')
      }
    }, 500)
    return () => {
      window.clearTimeout(timer)
      request.abort()
    }
  }, [attempt, caseId, id, turns])

  if (error) return (
    <p className="text-sm text-error">
      {error}{' '}
      <button className="underline" onClick={() => setAttempt((value) => value + 1)}>Retry recording</button>
    </p>
  )
  if (!recording) return <p className="text-sm text-muted" role="status">Recording patient state…</p>
  return (
    <a className="text-sm text-muted underline underline-offset-4"
      href={`data:application/json;charset=utf-8,${encodeURIComponent(recording)}`}
      download={`patient-state-${id}.json`}>
      Download patient state
    </a>
  )
}

function EmpathyScore({ report }: { report: FeedbackReport }) {
  const popup = useRef<HTMLDialogElement>(null)
  const empathy = report.findings.find((finding) => finding.group === 'communication' && finding.id === 'empathy')
  const score = report.empathy_score
  const result = score == null ? 'Not enough evidence' : `${score}/100`
  const feedbackLabel = score == null ? 'Why it wasn’t scored' : score === 100 ? 'What worked' : 'What to improve'
  const feedback = empathy?.note && (
    <div className="mt-3 text-sm">
      <p className="font-medium">{feedbackLabel}</p>
      <p className="mt-1 text-muted">{empathy.note}</p>
    </div>
  )

  useEffect(() => { popup.current?.showModal() }, [])

  return (
    <section className="rounded-3xl border border-line bg-surface p-5 shadow-sm">
      <button className="flex w-full items-center justify-between gap-2 text-left font-semibold"
        onClick={() => popup.current?.showModal()}>
        Empathy score <span>{result}</span>
      </button>
      {feedback}
      <dialog ref={popup} aria-labelledby="empathy-score-title"
        className="m-auto w-11/12 max-w-sm rounded-2xl border border-line bg-surface p-6 text-ink shadow-xl backdrop:bg-black/40">
        <h2 id="empathy-score-title" className="text-lg font-semibold">Empathy score</h2>
        <p className={score == null ? 'mt-3 font-medium' : 'mt-3 text-4xl font-bold'}>{result}</p>
        {feedback}
        <form method="dialog" className="mt-5">
          <button className="rounded-full bg-action px-4 py-2 text-sm text-on-action">Continue to review</button>
        </form>
      </dialog>
    </section>
  )
}

const STATUS_UI: Record<FindingStatus, { icon: typeof CheckCircle2; cls: string; tag: string }> = {
  uncovered: { icon: CheckCircle2, cls: 'text-covered', tag: 'Uncovered' },
  pass: { icon: CheckCircle2, cls: 'text-covered', tag: 'Good' },
  partial: { icon: CircleDashed, cls: 'text-muted', tag: 'Brushed off' },
  flag: { icon: AlertTriangle, cls: 'text-error', tag: 'Flag' },
  missed: { icon: XCircle, cls: 'text-error', tag: 'Missed' },
}

export default function Review({
  patient,
  turns,
  onRestart,
  onSwitch,
}: {
  patient: PatientCase
  turns: Turn[]
  onRestart: () => void
  onSwitch: () => void
}) {
  const [report, setReport] = useState<FeedbackReport>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [highlight, setHighlight] = useState<number | null>(null)
  const counted = useRef(false)
  const { id: caseId, patient_name: patientName } = patient
  const first = patientName.split(' ')[0]

  useEffect(() => {
    if (!counted.current) {
      counted.current = true
      try {
        recordInterview({
          case_id: caseId,
          patient_name: patientName,
          date: new Date().toISOString(),
          questions: turns.filter((turn) => turn.role === 'student').length,
          facts_uncovered: new Set(turns.flatMap((turn) => turn.revealed_fact_ids ?? [])).size,
        })
      } catch (error) {
        console.warn('[review] could not record interview progress:', error)
      }
    }

    const request = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const feedback = await getFeedback(caseId, turns, request.signal)
        if (!request.signal.aborted) setReport(feedback)
      } catch (error) {
        if (!request.signal.aborted) setError((error as Error).message)
      }
    }, 0)
    return () => {
      window.clearTimeout(timer)
      request.abort()
    }
  }, [attempt, caseId, patientName, turns])

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_420px]">
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm text-muted">Review</p>
            <h1 className="font-display text-3xl font-extrabold tracking-tight">Interview with {patient.patient_name}</h1>
          </div>
          <div className="flex gap-2">
            <button onClick={onRestart} className="flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-4 py-2 text-sm hover:border-ink/30">
              <RotateCcw size={15} /> Retry {first}
            </button>
            <button onClick={onSwitch} className="flex items-center gap-1.5 rounded-full border border-line-strong bg-surface px-4 py-2 text-sm hover:border-ink/30">
              <Users size={15} /> Other patient
            </button>
          </div>
        </div>

        <EmotionRecording caseId={patient.id} turns={turns} />

        {!report ? (
          <section className="rounded-3xl border border-line bg-surface p-5 shadow-sm">
            {error ? (
              <>
                <p className="text-sm text-error" role="alert">Could not grade: {error}</p>
                <button className="mt-2 text-sm font-medium text-action underline"
                  onClick={() => { setError(''); setAttempt((value) => value + 1) }}>
                  Retry grading
                </button>
              </>
            ) : <p className="text-sm text-muted" role="status">Grading your interview…</p>}
          </section>
        ) : (
          <>
            <EmpathyScore report={report} />

            <section className="rounded-3xl border border-line bg-surface p-5 shadow-sm">
              <h2 className="font-semibold">Clinical debrief</h2>
              <p className="mt-2 text-sm">{report.reasoning_feedback}</p>
              <p className="mt-2 text-sm text-muted"><span className="font-medium text-ink">Diagnosis:</span> {report.diagnosis}</p>
            </section>

            {/* Top takeaways */}
            <section className="rounded-3xl border border-line bg-surface p-5 shadow-sm">
              <h2 className="font-semibold">Improve these first</h2>
              <ol className="mt-3 space-y-2">
                {report.takeaways.map((t, i) => (
                  <li key={i} className="flex gap-3 text-sm">
                    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-ink text-xs font-semibold text-surface">{i + 1}</span>
                    <span className="flex-1">
                      {t.text}
                      {t.evidence_turn_id != null && (
                        <button onClick={() => setHighlight(t.evidence_turn_id)} className="ml-2 font-mono text-xs text-action hover:underline">see #{t.evidence_turn_id} →</button>
                      )}
                    </span>
                  </li>
                ))}
              </ol>
            </section>

            <HistoryChecklist findings={report.findings} highlight={highlight} onReceipt={setHighlight} />
            <section className="rounded-3xl border border-line bg-surface shadow-sm">
              <ChecklistSection label="Communication" completedStatus="pass"
                items={report.findings.filter((f) => f.group === 'communication')}
                highlight={highlight} onReceipt={setHighlight} />
            </section>
          </>
        )}
      </div>

      {/* ---------- Right: transcript (receipts land here) ---------- */}
      <aside className="flex h-[calc(100vh-8.5rem)] flex-col rounded-3xl border border-line bg-surface shadow-sm lg:sticky lg:top-20">
        <div className="border-b border-line px-5 py-3">
          <p className="font-semibold">Transcript</p>
          <p className="text-xs text-muted">{report ? 'Click any finding to jump to its receipt.' : `${turns.length} turns`}</p>
        </div>
        <Transcript turns={turns} patientName={patient.patient_name} highlightId={highlight} autoScroll={false} showMood />
      </aside>
    </div>
  )
}

function HistoryChecklist({ findings, highlight, onReceipt }: {
  findings: Finding[]
  highlight: number | null
  onReceipt: (id: number) => void
}) {
  const { symptoms, sections, other } = historyChecklist(findings)
  return (
    <section className="rounded-3xl border border-line bg-surface shadow-sm">
      <h2 className="border-b border-line px-5 py-3 font-semibold">History & risk factors</h2>
      <div className="divide-y divide-line">
        {symptoms.length > 0 && (
          <ChecklistSection label="Explored symptoms" items={symptoms} percentage
            highlight={highlight} onReceipt={onReceipt} />
        )}
        {sections.map(({ label, items }) => (
          <ChecklistSection key={label} label={label} items={items} highlight={highlight} onReceipt={onReceipt} />
        ))}
        {other.length > 0 && (
          <ChecklistSection label="Other history findings" items={other} highlight={highlight} onReceipt={onReceipt} />
        )}
      </div>
    </section>
  )
}

function ChecklistSection({ label, items, highlight, onReceipt, completedStatus = 'uncovered', percentage = false }: {
  label: string
  items: Finding[]
  highlight: number | null
  onReceipt: (id: number) => void
  completedStatus?: 'uncovered' | 'pass'
  percentage?: boolean
}) {
  const completed = items.filter(({ status }) => status === completedStatus).length
  const count = items.length
  const summary = !count ? 'Not in this case' : percentage
    ? `${Math.round(100 * completed / count)}%`
    : `${completed}/${count}`

  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-5 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
        <ChevronDown size={16} className="-rotate-90 group-open:rotate-0" aria-hidden="true" />
        <span className="flex-1">{label}</span>
        <span className="text-muted">{summary}</span>
      </summary>
      {percentage && count > 0 && (
        <p className="px-5 pb-2 text-xs text-muted">{completed} of {count} details uncovered</p>
      )}
      {count > 0 ? (
        <ul className="divide-y divide-line">
          {items.map((f) => (
            <FindingRow key={f.id} f={f} active={highlight != null && highlight === f.evidence_turn_id} onReceipt={onReceipt} />
          ))}
        </ul>
      ) : <p className="px-5 pb-3 text-sm text-muted">No findings for this section.</p>}
    </details>
  )
}

function FindingRow({ f, active, onReceipt }: { f: Finding; active: boolean; onReceipt: (id: number) => void }) {
  const ui = STATUS_UI[f.status]
  const Icon = ui.icon
  const clickable = f.evidence_turn_id != null
  return (
    <li>
      <button
        disabled={!clickable}
        onClick={() => clickable && onReceipt(f.evidence_turn_id!)}
        className={`flex w-full gap-3 px-5 py-3 text-left text-sm transition ${clickable ? 'hover:bg-workspace' : 'cursor-default'} ${active ? 'bg-action/5' : ''}`}
      >
        <Icon size={18} className={`mt-0.5 shrink-0 ${ui.cls}`} />
        <span className="flex-1">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{f.label}</span>
            <span className={`text-xs font-medium ${ui.cls}`}>{ui.tag}</span>
          </span>
          <span className="mt-0.5 block text-muted">{f.note}</span>
          {f.quote && <span className="mt-1 block italic text-muted">“{f.quote}”</span>}
        </span>
        <span className={`shrink-0 self-center font-mono text-xs ${clickable ? 'text-action' : 'text-muted/40'}`}>
          {clickable ? `#${f.evidence_turn_id} →` : 'no turn'}
        </span>
      </button>
    </li>
  )
}
