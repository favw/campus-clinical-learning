import { useSyncExternalStore } from 'react'

// Debug mode shows round-trip latency per turn. Toggle in the header,
// or open the app with ?debug in the URL.

const KEY = 'rounds.debug'
const listeners = new Set<() => void>()

if (new URLSearchParams(window.location.search).has('debug')) localStorage.setItem(KEY, '1')

const get = () => localStorage.getItem(KEY) === '1'

export function setDebug(on: boolean) {
  localStorage.setItem(KEY, on ? '1' : '0')
  listeners.forEach((l) => l())
}

export function useDebug() {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    get,
  )
}
