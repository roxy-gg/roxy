import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:net'
import type { GitAccount, GitProvider } from '../../shared/hosting'
import { getDb } from '../db/database'
import { decryptSecret, encryptSecret } from '../services/secure'
import { gitGrant, gitIdentity, LoginRequired, refreshGrant, type GitGrant } from './git-auth'

type Row = { provider: GitProvider; revision: string; data: string; invalid: number }

function read(provider: GitProvider) {
  return getDb().prepare('SELECT * FROM hosting_git WHERE provider=?').get(provider) as
    | Row
    | undefined
}

function decode(row: Row) {
  const value = JSON.parse(decryptSecret({ data: row.data, encrypted: true }))
  const grant = gitGrant.parse(value.grant)
  if (grant.provider !== row.provider) throw Error('provider')
  return { grant, id: String(value.id), identity: String(value.identity) }
}

function encode(value: ReturnType<typeof decode>): string {
  const payload = encryptSecret(JSON.stringify(value))
  if (!payload.encrypted) throw Error('keychain')
  return payload.data
}

export function gitAccounts(): GitAccount[] {
  const rows = getDb().prepare('SELECT * FROM hosting_git').all() as Row[]
  return rows.map((row) => {
    const { grant, identity } = decode(row)
    const renewable =
      !!grant.refreshToken &&
      (!grant.refreshTokenExpiresAt || grant.refreshTokenExpiresAt > Date.now())
    return {
      provider: row.provider,
      revision: row.revision,
      identity,
      organization: grant.organization,
      renewable,
      needsLogin:
        !!row.invalid || (!renewable && !!grant.expiresAt && grant.expiresAt <= Date.now())
    }
  })
}

export async function connectGit(grant: GitGrant, revision?: string): Promise<void> {
  const user = await gitIdentity(grant)
  const current = read(grant.provider)
  if (current?.revision !== revision) throw Error('stale')
  if (current) {
    const old = decode(current)
    if (old.id !== user.id || old.grant.organization !== grant.organization) throw Error('provider')
  }
  getDb()
    .prepare('INSERT OR REPLACE INTO hosting_git(provider,revision,data,invalid) VALUES (?,?,?,0)')
    .run(grant.provider, randomUUID(), encode({ grant, ...user }))
}

export function disconnectGit(provider: GitProvider, revision: string): void {
  if (
    !getDb()
      .prepare('DELETE FROM hosting_git WHERE provider=? AND revision=?')
      .run(provider, revision).changes
  )
    throw Error('stale')
}

// A rotating refresh token may only be redeemed once, even for concurrent fetches.
const refreshing = new Map<string, Promise<void>>()
async function renew(row: Row): Promise<void> {
  const value = decode(row)
  try {
    value.grant = await refreshGrant(value.grant)
    getDb()
      .prepare('UPDATE hosting_git SET data=? WHERE revision=?')
      .run(encode(value), row.revision)
  } catch (error) {
    if (error instanceof LoginRequired)
      getDb().prepare('UPDATE hosting_git SET invalid=1 WHERE revision=?').run(row.revision)
    throw error
  } finally {
    refreshing.delete(row.revision)
  }
}

export async function gitCredential(verb: string, input: string): Promise<string> {
  if (verb !== 'get' && verb !== 'erase') return ''
  const fields = new Map<string, string>()
  for (const line of input.split('\n')) {
    if (!line) break
    const i = line.indexOf('=')
    if (i < 1) return ''
    const key = line.slice(0, i)
    // Git can advertise several capabilities or authentication challenges.
    if (key.endsWith('[]')) continue
    if (fields.has(key)) return ''
    fields.set(key, line.slice(i + 1))
  }
  if (fields.get('protocol') !== 'https') return ''
  const host = fields.get('host')
  const provider =
    host === 'github.com'
      ? 'github'
      : host === 'gitlab.com'
        ? 'gitlab'
        : host === 'dev.azure.com'
          ? 'azure-devops'
          : undefined
  if (!provider) return ''
  const row = read(provider)
  if (!row || row.invalid) return ''
  let { grant } = decode(row)
  if (
    grant.organization &&
    fields.get('path')?.split('/')[0].toLowerCase() !== grant.organization.toLowerCase()
  )
    return ''
  if (verb === 'erase') {
    if (fields.get('password') === grant.accessToken)
      getDb().prepare('UPDATE hosting_git SET invalid=1 WHERE revision=?').run(row.revision)
    return ''
  }
  if (grant.expiresAt && grant.expiresAt <= Date.now() + 60_000) {
    if (!refreshing.has(row.revision)) refreshing.set(row.revision, renew(row))
    await refreshing.get(row.revision)
    const latest = read(provider)
    if (!latest || latest.invalid || latest.revision !== row.revision) return ''
    grant = decode(latest).grant
  }
  return `username=${provider === 'gitlab' ? 'oauth2' : 'x-access-token'}\npassword=${grant.accessToken}\n\n`
}

// Private to the hosted service user, never routed through the pairing gateway.
// Git asks on demand; no passwords in config, process arguments or inherited env.
export async function startGitHelper(): Promise<void> {
  const path = '/run/roxy/git.sock'
  await fs.rm(path, { force: true })
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    let request = ''
    socket.setTimeout(20000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.setEncoding('utf8').on('data', (part) => {
      request += part
      if (request.length > 65536) socket.destroy()
    })
    socket.on('end', async () => {
      const i = request.indexOf('\n')
      const response = await gitCredential(request.slice(0, i), request.slice(i + 1)).catch(
        () => ''
      )
      socket.end(response)
    })
  })
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(path, resolve))
  await fs.chmod(path, 0o600)
  // python3 is installed by the hosting installer. Isolated mode ignores project modules.
  const helper = `!f() { /usr/bin/python3 -I -c 'import socket,sys
s=socket.socket(socket.AF_UNIX)
s.connect("${path}")
s.sendall(sys.argv[1].encode()+b"\\n"+sys.stdin.buffer.read(65536))
s.shutdown(socket.SHUT_WR)
sys.stdout.buffer.write(s.makefile("rb").read())' "$1"; }; f`
  const config = [
    ['credential.https://dev.azure.com.useHttpPath', 'true'],
    ['credential.helper', helper]
  ]
  let count = Number(process.env.GIT_CONFIG_COUNT ?? 0)
  for (const [key, value] of config) {
    process.env[`GIT_CONFIG_KEY_${count}`] = key
    process.env[`GIT_CONFIG_VALUE_${count++}`] = value
  }
  process.env.GIT_CONFIG_COUNT = String(count)
}
