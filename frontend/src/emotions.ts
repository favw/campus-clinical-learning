import type { Emotion } from './types'

/** Shown only after the interview (Review transcript). During the interview,
 *  mood comes through the voice and the avatar's face, never as text. */
export const EMOTION_LABEL: Record<Emotion, string> = {
  dismissive: 'Dismissive',
  guarded: 'Guarded',
  defensive: 'Defensive',
  open: 'Open',
  anxious: 'Anxious',
  reassured: 'Reassured',
}
