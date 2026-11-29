import { useEffect, useRef } from 'react'
import type { PatientCase } from '../types'

// The patient's video frame. Built for a realistic talking AI avatar
// (e.g. a streaming avatar service). Until one is connected, it shows a
// neutral placeholder.
//
// To plug in the real avatar, pass ONE of:
//   stream: a MediaStream from the avatar provider (WebRTC)
//   src:    a video URL
// The avatar itself carries the emotion (face + voice), so nothing here
// writes the mood as text.

export default function AvatarStage({
  patient,
  speaking = false,
  stream,
  src,
  className = '',
}: {
  patient: PatientCase
  speaking?: boolean
  stream?: MediaStream | null
  src?: string
  className?: string
}) {
  const videoRef = useRef<HTMLVideoElement>(null)

  useEffect(() => {
    if (videoRef.current && stream) videoRef.current.srcObject = stream
  }, [stream])

  const hasVideo = !!stream || !!src

  return (
    <div className={`relative aspect-[4/5] overflow-hidden rounded-3xl bg-line ${className}`}>
      {hasVideo ? (
        <video ref={videoRef} src={src} autoPlay playsInline className="h-full w-full object-cover" aria-label={patient.patient_name} />
      ) : (
        <Placeholder name={patient.patient_name} />
      )}

      {/* speaking indicator */}
      <div className={`absolute bottom-4 left-1/2 flex h-5 -translate-x-1/2 items-end gap-1 transition-opacity duration-300 ${speaking ? 'opacity-100' : 'opacity-0'}`} aria-hidden="true">
        {[0.5, 0.9, 0.6, 1, 0.7].map((h, i) => (
          <span key={i} className="speak-bar w-1 rounded-full bg-surface" style={{ height: `${h * 100}%`, animationDelay: `${i * 0.12}s` }} />
        ))}
      </div>
    </div>
  )
}

function Placeholder({ name }: { name: string }) {
  return (
    <svg viewBox="0 0 200 250" className="h-full w-full" role="img" aria-label={`${name} (video avatar placeholder)`}>
      <defs>
        <linearGradient id="avatar-bg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#EEF0F6" />
          <stop offset="100%" stopColor="#DADEE9" />
        </linearGradient>
      </defs>
      <rect width="200" height="250" fill="url(#avatar-bg)" />
      {/* head & shoulders silhouette */}
      <circle cx="100" cy="98" r="38" fill="#C3C8D6" />
      <path d="M28 250 C30 188 62 160 100 160 C138 160 170 188 172 250 Z" fill="#C3C8D6" />
    </svg>
  )
}
