import { useEffect, useRef, useState } from 'react'
import { Award, Download } from 'lucide-react'
import { TIERS, getStudentName, nextTier, setStudentName, tierFor, useProgress, type Tier } from '../hooks/useProgress'
import { confetti } from '../confetti'

// Header widget: progress toward the next badge (Bronze → Silver → Gold), each worth exam bonus points.
// Click for the badges, the interviews and the PDF certificate.

export default function ProgressTracker() {
  const list = useProgress()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState(getStudentName)
  const [saving, setSaving] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const done = list.length
  const tier = tierFor(done)
  const next = nextTier(done)
  const from = tier?.at ?? 0 // segments show progress from the current level to the next
  const steps = next ? next.at - from : 5
  const filled = next ? done - from : 5

  // Celebrate every new level the moment it is reached (not on page load)
  const prev = useRef(done)
  useEffect(() => {
    if (tierFor(done)?.name !== tierFor(prev.current)?.name && done > prev.current) {
      confetti()
      setOpen(true)
    }
    prev.current = done
  }, [done])

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => !box.current?.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  const download = async () => {
    if (!tier) return
    setSaving(true)
    try {
      const { downloadCertificate } = await import('../certificate')
      await downloadCertificate(name.trim(), list, tier)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div ref={box} className="relative ml-auto">
      <button onClick={() => { if (!open && tier) confetti(); setOpen(!open) }} className="flex items-center gap-3 rounded-full px-3 py-1.5 text-sm hover:bg-surface" aria-expanded={open}>
        <span className="flex gap-1" aria-hidden="true">
          {Array.from({ length: steps }, (_, i) => (
            <span key={i} className="h-1.5 w-5 rounded-full" style={{ background: i < filled ? (next ?? tier)?.color ?? 'var(--primary)' : 'var(--line-strong)' }} />
          ))}
        </span>
        <span className="text-muted">
          {tier ? (
            <span className="flex items-center gap-1 font-medium" style={{ color: tier.color }}><Award size={15} /> {tier.name} · +{tier.points} points</span>
          ) : (
            `${done} / ${next!.at} interviews`
          )}
        </span>
      </button>

      {open && (
        <div className="absolute right-0 top-full z-20 mt-2 w-96 rounded-2xl border border-line bg-surface p-5 shadow-lg">
          <p className="font-display text-lg font-bold">{tier ? `${tier.name} level reached!` : 'Your progress'}</p>
          <p className="mt-1 text-sm text-muted">
            {tier ? <>You've earned <b className="text-ink">+{tier.points} exam bonus points</b>. </> : null}
            {next
              ? `${next.at - done} more interview${next.at - done === 1 ? '' : 's'} to ${next.name}: ${tier ? `+${next.points - tier.points} more points` : `+${next.points} exam bonus points`}.`
              : 'You reached the highest level. Keep practising to stay sharp!'}
          </p>

          {/* badges */}
          <div className="mt-4 grid grid-cols-3 gap-2">
            {TIERS.map((t) => <Badge key={t.name} t={t} earned={done >= t.at} />)}
          </div>

          {done > 0 && (
            <ul className="mt-4 max-h-36 divide-y divide-line overflow-y-auto text-sm">
              {list.map((c, i) => (
                <li key={i} className="flex justify-between gap-2 py-1.5">
                  <span>{c.patient_name}</span>
                  <span className="text-muted">{new Date(c.date).toLocaleDateString()} · {c.facts_uncovered} facts</span>
                </li>
              ))}
            </ul>
          )}

          {tier && (
            <div className="mt-4 space-y-2 border-t border-line pt-4">
              <label className="block text-xs font-medium text-muted">
                Your name on the certificate
                <input value={name} onChange={(e) => { setName(e.target.value); setStudentName(e.target.value) }} placeholder="First and last name"
                  className="mt-1 w-full rounded-xl border border-line-strong px-3 py-2 text-sm text-ink outline-none focus:border-action focus:ring-2 focus:ring-action/20" />
              </label>
              <button onClick={download} disabled={!name.trim() || saving}
                className="flex w-full items-center justify-center gap-2 rounded-full bg-action py-2.5 text-sm text-on-action shadow-lg shadow-action/20 transition hover:brightness-110 disabled:opacity-40">
                <Download size={15} /> {saving ? 'Preparing…' : 'Download certificate (PDF)'}
              </button>
              <p className="text-center text-xs text-muted">Hand it to your lecturer to add the points to your final grade.</p>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Badge({ t, earned }: { t: Tier; earned: boolean }) {
  return (
    <div className={`flex flex-col items-center rounded-xl border p-2 text-center ${earned ? 'border-transparent' : 'border-dashed border-line-strong opacity-50'}`}
      style={earned ? { background: `${t.color}1A` } : undefined}>
      <span className="grid h-9 w-9 place-items-center rounded-full text-white" style={{ background: earned ? t.color : 'var(--line-strong)' }}>
        <Award size={18} />
      </span>
      <span className="mt-1 text-xs font-semibold">{t.name}</span>
      <span className="text-[11px] text-muted">{t.at} interviews · +{t.points}</span>
    </div>
  )
}
