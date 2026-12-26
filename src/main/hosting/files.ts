import { promises as fs } from 'node:fs'
import { basename, join, dirname } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { projectName } from '../../shared/hosting'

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
export const upload = z.object({
  op: z.literal('upload'),
  project: projectName,
  files: z
    .array(
      z.object({
        path: z.string().refine(allowed),
        data: z
          .string()
          .max(16 * 1024 * 1024)
          .base64(),
        executable: z.boolean()
      })
    )
    .min(1)
    .max(12000)
})

export async function snapshot(root: string): Promise<z.infer<typeof upload>> {
  const project = projectName.parse(basename(root))
  const files: z.infer<typeof upload>['files'] = []
  let bytes = 0
  let selected: Set<string> | undefined
  if (await fs.lstat(join(root, '.git')).catch(() => null)) {
    const { stdout } = await git(
      'git',
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
      { cwd: root, maxBuffer: 8 * 1024 * 1024 }
    )
    selected = new Set(stdout.split('\0'))
  }
  async function walk(rel: string): Promise<void> {
    for (const entry of await fs.readdir(join(root, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${entry.name}` : entry.name
      if (!allowed(path) || entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        await walk(path)
        continue
      }
      if (!entry.isFile() || (selected && !selected.has(path))) continue
      const file = join(root, path)
      const stat = await fs.lstat(file)
      bytes += stat.size
      if (
        !stat.isFile() ||
        stat.size > 12 * 1024 * 1024 ||
        bytes > 48 * 1024 * 1024 ||
        files.length >= 12000
      )
        throw Error('Project exceeds snapshot limits')
      files.push({
        path,
        data: await fs.readFile(file, 'base64'),
        executable: !!(stat.mode & 0o111)
      })
    }
  }
  await walk('')
  return upload.parse({ op: 'upload', project, files })
}

// Publish only a complete snapshot. mkdir reserves the name without overwriting any folder.
export async function installProject(root: string, input: z.infer<typeof upload>): Promise<string> {
  const dest = join(root, input.project)
  await fs.mkdir(dest, { mode: 0o700 })
  try {
    for (const file of input.files) {
      const path = join(dest, file.path)
      await fs.mkdir(dirname(path), { recursive: true })
      await fs.writeFile(path, file.data, {
        encoding: 'base64',
        flag: 'wx',
        mode: file.executable ? 0o700 : 0o600
      })
    }
    const run = (...args: string[]) => git('git', args, { cwd: dest, timeout: 30000 })
    await run('init', '--initial-branch=main')
    await run('add', '--force', '--', '.')
    await run(
      '-c',
      'user.name=Roxy',
      '-c',
      'user.email=roxy@localhost',
      'commit',
      '-m',
      'Imported project snapshot'
    )
    return dest
  } catch (error) {
    await fs.rm(dest, { recursive: true, force: true })
    throw error
  }
}
