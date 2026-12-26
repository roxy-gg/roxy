import { request, Agent } from 'node:https'
import { connect } from 'node:tls'
import { createHash } from 'node:crypto'
import { gzip } from 'node:zlib'
import { promisify } from 'node:util'

export async function post(
  address: string,
  pin: string,
  body: unknown,
  token?: string
): Promise<unknown> {
  if (!/^[\w.-]+:\d{1,5}$/.test(address)) throw Error('address')
  const [host, port] = address.split(':')
  const data = Buffer.from(JSON.stringify(body))
  const zip = !!token && data.length > 8192
  const payload = zip ? await promisify(gzip)(data) : data
  if (payload.length > 64 * 1024 * 1024) throw Error('size')
  // A self-signed instance is identified by the DER pin from the installer, not public CAs.
  // Do not hand the socket to HTTP (even headers) until pin verification succeeds.
  const socket = connect({
    host,
    port: Number(port),
    rejectUnauthorized: false,
    minVersion: 'TLSv1.2'
  })
  try {
    await new Promise<void>((resolve, reject) => {
      socket
        .once('error', reject)
        .once('secureConnect', resolve)
        .setTimeout(8000, () => socket.destroy(Error('timeout')))
    })
    if (createHash('sha256').update(socket.getPeerCertificate().raw).digest('hex') !== pin)
      throw Error('pin')
    socket.setTimeout(0)
    const agent = new Agent({ keepAlive: false })
    agent.createConnection = () => socket
    return await new Promise((resolve, reject) => {
      const req = request(
        {
          host,
          port,
          agent,
          method: 'POST',
          path: token ? '/v1/call' : '/v1/pair',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': payload.length,
            ...(zip ? { 'Content-Encoding': 'gzip' } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {})
          }
        },
        (res) => {
          const chunks: Buffer[] = []
          let size = 0
          res
            .on('error', reject)
            .on('data', (chunk: Buffer) => {
              size += chunk.length
              if (size > 24 * 1024 * 1024) {
                res.destroy(Error('size'))
                return
              }
              chunks.push(chunk)
            })
            .on('end', () => {
              if (res.statusCode !== 200) {
                reject(Error(`hosting:${res.statusCode}`))
                return
              }
              try {
                resolve(JSON.parse(Buffer.concat(chunks).toString()))
              } catch {
                reject(Error('response'))
              }
            })
        }
      )
      req
        .on('error', reject)
        .setTimeout(
          zip ||
            [
              'finishUpload',
              'compact',
              'models',
              'setConfig',
              'exportCommits',
              'installSubscription'
            ].includes((body as { op?: string })?.op ?? '')
            ? 100000
            : 20000,
          () => req.destroy(Error('timeout'))
        )
        .end(payload)
    })
  } finally {
    socket.destroy()
  }
}
