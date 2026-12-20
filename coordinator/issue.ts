import net from 'node:net'
const conn = net.connect('/tmp/atc-setup.sock')
conn.on('data', (b) => process.stdout.write(b))
conn.on('error', () => {
  console.error('Setup service unavailable')
  process.exitCode = 1
})
