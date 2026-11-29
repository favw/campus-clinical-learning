import { useSyncExternalStore } from 'react'

// Completed interviews, stored in this browser only (demo; not tamper-proof).
// An interview counts once the student submits their reasoning in Review.

export const BONUS_TARGET = 5 // first level (kept for older code)

// Badge levels. Bonus points are a placeholder: the university decides how many exam points a level is worth.
export interface Tier {
  name: 'Bronze' | 'Silver' | 'Gold'
  at: number // completed interviews needed
  points: number // exam bonus points
  color: string
}
export const TIERS: Tier[] = [
  { name: 'Bronze', at: 5, points: 2, color: '#B7793F' },
  { name: 'Silver', at: 10, points: 4, color: '#8A94A6' },
  { name: 'Gold', at: 15, points: 6, color: '#D4A017' },
]
export const tierFor = (n: number) => [...TIERS].reverse().find((t) => n >= t.at) ?? null
export const nextTier = (n: number) => TIERS.find((t) => n < t.at) ?? null

// The student's name for the certificate (no logins in this prototype)
const NAME_KEY = 'clinicatrace.student'
export const getStudentName = () => localStorage.getItem(NAME_KEY) ?? ''
export const setStudentName = (name: string) => localStorage.setItem(NAME_KEY, name)

export interface CompletedInterview {
  case_id: string
  patient_name: string
  date: string // ISO
  questions: number // student turns
  facts_uncovered: number
}

const KEY = 'clinicatrace.progress'
const listeners = new Set<() => void>()
let cache: CompletedInterview[] | null = null

// Demo shortcut: ?progress=N fills in N sample interviews (e.g. 4, then finish one live to see the confetti)
const demo = new URLSearchParams(window.location.search).get('progress')
if (demo !== null) {
  const sample = [['angina_anxious', 'Karen Whitfield'], ['angina_downplayer', 'Ravi Sharma']]
  const count = Math.min(20, Number(demo) || 0)
  const list = Array.from({ length: count }, (_, i) => ({
    case_id: sample[i % 2][0],
    patient_name: sample[i % 2][1],
    date: new Date(Date.now() - (count - i) * 86400000).toISOString(), // one per day, up to yesterday
    questions: 8 + i,
    facts_uncovered: 6 + i,
  }))
  localStorage.setItem(KEY, JSON.stringify(list))
}

const get = () => (cache ??= JSON.parse(localStorage.getItem(KEY) ?? '[]') as CompletedInterview[])

export function recordInterview(entry: CompletedInterview) {
  cache = [...get(), entry]
  localStorage.setItem(KEY, JSON.stringify(cache))
  listeners.forEach((l) => l())
}

export function useProgress() {
  return useSyncExternalStore((cb) => {
    listeners.add(cb)
    return () => listeners.delete(cb)
  }, get)
}
