import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    // Die Standard-Mailtexte liegen bei den Edge Functions (eine Quelle für beide Seiten).
    fs: { allow: ['.', '../supabase/functions/_shared/mailtexte.ts'] },
  },
})
