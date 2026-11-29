/**
 * Small server-side API that runs inside the Vite dev server (`npm run dev`).
 * It keeps secret keys out of the browser until the real backend takes over.
 *
 *   GET  /api/avatar/status  → { avatar: boolean, tts: boolean }  which keys are configured
 *   POST /api/avatar/token   { faceId }                 → { session_token }   (Simli, valid 5 min)
 *   POST /api/tts            { text, emotion, voice, persona } → raw PCM16 mono 24 kHz (OpenAI TTS)
 *
 * Keys come from frontend/.env.local (git-ignored):  SIMLI_API_KEY=…  OPENAI_API_KEY=…
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Plugin } from 'vite'

type Env = Record<string, string>

const EMOTION_TONE: Record<string, string> = {
  dismissive: 'Casual and flat, slightly bored. Downplay everything with a dry, wry tone.',
  guarded: 'Short and hesitant, a little evasive. Speak slightly quieter with small pauses before answering.',
  defensive: 'Irritated and clipped. A bit sharp and slightly faster, like you feel judged.',
  open: 'Warmer and more relaxed. Sincere, a little slower, like you have started to trust the doctor.',
  anxious: 'Worried and a bit breathless. Slightly fast, voice a little shaky, rising intonation at the end of sentences.',
  reassured: 'Calmer and relieved. Softer and slower, grateful.',
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}

export default function devApi(env: Env): Plugin {
  const simliKey = env.SIMLI_API_KEY
  const openaiKey = env.OPENAI_API_KEY
  const ttsModel = env.OPENAI_TTS_MODEL || 'gpt-4o-mini-tts'

  return {
    name: 'clinicatrace-dev-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url?.split('?')[0]
        try {
          if (url === '/api/avatar/status' && req.method === 'GET') {
            return send(res, 200, { avatar: !!simliKey, tts: !!openaiKey })
          }

          if (url === '/api/avatar/token' && req.method === 'POST') {
            if (!simliKey) return send(res, 501, { error: 'SIMLI_API_KEY is not set' })
            const { faceId } = await readJson(req)
            const r = await fetch('https://api.simli.ai/compose/token', {
              method: 'POST',
              headers: { 'x-simli-api-key': simliKey, 'Content-Type': 'application/json' },
              body: JSON.stringify({ faceId, handleSilence: true, maxSessionLength: 1200, maxIdleTime: 300 }),
            })
            const data = (await r.json().catch(() => ({}))) as { session_token?: string }
            if (!r.ok) return send(res, r.status, { error: 'Simli token request failed', detail: data })
            return send(res, 200, { session_token: data.session_token })
          }

          if (url === '/api/tts' && req.method === 'POST') {
            if (!openaiKey) return send(res, 501, { error: 'OPENAI_API_KEY is not set' })
            const { text, emotion, voice, persona } = (await readJson(req)) as Record<string, string>
            const instructions = [persona, EMOTION_TONE[emotion] ?? ''].filter(Boolean).join(' ')
            const r = await fetch('https://api.openai.com/v1/audio/speech', {
              method: 'POST',
              headers: { Authorization: `Bearer ${openaiKey}`, 'Content-Type': 'application/json' },
              body: JSON.stringify({ model: ttsModel, voice: voice || 'ash', input: text, instructions, response_format: 'pcm' }),
            })
            if (!r.ok || !r.body) return send(res, r.status || 502, { error: 'TTS request failed', detail: await r.text() })
            res.statusCode = 200
            res.setHeader('Content-Type', 'application/octet-stream') // PCM16 LE, mono, 24 kHz
            const reader = r.body.getReader()
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              res.write(Buffer.from(value))
            }
            return res.end()
          }
        } catch (e) {
          return send(res, 500, { error: (e as Error).message })
        }
        next()
      })
    },
  }
}
