// End-to-end relay smoke test:
//   node scripts/relay-smoke.mjs "http://relay.example/r/<instance>/mobile/#pair=..."
// Pairs a throwaway device through the relay, calls the encrypted API, checks the
// streaming-to-polling fallback, then revokes itself so the device list stays clean.
import { parsePairLink, pairWithPayload, MobileClient } from '../mobile/crypto.js'

const link = process.argv[2]
if (!link) {
  console.error('usage: node scripts/relay-smoke.mjs "<pairing link>"')
  process.exit(2)
}
if (!globalThis.navigator) {
  globalThis.navigator = { userAgent: 'Node relay smoke test' }
}

const payload = parsePairLink(link)
console.log(`pairing through ${payload.u} (instance ${payload.i})`)
const creds = await pairWithPayload(payload)
console.log(`paired as ${creds.deviceName}; host ${creds.hostName}`)
const client = new MobileClient(creds)
let failed = false
try {
  const status = await client.get('/status')
  console.log(`status ok: instance=${status.instanceId} host=${status.hostName} port=${status.server?.port}`)
  const sessions = await client.get('/sessions')
  console.log(`sessions ok: ${sessions.sessions?.length ?? 0} session(s)`)
  const workspaces = await client.get('/workspaces')
  console.log(`workspaces ok: ${workspaces.workspaces?.length ?? 0} workspace(s)`)
  let streamCode = 'stream-unexpectedly-worked'
  try {
    for await (const frame of client.streamSse('/events/stream')) {
      console.log(`stream frame: ${frame?.type}`)
      break
    }
  } catch (error) {
    streamCode = error.code || error.message
  }
  if (streamCode !== 'relay_stream_unsupported') {
    console.error(`expected relay_stream_unsupported, got ${streamCode}`)
    failed = true
  } else {
    console.log('stream fallback ok: relay_stream_unsupported (client will poll)')
  }
  await client.post('/push-token', { token: 'relay-smoke' })
  console.log('encrypted POST ok')
} finally {
  try {
    await client.post('/device-credential/revoke', {})
    console.log('smoke device revoked')
  } catch (error) {
    console.error(`could not revoke smoke device: ${error.message}`)
    failed = true
  }
}
if (failed) process.exit(1)
