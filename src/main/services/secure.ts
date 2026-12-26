import { safeStorage } from 'electron'
import { readFileSync } from 'node:fs'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

// Headless Linux services have no desktop keyring. systemd supplies a per-installation key.
function hostedKey(): Buffer | null {
  if (process.platform !== 'linux' || !process.argv.includes('--hosted')) return null
  if (!process.env.CREDENTIALS_DIRECTORY) throw Error('Missing service credentials')
  return readFileSync(`${process.env.CREDENTIALS_DIRECTORY}/vault`)
}

export interface SecurePayload {
  data: string
  encrypted: boolean
}

/**
 * Encrypt a secret (API key) with the OS keychain via Electron safeStorage when
 * available, falling back to base64 (obfuscation only) on platforms without it.
 */
export function encryptSecret(plain: string): SecurePayload {
  const key = hostedKey()
  if (key) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    return {
      encrypted: true,
      data: Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
    }
  }
  if (safeStorage.isEncryptionAvailable()) {
    return { data: safeStorage.encryptString(plain).toString('base64'), encrypted: true }
  }
  return { data: Buffer.from(plain, 'utf8').toString('base64'), encrypted: false }
}

export function decryptSecret(payload: SecurePayload): string {
  const buf = Buffer.from(payload.data, 'base64')
  const key = hostedKey()
  if (key) {
    const cipher = createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12))
    cipher.setAuthTag(buf.subarray(12, 28))
    return Buffer.concat([cipher.update(buf.subarray(28)), cipher.final()]).toString('utf8')
  }
  if (payload.encrypted) {
    return safeStorage.decryptString(buf)
  }
  return buf.toString('utf8')
}
