import { useEffect, type ReactNode } from 'react'
import { setDebug, useDebug } from '../hooks/useDebug'
import ProgressTracker from './ProgressTracker'

export default function Layout({ children }: { children: ReactNode }) {
  const debug = useDebug()

  // Shift + D toggles debug mode (latency per turn). Also: open the app with ?debug
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement
      if (e.shiftKey && e.key.toLowerCase() === 'd' && !typing) setDebug(!debug)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [debug])

  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-7xl items-baseline gap-4 px-6 pb-2 pt-5">
        <span className="pl-[25px] font-display text-xl font-extrabold tracking-tight">PatientSim</span>
        <ProgressTracker />
      </header>
      <main className="mx-auto max-w-7xl px-6 pb-6 pt-3">{children}</main>
    </div>
  )
}
