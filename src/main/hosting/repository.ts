import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { dialog } from 'electron'
import strings from '../../renderer/src/locales/default.json'
import { z } from 'zod'
import { currentBranch, defaultBranch, resolveCommit } from '../services/git'
import type { HostReply } from '../../shared/hosting'

const exec = promisify(execFile)
const sha = z.string().regex(/^[0-9a-f]{40}$/)
const branch = z
  .string()
  .min(1)
  .max(220)
  .regex(/^(?!-)[^\x00-\x20\x7f~^:?*\[\\]+$/)
  .refine(
    (s) =>
      !s.includes('..') &&
      !s.includes('@{') &&
      !s.endsWith('.') &&
      s !== 'HEAD' &&
      s.split('/').every((part) => !!part && !part.startsWith('.') && !part.endsWith('.lock'))
  )
// Rebuild the URL from host and slug only. Never serialize .git/config, SSH
// userinfo, URL parameters, Git helpers, headers, hooks, or local filesystem paths.
export function cleanOrigin(raw: string): string | undefined {
  const azure =
    /^https:\/\/(?:[^/@\s?#]+@)?dev\.azure\.com\/([\w-]+)\/([\w.%-]+)\/_git\/([\w.%-]+)\/?$/i.exec(
      raw
        .trim()
        .replace(
          /^(?:ssh:\/\/)?git@ssh\.dev\.azure\.com[:/]v3\/([^/]+)\/([^/]+)\//i,
          'https://dev.azure.com/$1/$2/_git/'
        )
    )
  if (azure) {
    if (azure.slice(1).some((part) => part === '.' || part === '..' || /%(?!20)/.test(part))) return
    return `https://dev.azure.com/${azure[1]}/${azure[2]}/_git/${azure[3]}`
  }
  const m =
    /^https:\/\/(?:[^/@\s?#]+@)?(github\.com|gitlab\.com|bitbucket\.org)\/([\w.-]+(?:\/[\w.-]+)+)\/?$/i.exec(
      raw
        .trim()
        .replace(/^git@([\w.-]+):/i, 'https://$1/')
        .replace(/^ssh:\/\/git@/i, 'https://')
    )
  if (!m) return
  const slug = m[2].replace(/\.git$/i, '')
  if (slug.split('/').some((part) => !part || part === '.' || part === '..')) return
  if (m[1].toLowerCase() !== 'gitlab.com' && slug.split('/').length !== 2) return
  return `https://${m[1].toLowerCase()}/${slug}.git`
}
export const gitBase = z.object({
  head: sha,
  branch,
  origin: z
    .string()
    .max(1024)
    .refine((url) => cleanOrigin(url) === url)
    .optional()
})
type Base = z.infer<typeof gitBase>
const options = { windowsHide: true, timeout: 30000, maxBuffer: 12 * 1024 * 1024 }
async function git(cwd: string, ...args: string[]): Promise<string> {
  return (
    await exec('git', args, { ...options, cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  ).stdout.trim()
}

export async function sourceBase(cwd: string): Promise<Base | undefined> {
  if (!(await fs.lstat(join(cwd, '.git')).catch(() => null))) return
  const head = await resolveCommit(cwd)
  if (!head) return
  const name = await currentBranch(cwd)
  const origin = cleanOrigin(
    await git(cwd, 'config', '--local', '--get', 'remote.origin.url').catch(() => '')
  )
  return gitBase.parse({ head, branch: name ?? `roxy/detached-${head.slice(0, 10)}`, origin })
}

// A snapshot is not necessarily a checkout of the source commit. Never invent
// ancestry. Only attach origin to a branch that has the real Git parent.
export async function connectBase(cwd: string, base: Base): Promise<boolean> {
  await git(cwd, 'check-ref-format', '--branch', base.branch)
  if (!base.origin) return false
  try {
    await git(
      cwd,
      '-c',
      'http.followRedirects=false',
      'fetch',
      '--no-tags',
      '--depth=1',
      '--no-recurse-submodules',
      base.origin,
      base.head
    )
  } catch {
    return false
  }
  if ((await resolveCommit(cwd, base.head)) !== base.head) return false
  // Upload filtering can omit tracked files. Do not create a publishable
  // parent that would turn those omissions into deletions on a server push.
  const missing = await git(
    cwd,
    'diff',
    '--cached',
    '--no-renames',
    '--diff-filter=D',
    '--name-only',
    base.head,
    '--'
  )
  if (missing) return false
  await git(cwd, 'remote', 'add', 'origin', base.origin)
  await git(cwd, 'update-ref', `refs/heads/${base.branch}`, base.head)
  return true
}

const payload = z.object({
  base: gitBase.optional(),
  patch: z
    .string()
    .max(16 * 1024 * 1024)
    .base64(),
  head: sha
})
export async function exportCommits(cwd: string) {
  const head = sha.parse(await resolveCommit(cwd))
  const baseline = await git(cwd, 'config', '--local', '--get', 'roxy.importHead').catch(() =>
    git(cwd, 'rev-list', '--max-parents=0', head)
  )
  if (!sha.safeParse(baseline).success) throw Error('history')
  await git(cwd, 'merge-base', '--is-ancestor', baseline, head).catch(() => {
    throw Error('history')
  })
  const metadata = await git(cwd, 'config', '--local', '--get', 'roxy.source').catch(() => '')
  const base = metadata ? gitBase.parse(JSON.parse(metadata)) : undefined
  const { stdout } = await exec(
    'git',
    [
      'diff',
      '--binary',
      '--full-index',
      '--no-ext-diff',
      '--no-textconv',
      '--no-renames',
      baseline,
      head,
      '--'
    ],
    { ...options, cwd, encoding: 'buffer' }
  ).catch(() => {
    throw Error('history')
  })
  if (!stdout.length) throw Error('noCommits')
  return { base, head, patch: stdout.toString('base64') }
}

// A temporary index, never a checkout: don't touch Desktop's staged files,
// run remote scripts, or treat any remote-supplied path as a local destination.
export async function preparePublication(cwd: string, input: unknown) {
  const data = payload.parse(input)
  const local = await sourceBase(cwd)
  const origin = local?.origin
  if (
    !local ||
    !origin?.startsWith('https://github.com/') ||
    (data.base?.origin && data.base.origin !== origin)
  )
    throw Error('gitMismatch')
  const pushUrl = await git(cwd, 'remote', 'get-url', '--push', '--all', 'origin')
  if (cleanOrigin(pushUrl) !== origin || pushUrl.includes('\n')) throw Error('gitMismatch')
  const target = branch.parse(await defaultBranch(cwd))
  // Never let the remote select a local commit to publish (it might be private).
  // Only use a local tracking ref for the approved destination's default branch.
  const parent = await resolveCommit(cwd, `refs/remotes/origin/${target}`)
  if (!parent) throw Error('gitBaseMissing')
  const temp = await fs.mkdtemp(join(tmpdir(), 'roxy-publish-'))
  try {
    const file = join(temp, 'changes.patch')
    await fs.writeFile(file, Buffer.from(data.patch, 'base64'), { mode: 0o600 })
    const run = (...args: string[]) =>
      exec('git', args, {
        ...options,
        cwd,
        env: { ...process.env, GIT_INDEX_FILE: join(temp, 'index'), GIT_TERMINAL_PROMPT: '0' }
      })
    await run('read-tree', parent)
    await run('apply', '--cached', '--whitespace=nowarn', '--', file).catch(() => {
      throw Error('gitConflict')
    })
    const tree = sha.parse((await run('write-tree')).stdout.trim())
    const stat = await git(
      cwd,
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--stat=120,100',
      parent,
      tree,
      '--'
    )
    if (!stat) throw Error('noCommits')
    const slug = origin.slice('https://github.com/'.length, -4)
    return { slug, target, tree, parent, stat, origin, source: data.head }
  } finally {
    await fs.rm(temp, { recursive: true, force: true })
  }
}

export async function publishFromDesktop(
  session: string,
  title: string,
  send: (value: unknown) => Promise<unknown>,
  known: string | undefined,
  remember: (dir: string, origin: string) => void
): Promise<HostReply> {
  const exported = await send({ op: 'exportCommits', session })
  const cwd =
    known ??
    (
      await dialog.showOpenDialog({
        title: strings.hosting.chooseRepo,
        properties: ['openDirectory']
      })
    ).filePaths[0]
  if (!cwd) return { canceled: true }
  try {
    const { commitExport } = z.object({ commitExport: payload }).parse(exported)
    const { slug, target, tree, parent, stat, origin, source } = await preparePublication(
      cwd,
      commitExport
    )
    const name = `roxy/hosted-${source.slice(0, 8)}-${randomUUID().slice(0, 6)}`
    const confirm = await dialog.showMessageBox({
      type: 'question',
      buttons: [strings.common.cancel, strings.hosting.pushAndCreate],
      defaultId: 0,
      cancelId: 0,
      message: `${slug}: ${name} -> ${target}`,
      detail: `${cwd}\n${parent}\n\n${title.replace(/[\x00-\x1f]/g, ' ')}\n\n${stat}`
    })
    if (confirm.response !== 1) return { canceled: true }
    const pushUrl = await git(cwd, 'remote', 'get-url', '--push', '--all', 'origin')
    if (pushUrl.includes('\n') || cleanOrigin(pushUrl) !== origin) throw Error('gitMismatch')
    if (!known) remember(cwd, origin)
    const commit = sha.parse(await git(cwd, 'commit-tree', tree, '-p', parent, '-m', title))
    await git(
      cwd,
      'push',
      '--no-follow-tags',
      '--recurse-submodules=no',
      'origin',
      `${commit}:refs/heads/${name}`
    ).catch(() => {
      throw Error('gitPush')
    })
    try {
      const { stdout } = await exec(
        'gh',
        [
          'pr',
          'create',
          '--repo',
          `github.com/${slug}`,
          '--base',
          target,
          '--head',
          name,
          '--title',
          title,
          '--body',
          strings.hosting.prBody.replace('{{commit}}', source)
        ],
        { ...options, cwd, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }
      )
      const url = stdout.trim()
      if (
        url.startsWith(`https://github.com/${slug}/pull/`) &&
        /^\d+$/.test(url.slice(`https://github.com/${slug}/pull/`.length))
      )
        return { published: url }
    } catch {
      /* The push succeeded. Never automatically replay a publish. */
    }
    return {
      pushedBranch: name,
      published: `https://github.com/${slug}/compare/${encodeURIComponent(target)}...${encodeURIComponent(name)}?expand=1`
    }
  } catch (e) {
    if (
      e instanceof Error &&
      ['gitMismatch', 'gitBaseMissing', 'gitConflict', 'gitPush', 'noCommits'].includes(e.message)
    )
      throw e
    throw Error('gitPublish')
  }
}
