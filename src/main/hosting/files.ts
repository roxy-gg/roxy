import { promises as fs } from 'node:fs'
import { basename, join, dirname, relative } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { projectName, type uploadIssue } from '../../shared/hosting'
import { randomUUID } from 'node:crypto'
import { gitBase, connectBase } from './repository'

const git = promisify(execFile)
const excluded =
  /^(?:\.git|\.svn|\.hg|node_modules|target|dist|build|\.next|__pycache__|\.venv|\.env.*|\.npmrc|\.netrc|\.ssh|\.aws|\.gnupg|\.pypirc|\.docker|\.git-credentials|\.mcp\.json|mcp\.json|credentials.*|secrets?.*|id_rsa.*|id_ed25519.*|.*\.(?:pem|p12|pfx|key|sqlite|db))$/i
export function allowed(path: string): boolean {
  return (
    path.length <= 1024 &&
    !/[\\:\x00-\x1f]/.test(path) &&
    path.split('/').every((part) => part && part !== '.' && part !== '..' && !excluded.test(part))
  )
}
const MiB = 1024 * 1024
const maxBytes = 512 * MiB
const maxFiles = 50000
const fileSchema = z.object({
  path: z.string().refine(allowed),
  data: z
    .string()
    .max(Math.ceil((32 * MiB) / 3) * 4)
    .base64(),
  executable: z.boolean()
})
type FileEntry = z.infer<typeof fileSchema>
export const upload = z.object({
  op: z.literal('upload'),
  project: projectName,
  files: fileSchema.array().max(12000)
})
const ticket = z.object({ ticket: z.string().uuid() })
export const transfer = z.discriminatedUnion('op', [
  z.object({ op: z.literal('beginUpload'), project: projectName }),
  ticket.extend({ op: z.literal('uploadBatch'), files: fileSchema.array().min(1).max(2000) }),
  ticket.extend({ op: z.literal('finishUpload'), base: gitBase.optional() }),
  ticket.extend({ op: z.literal('abortUpload') })
])

export class SnapshotError extends Error {
  constructor(readonly issue: z.infer<typeof uploadIssue>) {
    super(issue.reason)
  }
}

async function hasGit(dir: string): Promise<boolean> {
  try {
    await fs.lstat(join(dir, '.git'))
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw e
  }
}

async function gitSelection(dir: string, rel: string): Promise<Set<string>> {
  try {
    const { stdout } = await git(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: dir, maxBuffer: 32 * MiB, windowsHide: true }
    )
    const selected = new Set<string>()
    for (const file of stdout.split('\0')) {
      if (!file) continue
      let path = rel ? `${rel}/${file}` : file
      while (path && !selected.has(path)) {
        selected.add(path)
        path = path.slice(0, Math.max(0, path.lastIndexOf('/')))
      }
    }
    return selected
  } catch {
    throw new SnapshotError({ reason: 'git', path: rel || basename(dir) })
  }
}

export async function snapshot(
  root: string,
  project = basename(root),
  sendBatch?: (files: FileEntry[]) => Promise<void>
): Promise<z.infer<typeof upload>> {
  if (!projectName.safeParse(project).success)
    throw new SnapshotError({ reason: 'name', path: project })
  root = await fs.realpath(root).catch(() => {
    throw new SnapshotError({ reason: 'read', path: project })
  })
  let files: FileEntry[] = []
  let bytes = 0
  let batchBytes = 0
  const entries: { path: string; size: number; executable: boolean }[] = []
  // Preflight before transferring anything. A selected subdirectory may be
  // inside a repository; a workspace may contain several independent repos.
  async function walk(rel: string, selection?: Set<string>): Promise<void> {
    const dir = join(root, rel)
    let selected = selection
    if (!rel) {
      for (let parent = root; ; parent = dirname(parent)) {
        if (await hasGit(parent)) {
          selected = await gitSelection(dir, rel)
          break
        }
        if (parent === dirname(parent)) break
      }
    } else if (await hasGit(dir)) selected = await gitSelection(dir, rel)
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (!allowed(path) || entry.isSymbolicLink() || (selected && !selected.has(path))) continue
      if (entry.isDirectory()) {
        await walk(path, selected)
        continue
      }
      if (!entry.isFile()) continue
      const file = join(root, path)
      const stat = await fs.lstat(file)
      if (!stat.isFile()) continue
      bytes += stat.size
      if (stat.size > 32 * MiB) throw new SnapshotError({ reason: 'fileSize', path })
      if (bytes > maxBytes) throw new SnapshotError({ reason: 'totalSize', path })
      if (entries.length >= maxFiles) throw new SnapshotError({ reason: 'fileCount', path })
      if (!sendBatch && (stat.size > 12 * MiB || bytes > 48 * MiB || entries.length >= 12000))
        throw new SnapshotError({ reason: 'upgrade', path })
      entries.push({ path, size: stat.size, executable: !!(stat.mode & 0o111) })
    }
  }
  try {
    await walk('')
  } catch (e) {
    if (e instanceof SnapshotError) throw e
    throw new SnapshotError({
      reason: 'read',
      path: basename((e as NodeJS.ErrnoException).path || root)
    })
  }
  if (!entries.length && (!sendBatch || (await fs.readdir(root)).some((name) => name !== '.git')))
    throw new SnapshotError({ reason: 'empty', path: project })
  for (const { path, size, executable } of entries) {
    if (sendBatch && files.length && (batchBytes + size > 12 * MiB || files.length >= 2000)) {
      await sendBatch(files)
      files = []
      batchBytes = 0
    }
    const file = join(root, path)
    try {
      if (relative(file, await fs.realpath(file)) || !(await fs.lstat(file)).isFile())
        throw Error('changed')
      const data = await fs.readFile(file)
      if (data.length !== size) throw Error('changed')
      files.push({ path, executable, data: data.toString('base64') })
      batchBytes += size
    } catch {
      throw new SnapshotError({ reason: 'read', path })
    }
  }
  if (sendBatch && files.length) {
    await sendBatch(files)
    files = []
  }
  return { op: 'upload', project, files }
}

