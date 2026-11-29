import { useState, type ReactNode } from 'react'
import { ArrowLeft, Check, ChevronDown, Lock, Pencil, Plus, Trash2 } from 'lucide-react'
import { ApiError, draftSyntheaCase, saveCase } from '../api/client'
import { suggestFace } from '../avatar/faces'
import { EMOTION_LABEL } from '../emotions'
import type { CaseFact, CaseFile, Disease, Emotion, PatientCase, PersonalityType, Recall, Reveal, SyntheaSex } from '../types'

// Teacher tool in three steps: pick the patient → review the AI draft (optional edits) → save as a new patient tab.

const AGES = Array.from({ length: 120 }, (_, i) => i + 1) // every age, 1 to 120

const REVEAL: Record<Reveal, { label: string; cls: string }> = {
  volunteer: { label: 'Says it unprompted', cls: 'bg-covered-bg text-covered' },
  on_ask: { label: 'When asked', cls: 'bg-action/10 text-action' },
  on_specific_ask: { label: 'Only if asked exactly', cls: 'bg-accent/15 text-ink' },
  on_trust: { label: 'Only once trusting', cls: 'bg-error-bg text-error' },
}

// Fact id prefix → group shown to the teacher
const GROUPS: [string, string][] = [
  ['cc', 'Main complaint'],
  ['assoc', 'Other symptoms'],
  ['neg', 'Other symptoms'],
  ['pmh', 'Past history'],
  ['med', 'Medication & allergies'],
  ['all', 'Medication & allergies'],
  ['proc', 'Operations'],
  ['fam', 'Family'],
  ['soc', 'Life & habits'],
]
const groupOf = (id: string) => GROUPS.find(([p]) => id.startsWith(`${p}_`))?.[1] ?? 'Added by you'

const CONDITIONS: [Disease, string][] = [
  ['appendicitis', 'Appendicitis'],
  ['type_2_diabetes', 'Type 2 diabetes'],
  ['osteoarthritis', 'Osteoarthritis'],
  ['hypertension', 'High blood pressure'],
]
// Short UI hints only; how each type behaves is defined in the patient prompt
const PERSONALITIES: [PersonalityType, string, string][] = [
  ['impatient', 'Impatient', 'Wants to get it over with'],
  ['overanxious', 'Overanxious', 'Worries, needs reassurance'],
  ['distrustful', 'Distrustful', 'Asks why before answering'],
  ['overly_positive', 'Overly positive', 'Plays symptoms down'],
  ['verbose', 'Verbose', 'Long answers, side stories'],
  ['neutral', 'Neutral', 'Plain and cooperative'],
]
const RECALL: [Recall, string, string][] = [
  ['high', 'Remembers well', 'Exact dates, names, doses'],
  ['low', 'Vague memory', 'Unsure of dates and medicine names'],
]
const MOODS = Object.entries(EMOTION_LABEL) as [Emotion, string][]
const label = <T extends string>(options: [T, string, ...string[]][], v: T) => options.find(([k]) => k === v)?.[1] ?? v

// Step 1 form: the teacher picks the basics, Synthea and the AI write the rest
interface Form {
  condition: Disease | ''
  name: string
  age: number // 0 = not chosen yet
  sex: SyntheaSex | ''
  job: string
  primary: PersonalityType | ''
  secondary: PersonalityType | '' // '' = none
  recall: Recall | ''
  mood: Emotion | ''
}
const EMPTY: Form = { condition: '', name: '', age: 0, sex: '', job: '', primary: '', secondary: '', recall: '', mood: '' } // nothing preselected
const field = 'w-full rounded-xl border border-line-strong bg-surface px-3 py-2 text-[15px] outline-none transition placeholder:text-muted/70 focus:border-action focus:ring-2 focus:ring-action/20'

interface Problem { text: string; hint?: string }

