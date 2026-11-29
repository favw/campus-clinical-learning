import { useState } from 'react'
import OrbAvatar from '../components/OrbAvatar'
import type { Emotion } from '../types'

// Team preview of the six moods (open with ?orbs). Labels here only; never in the interview.

const MOODS: Emotion[] = ['anxious', 'dismissive', 'defensive', 'guarded', 'open', 'reassured']

export default function OrbPreview() {
  const [speaking, setSpeaking] = useState(false)
  return (
    <div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={speaking} onChange={(e) => setSpeaking(e.target.checked)} /> Speaking
      </label>
      <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3">
        {MOODS.map((m) => (
          <div key={m} className="rounded-3xl border border-line bg-surface p-4 text-center">
            <OrbAvatar emotion={m} speaking={speaking} label={m} className="w-full" />
            <p className="text-sm text-muted">{m}</p>
          </div>
        ))}
      </div>
    </div>
  )
}
