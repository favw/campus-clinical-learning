import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'
import devApi from './dev-api.ts'

export default defineConfig(({ mode }) => {
  // '' = load ALL vars from .env / .env.local, including secret ones without the VITE_ prefix.
  // They are only used server-side in dev-api.ts and never reach the browser bundle.
  const env = loadEnv(mode, process.cwd(), '')
  return {
    plugins: [react(), tailwindcss(), devApi(env)],
  }
})
