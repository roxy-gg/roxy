import { randomUUID } from 'node:crypto'
import { link, rename } from 'node:fs/promises'
import { join } from 'node:path'

/** Claim a free name without ever replacing a clip the user already has. */
export async function placeVideo(temp: string, directory: string, stem: string): Promise<string> {
  for (let n = 1; ; n++) {
    const path = join(directory, `${stem}${n > 1 ? `-${n}` : ''}.mp4`)
    try {
      await link(temp, path)
      return path
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      // Filesystems without hard links (exFAT, some shares) reject link() itself.
      const unique = join(directory, `${stem}-${randomUUID().slice(0, 8)}.mp4`)
      await rename(temp, unique)
      return unique
    }
  }
}
