import net from 'node:net'
const [, , name, platform, harness, ...available] = process.argv
const s = net.connect((process.env.ATC_SETUP_SOCKET || '/tmp/atc-setup.sock') + '.local-worker')
let data = ''
s.setTimeout(3500, () => s.destroy(new Error('timeout')))
s.on('connect', () => s.write(JSON.stringify({ name, platform, harness, available }) + '\n'))
s.on('data', (chunk) => { data += chunk.toString() })
s.on('end', () => {
  try {
    const result = JSON.parse(data)
    if (!/^dev_[a-f0-9]{32}$/.test(result.id) || !/^[A-Za-z0-9_-]{43}$/.test(result.ticket)) throw Error('refused')
    process.stdout.write(JSON.stringify({ ID: result.id, Ticket: result.ticket }) + '\n')
  } catch {
    console.error('Local worker pairing request refused')
    process.exitCode = 1
  }
})
s.on('error', () => {
  console.error('Local worker pairing socket unavailable')
  process.exitCode = 1
})
