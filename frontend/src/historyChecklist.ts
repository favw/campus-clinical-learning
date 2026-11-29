import type { Finding } from './types'

const symptomIds = [
  'cc_character', 'cc_location', 'cc_onset', 'cc_trigger', 'cc_triggers',
  'cc_duration', 'cc_frequency', 'cc_radiation',
]

export function historyChecklist(findings: Finding[]) {
  const history = findings.filter((finding) => finding.group === 'history')
  const symptoms = symptomIds.flatMap((id) => history.filter((finding) => finding.id === id))
  const sections = [
    { label: 'Family history', items: history.filter(({ id }) => id.startsWith('fam_')) },
    { label: 'Patient history', items: history.filter(({ id }) => id.startsWith('pmh_')) },
    { label: 'Medications', items: history.filter(({ id }) => id.startsWith('med_')) },
    { label: 'Social history', items: history.filter(({ id }) => id.startsWith('soc_')) },
    { label: 'Allergies', items: history.filter(({ id }) => id === 'allergies' || id.startsWith('all_') || id.startsWith('allergy_')) },
  ]
  const grouped = new Set([...symptoms, ...sections.flatMap(({ items }) => items)])
  return { symptoms, sections, other: history.filter((finding) => !grouped.has(finding)) }
}
