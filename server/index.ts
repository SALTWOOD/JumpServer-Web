import { buildApp } from './app.js'
import { DEMO_MODE, HOST, PORT } from './config.js'

const app = await buildApp()
try {
  await app.listen({ port: PORT, host: HOST })
  console.log(`\n  Jump control plane is running`)
  console.log(`  → http://localhost:${PORT}`)
  console.log(`  → demo mode: ${DEMO_MODE ? 'ON (passkey login + developer preview)' : 'OFF (Passkey-only, first-run setup enabled)'}\n`)
} catch (err) {
  console.error('Failed to start Jump:', err)
  process.exit(1)
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, async () => {
    try {
      await app.close()
    } finally {
      process.exit(0)
    }
  })
}