/** What went wrong, and what the teacher can do about it */
function problem(e: unknown): Problem {
  if (!(e instanceof ApiError)) {
    return { text: 'Cannot reach the backend.', hint: 'Is it running? Start it with: uv run uvicorn backend.app.main:app --reload' }
  }
  const fieldErrors = e.message.startsWith(`${e.status} `) // FastAPI validation: no readable detail
  if (e.status === 422 && !fieldErrors) return { text: e.message, hint: 'Change the age (or the condition) and create again.' }
  if (e.status === 422) return { text: 'Some values are invalid.', hint: 'Check the fields and try again.' }
  if (e.status === 502) return { text: `Creating the patient failed: ${e.message}`, hint: 'This is usually temporary: just try again.' }
  if (e.status === 503) return { text: 'The patient generator (Synthea) is not set up on the server.', hint: 'See gen_pat/README.md (Java and the Synthea JAR).' }
  if (e.status === 504) return { text: 'The patient generator took too long.', hint: 'Try again, or try another age.' }
  return { text: e.message }
}

export default function CaseCreator({ onCancel, onSaved }: { onCancel: () => void; onSaved: (p: PatientCase) => void }) {
  const [form, setForm] = useState<Form>(EMPTY)
  const upd = (v: Partial<Form>) => setForm((f) => ({ ...f, ...v }))
  const ready = !!form.condition && form.age > 0 && !!form.sex && !!form.primary && !!form.recall && !!form.mood
  const [draft, setDraft] = useState<CaseFile | null>(null)
  const [busy, setBusy] = useState<'' | 'drafting' | 'saving'>('')
  const [error, setError] = useState<Problem | null>(null)
  const step = draft ? 2 : 1

  const run = async (kind: 'drafting' | 'saving', job: () => Promise<void>) => {
    setBusy(kind)
    setError(null)
    try {
      await job()
    } catch (e) {
      setError(problem(e))
    } finally {
      setBusy('')
    }
  }
  const draftIt = () => run('drafting', async () => {
    const { condition, age, sex, primary, secondary, recall, mood } = form
    if (!condition || !age || !sex || !primary || !recall || !mood) return
    const d = await draftSyntheaCase({
      disease: condition,
      age,
      sex,
      name: form.name,
      occupation: form.job,
      persona_axes: { personality_primary: primary, personality_secondary: secondary || null, recall },
      start_emotion: mood,
    })
    const face = suggestFace(d.patient.sex, d.patient.age)
    setDraft(face ? { ...d, avatar: { provider: 'simli', face_id: face.id } } : d)
  })

  // Small immutable update helpers for the editor
  const set = <K extends keyof CaseFile>(k: K, v: CaseFile[K]) => setDraft((d) => d && { ...d, [k]: v })
  type Obj = 'patient' | 'personality' | 'ice' | 'chief_complaint' | 'voice' | 'situation' | 'attitude_to_illness' | 'conversation_behavior' | 'persona_axes'
  const setIn = <K extends Obj>(k: K, v: Partial<CaseFile[K]>) => setDraft((d) => d && { ...d, [k]: { ...d[k], ...v } })
  const setFact = (id: string, v: Partial<CaseFact>) => setDraft((d) => d && { ...d, facts: d.facts.map((f) => (f.id === id ? { ...f, ...v } : f)) })

  const anchors = draft?.biography_anchors.filter((a) => a.memory.trim()) ?? []
  const save = () => run('saving', async () => {
    if (!draft) return
    const behavior = draft.conversation_behavior
    onSaved(await saveCase({ ...draft, biography_anchors: anchors, conversation_behavior: { ...behavior, quirks: behavior.quirks.filter((q) => q.trim()) } }))
  })

  return (
    <div className={step === 2 ? 'pb-28' : ''}>
      {/* header + steps (review step; the form step has them inside its panel) */}
      {step === 2 && (
        <div className="flex items-center justify-between gap-3">
          <button onClick={onCancel} className="flex items-center gap-1.5 text-sm text-muted hover:text-ink">
            <ArrowLeft size={15} /> Patients
          </button>
          <Steps step={step} />
        </div>
      )}

      {/* form step: one panel, like the practice page */}
      {step === 1 && (
        <section className="flex min-h-[calc(100vh-6.5rem)] flex-col rounded-3xl border border-line bg-surface">
          <div className="flex items-center justify-between gap-3 px-7 pt-5">
            <button onClick={onCancel} className="flex items-center gap-1.5 text-sm text-muted hover:text-ink">
              <ArrowLeft size={15} /> Patients
            </button>
            <Steps step={step} />
          </div>

          <div className="px-7 pb-2 pt-6">
            <h1 className="font-display text-3xl font-extrabold tracking-tight">Create a patient</h1>
          </div>

          <fieldset disabled={busy === 'drafting'} className="flex-1 divide-y divide-line px-7">
            <Row title="Condition">
              <div className="flex flex-wrap gap-2">
                {CONDITIONS.map(([value, text]) => (
                  <button key={value} type="button" aria-pressed={form.condition === value} onClick={() => upd({ condition: value })}
                    className={`rounded-full border px-3 py-1 text-sm transition ${form.condition === value ? 'border-action bg-action/10 text-action' : 'border-line-strong text-muted hover:border-action hover:text-action'}`}>
                    {text}
                  </button>
                ))}
              </div>
            </Row>

            <Row title="Who they are">
              <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_110px_220px]">
                <L label="Name"><input className={`${field} h-10`} maxLength={200} value={form.name} onChange={(e) => upd({ name: e.target.value })} placeholder="Optional" /></L>
                <L label="Job"><input className={`${field} h-10`} maxLength={200} value={form.job} onChange={(e) => upd({ job: e.target.value })} placeholder="Optional" /></L>
                <L label="Age">
                  <select className={`${field} h-10 ${form.age ? '' : 'text-muted/70'}`} value={form.age} onChange={(e) => upd({ age: Number(e.target.value) })}>
                    <option value={0} disabled>Select</option>
                    {AGES.map((a) => <option key={a} value={a}>{a}</option>)}
                  </select>
                </L>
                <div className="space-y-1.5">
                  <span className="block text-sm font-medium text-ink/80">Sex</span>
                  <Segmented<SyntheaSex> value={form.sex} options={[['female', 'Female'], ['male', 'Male']]} onChange={(v) => upd({ sex: v })} />
                </div>
              </div>
            </Row>

            <Row title="Personality">
              <Axes primary={form.primary} secondary={form.secondary} recall={form.recall}
                onChange={(v) => upd(v)} />
            </Row>

            <Row title="Emotional state">
              <div className="space-y-1.5">
                <span className="block text-sm font-medium text-ink/80">Mood at the start</span>
                <Segmented value={form.mood} options={MOODS} cols={6} onChange={(v) => upd({ mood: v })} />
              </div>
            </Row>
          </fieldset>

          {/* panel footer, like the practice page's input bar */}
          <div className="flex items-center justify-between gap-6 border-t border-line px-7 py-4">
            {busy === 'drafting' ? <DraftProgress />
              : error ? <ProblemText problem={error} />
              : <span />}
            <button onClick={draftIt} disabled={!!busy || !ready}
              className="flex shrink-0 items-center gap-2 rounded-full bg-action px-7 py-3 text-base font-medium text-on-action shadow-lg shadow-action/20 transition hover:brightness-110 disabled:opacity-40">
              {busy === 'drafting' ? 'Creating…' : 'Create patient'}
            </button>
          </div>
        </section>
      )}

      {step === 2 && draft && (
        <section className="mt-8 space-y-4">
          <SummaryCard draft={draft} />
          {draft.synthea && draft.synthea.record_facts.age !== form.age && (
            <p className="text-sm text-muted" role="status">
              Synthea matched a diagnosis at age {draft.synthea.record_facts.age}. You requested age {form.age}.
            </p>
          )}

          <Section title="Who they are" preview={`${draft.patient.family}`}>
            <div className="grid gap-3 sm:grid-cols-[1fr_90px_110px]">
              <L label="Name"><input className={field} value={draft.patient.name} onChange={(e) => setIn('patient', { name: e.target.value })} /></L>
              <L label="Age"><input type="number" className={field} value={draft.patient.age} onChange={(e) => setIn('patient', { age: Number(e.target.value) })} /></L>
              <L label="Sex"><input className={field} value={draft.patient.sex} onChange={(e) => setIn('patient', { sex: e.target.value })} /></L>
            </div>
            <L label="Job"><input className={field} value={draft.patient.occupation} onChange={(e) => setIn('patient', { occupation: e.target.value })} /></L>
            <L label="Family"><input className={field} value={draft.patient.family} onChange={(e) => setIn('patient', { family: e.target.value })} /></L>
            <L label="Life story"><textarea rows={3} className={field} value={draft.patient.life_story} onChange={(e) => setIn('patient', { life_story: e.target.value })} /></L>
          </Section>

          <Section title="Right now" preview={draft.situation.setting}>
            {([['setting', 'Where they are'], ['arrival', 'How they got here'], ['companion', 'Who is with them'],
              ['time_pressure', 'Time pressure'], ['wants_from_visit', 'What they want from this visit']] as const).map(([k, text]) => (
              <L key={k} label={text}><input className={field} value={draft.situation[k]} onChange={(e) => setIn('situation', { [k]: e.target.value })} /></L>
            ))}
          </Section>

          <Section title="Memories" preview={draft.biography_anchors[0]?.memory ?? ''}>
            {draft.biography_anchors.map((a, i) => (
              <div key={i} className="space-y-2 rounded-2xl border border-line p-3">
                <L label={`Memory ${i + 1}`}><textarea rows={2} className={field} value={a.memory}
                  onChange={(e) => set('biography_anchors', draft.biography_anchors.map((b, j) => (j === i ? { ...b, memory: e.target.value } : b)))} /></L>
                <L label="Why it matters"><input className={field} value={a.why_it_matters}
                  onChange={(e) => set('biography_anchors', draft.biography_anchors.map((b, j) => (j === i ? { ...b, why_it_matters: e.target.value } : b)))} /></L>
                <button onClick={() => set('biography_anchors', draft.biography_anchors.filter((_, j) => j !== i))} disabled={draft.biography_anchors.length <= 2}
                  className="flex items-center gap-1.5 text-sm text-muted hover:text-error disabled:opacity-40"><Trash2 size={14} /> Remove memory</button>
              </div>
            ))}
            <button onClick={() => set('biography_anchors', [...draft.biography_anchors, { memory: '', why_it_matters: '' }])} disabled={draft.biography_anchors.length >= 5}
              className="flex items-center gap-1.5 rounded-full border border-line-strong px-4 py-2 text-sm hover:border-ink/30 disabled:opacity-40"><Plus size={15} /> Add memory</button>
            <p className="text-xs text-muted">2 to 5 memories.</p>
          </Section>

          <Section title="Attitude to illness" preview={draft.attitude_to_illness.fears}>
            <L label="Experiences with doctors and being ill"><textarea rows={2} className={field} value={draft.attitude_to_illness.past_experiences} onChange={(e) => setIn('attitude_to_illness', { past_experiences: e.target.value })} /></L>
            <L label="Fears"><textarea rows={2} className={field} value={draft.attitude_to_illness.fears} onChange={(e) => setIn('attitude_to_illness', { fears: e.target.value })} /></L>
            <L label="What they know about health"><textarea rows={2} className={field} value={draft.attitude_to_illness.health_knowledge} onChange={(e) => setIn('attitude_to_illness', { health_knowledge: e.target.value })} /></L>
          </Section>

          <Section title="How they talk" preview={draft.personality.speech_style}>
            <L label="How they speak"><textarea rows={2} className={field} value={draft.personality.speech_style} onChange={(e) => setIn('personality', { speech_style: e.target.value })} /></L>
            <L label="Humour"><input className={field} value={draft.personality.humor} onChange={(e) => setIn('personality', { humor: e.target.value })} /></L>
            <L label="Answering open questions"><input className={field} value={draft.conversation_behavior.open_questions} onChange={(e) => setIn('conversation_behavior', { open_questions: e.target.value })} /></L>
            <L label="Answering yes/no questions"><input className={field} value={draft.conversation_behavior.closed_questions} onChange={(e) => setIn('conversation_behavior', { closed_questions: e.target.value })} /></L>
            <L label="Habits in conversation (one per line)">
              <textarea rows={3} className={field} value={draft.conversation_behavior.quirks.join('\n')} onChange={(e) => setIn('conversation_behavior', { quirks: e.target.value.split('\n') })} />
            </L>
            <L label="First thing they say"><input className={field} value={draft.chief_complaint.opening_line} onChange={(e) => setIn('chief_complaint', { opening_line: e.target.value })} /></L>
          </Section>

          <Section title="Personality and mood" preview={`${axesText(draft)} · starts ${EMOTION_LABEL[draft.start_emotion].toLowerCase()}`}>
            <Axes primary={draft.persona_axes.personality_primary} secondary={draft.persona_axes.personality_secondary ?? ''} recall={draft.persona_axes.recall}
              onChange={(v) => setIn('persona_axes', {
                ...(v.primary !== undefined && { personality_primary: v.primary || draft.persona_axes.personality_primary }),
                ...(v.secondary !== undefined && { personality_secondary: v.secondary || null }),
                ...(v.recall !== undefined && { recall: v.recall || draft.persona_axes.recall }),
              })} />
            <div className="space-y-1.5">
              <span className="block text-sm font-medium text-ink/80">Mood at the start</span>
              <Segmented value={draft.start_emotion} options={MOODS} cols={6} onChange={(v) => set('start_emotion', v)} />
            </div>
          </Section>

          <Section title="What they think and fear" preview={draft.ice.concerns}>
            <L label="What they think is going on"><textarea rows={2} className={field} value={draft.ice.ideas} onChange={(e) => setIn('ice', { ideas: e.target.value })} /></L>
            <L label="Private worries"><textarea rows={2} className={field} value={draft.ice.concerns} onChange={(e) => setIn('ice', { concerns: e.target.value })} /></L>
            <L label="What they hope for today"><textarea rows={2} className={field} value={draft.ice.expectations} onChange={(e) => setIn('ice', { expectations: e.target.value })} /></L>
          </Section>

          <Facts draft={draft} setFact={setFact}
            onRemove={(id) => set('facts', draft.facts.filter((f) => f.id !== id))}
            onAdd={() => set('facts', [...draft.facts, { id: `custom_${Date.now()}`, topic: 'New fact', truth: '', lay_answer: '', downplayed_answer: null, delivery: null, reveal: 'on_ask' }])} />

          <div className="rounded-3xl border border-dashed border-line-strong bg-workspace p-5">
            <p className="flex items-center gap-2 text-sm font-semibold"><Lock size={15} /> Diagnosis <span className="font-normal text-muted">· teachers only, revealed to students after the interview</span></p>
            <textarea rows={2} className={`${field} mt-3`} value={draft.hidden_diagnosis} onChange={(e) => set('hidden_diagnosis', e.target.value)} />
          </div>
        </section>
      )}

      {/* footer bar (review step) */}
      {step === 2 && draft && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-surface/90 backdrop-blur">
          <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-6 py-3">
            <button onClick={() => { setDraft(null); setError(null) }} disabled={!!busy} className="text-sm text-muted hover:text-ink">← Back to the form</button>
            <div className="flex items-center gap-3">
              {error && <ProblemText problem={error} />}
              <button onClick={save}
                disabled={!!busy || !draft.patient.name.trim() || !draft.facts.length || anchors.length < 2}
                className="flex items-center gap-2 rounded-full bg-action px-6 py-2.5 text-on-action shadow-lg shadow-action/20 transition hover:brightness-110 disabled:opacity-40">
                <Check size={16} /> {busy === 'saving' ? 'Saving…' : 'Save & start interview'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const axesText = (d: CaseFile) => {
  const { personality_primary: p, personality_secondary: s, recall } = d.persona_axes
  return [label(PERSONALITIES, p), s && label(PERSONALITIES, s), label(RECALL, recall)].filter(Boolean).join(' · ')
}

/** Main personality, optional second one (never the same) and recall */
function Axes({ primary, secondary, recall, onChange }: {
  primary: PersonalityType | ''
  secondary: PersonalityType | ''
  recall: Recall | ''
  onChange: (v: Partial<{ primary: PersonalityType | ''; secondary: PersonalityType | ''; recall: Recall | '' }>) => void
}) {
  return (
    <>
      <div className="space-y-1.5">
        <span className="block text-sm font-medium text-ink/80">Main personality</span>
        <Segmented value={primary} options={PERSONALITIES} cols={3}
          onChange={(v) => onChange(v === secondary ? { primary: v, secondary: '' } : { primary: v })} />
      </div>
      <div className="space-y-1.5">
        <span className="block text-sm font-medium text-ink/80">Second personality <span className="font-normal text-muted">· optional, shows less often</span></span>
        <Segmented<PersonalityType | 'none'> value={secondary || 'none'} options={[['none', 'None', 'Only the main one'], ...PERSONALITIES]} cols={4}
          disabled={primary ? [primary] : []} onChange={(v) => onChange({ secondary: v === 'none' ? '' : v })} />
      </div>
      <div className="space-y-1.5">
        <span className="block text-sm font-medium text-ink/80">Memory for health details</span>
        <Segmented value={recall} options={RECALL} onChange={(v) => onChange({ recall: v })} />
      </div>
    </>
  )
}

function ProblemText({ problem }: { problem: Problem }) {
  return (
    <div role="alert" className="max-w-xl text-sm">
      <p className="text-error">{problem.text}</p>
      {problem.hint && <p className="mt-0.5 text-muted">{problem.hint}</p>}
    </div>
  )
}

function Steps({ step }: { step: number }) {
  const names = ['Describe', 'Review', 'Interview']
  return (
    <ol className="flex items-center gap-2 text-xs">
      {names.map((n, i) => {
        const done = i + 1 < step
        const on = i + 1 === step
        return (
          <li key={n} className="flex items-center gap-2">
            <span className={`flex items-center gap-1.5 ${on ? 'font-semibold text-ink' : 'text-muted'}`}>
              <span className={`grid h-5 w-5 place-items-center rounded-full text-[10px] ${done ? 'bg-covered text-surface' : on ? 'bg-ink text-surface' : 'bg-line text-muted'}`}>
                {done ? <Check size={11} /> : i + 1}
              </span>
              {n}
            </span>
            {i < names.length - 1 && <span className="h-px w-6 bg-line-strong" />}
          </li>
        )
      })}
    </ol>
  )
}

function DraftProgress() {
  return (
    <div className="max-w-md flex-1" role="status">
      <p className="text-sm">Generating the Synthea record and interview case…</p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-line">
        <div className="draft-bar h-full rounded-full bg-action" />
      </div>
    </div>
  )
}

function SummaryCard({ draft }: { draft: CaseFile }) {
  const p = draft.patient
  return (
    <div className="rounded-3xl border border-line bg-surface p-6 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-muted">{draft.title}</p>
      <h1 className="mt-1 font-display text-3xl font-extrabold tracking-tight">{p.name}</h1>
      <p className="mt-1 text-muted">{p.age} years old · {p.sex} · {p.occupation}</p>
      <div className="mt-3 flex flex-wrap gap-2 text-xs">
        <span className="rounded-full bg-action/10 px-3 py-1 text-action">{axesText(draft)}</span>
        <span className="rounded-full bg-action/10 px-3 py-1 text-action">Starts {EMOTION_LABEL[draft.start_emotion].toLowerCase()}</span>
        <span className="rounded-full bg-line px-3 py-1 text-muted">{draft.facts.length} facts</span>
        <span className="rounded-full bg-line px-3 py-1 text-muted">{draft.facts.filter((f) => f.reveal === 'on_trust').length} held back until trusted</span>
      </div>
      <blockquote className="mt-4 border-l-4 border-action/40 pl-4 font-display text-lg leading-snug">“{draft.chief_complaint.opening_line}”</blockquote>
    </div>
  )
}

function Section({ title, preview, children }: { title: string; preview: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="rounded-3xl border border-line bg-surface shadow-sm">
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 px-5 py-4 text-left" aria-expanded={open}>
        <span className="min-w-0 flex-1">
          <span className="block font-semibold">{title}</span>
          {!open && <span className="mt-0.5 block truncate text-sm text-muted">{preview}</span>}
        </span>
        <span className="flex shrink-0 items-center gap-1 text-sm text-muted">
          {open ? <ChevronDown size={16} className="rotate-180" /> : <><Pencil size={14} /> Edit</>}
        </span>
      </button>
      {open && <div className="space-y-3 border-t border-line px-5 py-4">{children}</div>}
    </section>
  )
}

function Facts({ draft, setFact, onRemove, onAdd }: { draft: CaseFile; setFact: (id: string, v: Partial<CaseFact>) => void; onRemove: (id: string) => void; onAdd: () => void }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const groups = [...new Set(draft.facts.map((f) => groupOf(f.id)))]
  return (
    <section className="rounded-3xl border border-line bg-surface shadow-sm">
      <div className="px-5 pt-4">
        <p className="font-semibold">What they know <span className="font-normal text-muted">· {draft.facts.length} facts</span></p>
        <p className="mt-0.5 text-sm text-muted">Students only learn these by asking. Click a fact to change it.</p>
      </div>
      {groups.map((g) => (
        <div key={g} className="mt-3">
          <p className="px-5 text-xs font-medium uppercase tracking-wide text-muted">{g}</p>
          <ul className="mt-1">
            {draft.facts.filter((f) => groupOf(f.id) === g).map((f) => {
              const open = openId === f.id
              return (
                <li key={f.id} className={`border-t border-line first:border-t-0 ${open ? 'bg-workspace' : ''}`}>
                  <button onClick={() => setOpenId(open ? null : f.id)} className="flex w-full items-center gap-3 px-5 py-2.5 text-left hover:bg-workspace">
                    <span className="w-44 shrink-0 truncate text-sm font-medium first-letter:uppercase">{f.topic}</span>
                    <span className="min-w-0 flex-1 truncate text-sm text-muted">“{f.lay_answer}”</span>
                    <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs ${REVEAL[f.reveal].cls}`}>{REVEAL[f.reveal].label}</span>
                  </button>
                  {open && (
                    <div className="space-y-3 px-5 pb-4">
                      <div className="flex gap-2">
                        <L label="Topic"><input className={field} value={f.topic} onChange={(e) => setFact(f.id, { topic: e.target.value })} /></L>
                        <L label="When they reveal it">
                          <select className={field} value={f.reveal} onChange={(e) => setFact(f.id, { reveal: e.target.value as Reveal })}>
                            {Object.entries(REVEAL).map(([v, r]) => <option key={v} value={v}>{r.label}</option>)}
                          </select>
                        </L>
                      </div>
                      <L label="What they say"><input className={field} value={f.lay_answer} onChange={(e) => setFact(f.id, { lay_answer: e.target.value })} /></L>
                      <L label="What they say at first (if they downplay it)">
                        <input className={field} value={f.downplayed_answer ?? ''} placeholder="Leave empty if they answer straight away" onChange={(e) => setFact(f.id, { downplayed_answer: e.target.value || null })} />
                      </L>
                      <L label="Medical background (teachers only)"><input className={field} value={f.truth} onChange={(e) => setFact(f.id, { truth: e.target.value })} /></L>
                      <button onClick={() => onRemove(f.id)} className="flex items-center gap-1.5 text-sm text-muted hover:text-error"><Trash2 size={14} /> Remove fact</button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      ))}
      <div className="px-5 py-4">
        <button onClick={onAdd} className="flex items-center gap-1.5 rounded-full border border-line-strong px-4 py-2 text-sm hover:border-ink/30"><Plus size={15} /> Add fact</button>
      </div>
    </section>
  )
}

function Segmented<T extends string>({ value, options, onChange, cols, disabled = [] }: {
  value: T | ''
  options: [T, string, string?][]
  onChange: (v: T) => void
  cols?: number // columns; default: all options in one row
  disabled?: T[]
}) {
  return (
    <div role="radiogroup" className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cols ?? options.length}, minmax(0, 1fr))` }}>
      {options.map(([k, text, hint]) => (
        <button key={k} type="button" role="radio" aria-checked={value === k} disabled={disabled.includes(k)} onClick={() => onChange(k)}
          className={`rounded-xl border px-3 ${hint ? 'py-1.5' : 'h-10'} text-left transition disabled:cursor-not-allowed disabled:opacity-35 ${value === k ? 'border-action bg-action/5 ring-2 ring-action/15' : 'border-line-strong hover:border-ink/30'}`}>
          <span className={`block text-[15px] font-medium ${value === k ? 'text-action' : ''}`}>{text}</span>
          {hint && <span className="mt-0.5 block text-xs text-muted">{hint}</span>}
        </button>
      ))}
    </div>
  )
}

// One form section: title and hint on the left, controls on the right
function Row({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="grid gap-4 py-7 lg:grid-cols-[220px_1fr] lg:gap-10">
      <p className="text-lg font-semibold">{title}</p>
      <div className="min-w-0 space-y-4">{children}</div>
    </div>
  )
}

function L({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block flex-1 space-y-1.5 text-sm font-medium text-ink/80">
      <span className="block">{label}</span>
      {children}
    </label>
  )
}
