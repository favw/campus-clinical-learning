const farewell = /^(?:(?:thanks|thank you)(?: (?:very much|so much|for your time|for speaking with me|for talking with me))? (?:and )?)?(?:good ?bye(?: for now)?|bye(?:[- ]bye)?|farewell|take care|have a (?:good|great|nice|lovely) (?:day|evening|weekend)|see you (?:later|soon|next time|at your follow[- ]?up)|that(?:'s| is) all (?:for (?:now|today)|i needed)(?: (?:thanks|thank you))?)$/

export function isInterviewGoodbye(text: string): boolean {
  const closing = text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
    .replace(/[.!]+$/, '')
    .replace(/[,;] (?:thanks|thank you)$/, '')
    .split(/[.!?;,]/).at(-1)?.trim()
  return Boolean(closing && farewell.test(closing))
}