const transfers = new Map<
  string,
  {
    project: string
    dir: string
    bytes: number
    count: number
    busy: boolean
    timer: NodeJS.Timeout
  }
>()
export async function receive(
  root: string,
  input: z.infer<typeof transfer>
): Promise<{ ticket: string } | { workspacePath: string } | undefined> {
  if (input.op === 'beginUpload') {
    if (
      await fs.lstat(join(root, input.project)).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e
        return null
      })
    )
      throw Object.assign(Error('EEXIST'), { code: 'EEXIST' })
    const ticket = randomUUID()
    const dir = join(root, `.upload-${ticket}`)
    if (transfers.size >= 4) throw Error('uploadBusy')
    const timer = setTimeout(
      () => void receive(root, { op: 'abortUpload', ticket }).catch(() => {}),
      10 * 60_000
    ).unref()
    transfers.set(ticket, { dir, project: input.project, count: 0, bytes: 0, busy: false, timer })
    try {
      await fs.mkdir(dir, { mode: 0o700 })
    } catch (e) {
      clearTimeout(timer)
      transfers.delete(ticket)
      throw e
    }
    return { ticket }
  }
  const batch = transfers.get(input.ticket)
  if (!batch || batch.busy) throw Error('missing')
  const dest = batch.dir
  batch.busy = true
  let keep = false
  try {
    if (input.op === 'abortUpload') return
    if (input.op === 'uploadBatch') {
      for (const file of input.files) {
        batch.bytes += Buffer.byteLength(file.data, 'base64')
        if (++batch.count > maxFiles || batch.bytes > maxBytes) throw Error('size')
        const path = join(dest, file.path)
        await fs.mkdir(dirname(path), { recursive: true })
        await fs.writeFile(path, file.data, {
          encoding: 'base64',
          flag: 'wx',
          mode: file.executable ? 0o700 : 0o600
        })
      }
      keep = true
      return
    }
    const run = (...args: string[]) => git('git', args, { cwd: dest, timeout: 60000 })
    await run('init', `--initial-branch=${input.base?.branch ?? 'main'}`)
    // Stage the reviewed snapshot first. Never check out a remote tree over it:
    // it can contain excluded files or replace the selected local edits.
    await run('add', '--force', '--', '.')
    if (input.base) {
      await connectBase(dest, input.base)
      await run('config', '--local', 'roxy.source', JSON.stringify(input.base))
    }
    await run(
      '-c',
      'user.name=Roxy',
      '-c',
      'user.email=roxy@localhost',
      'commit',
      '--allow-empty',
      '-m',
      'Imported project snapshot'
    )
    const baseline = await run('rev-parse', 'HEAD')
    await run('config', '--local', 'roxy.importHead', baseline.stdout.trim())
    const workspacePath = join(root, batch.project)
    // Linux rename can replace an empty directory. Windows rename refuses existing targets.
    if (process.platform !== 'win32') await fs.mkdir(workspacePath, { mode: 0o700 })
    try {
      await fs.rename(dest, workspacePath)
    } catch (e) {
      if (process.platform !== 'win32') await fs.rmdir(workspacePath).catch(() => {})
      throw e
    }
    return { workspacePath }
  } finally {
    batch.busy = false
    if (keep) batch.timer.refresh()
    else {
      clearTimeout(batch.timer)
      transfers.delete(input.ticket)
      await fs.rm(dest, { recursive: true, force: true })
    }
  }
}

export async function installProject(root: string, input: z.infer<typeof upload>): Promise<string> {
  const start = await receive(root, { op: 'beginUpload', project: input.project })
  if (!start || !('ticket' in start)) throw Error('missing')
  const { ticket } = start
  await receive(root, { op: 'uploadBatch', ticket, files: input.files })
  const result = await receive(root, { op: 'finishUpload', ticket })
  if (!result || !('workspacePath' in result)) throw Error('missing')
  return result.workspacePath
}
