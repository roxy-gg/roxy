/**
 * CLIProxyAPI sidecar — lets a user spend their own AI subscriptions (ChatGPT /
 * Codex, and Google's Gemini plan) inside Roxy.
 *
 * The shape of the thing: release builds embed a checksum-verified CLIProxyAPI
 * executable before Roxy is signed. Roxy writes a config that binds it to
 * 127.0.0.1 on a free port, spawns it, and drives its Management API to run an
 * OAuth login. From then on the
 * sidecar is just an OpenAI-compatible endpoint at http://127.0.0.1:<port>/v1 —
 * a wire Roxy already speaks — and the provider row for it looks like any other
 * `openai-chat` provider.
 *
 * ONE process backs EVERY subscription. Running a second copy to serve a second
 * login would double the download, the memory, and the number of things that can
 * crash, for no gain: the sidecar is explicitly multi-account and multi-upstream.
 * What that buys in simplicity it charges in care — the install, the port, and
 * the health check are GLOBAL, while accounts, logins, and model lists are
 * strictly PER-UPSTREAM. Every exported function below is on one side of that
 * line, and conflating them is how one provider ends up claiming the other's
 * accounts or serving models it cannot reach.
 *
 * Three invariants shape everything below.
 *
 * 1. The user's OAuth tokens live in the sidecar's `auth-dir`, never in Roxy's
 *    `credentials` table. Roxy holds only the *local* API key it generated to
 *    talk to its own sidecar. If Roxy is uninstalled the tokens go with the
 *    auth-dir; nothing to leak from the database.
 *
 * 2. Nothing binds to a non-loopback address, and both the proxy port and the
 *    management key are generated per install. A CLIProxyAPI on 0.0.0.0 with a
 *    known key is an open relay to the user's paid subscription.
 *
 * 3. Packaged builds execute only the sidecar embedded before app signing, and
 *    verify its binary hash again before launch. Development keeps the pinned,
 *    checksum-verified download path as a fallback for the live smoke test.
 *
 * Lifecycle is lazily driven: nothing is spawned until someone actually clicks
 * Sign in, and `ensureRunning` is idempotent so every later
 * caller (a turn, a model list) just gets the already-running instance.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream, createWriteStream, readFileSync } from 'node:fs'
import { promises as fsp } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Readable, Transform } from 'node:stream'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { app, BrowserWindow, net as electronNet } from 'electron'
import { setTimeout as delay } from 'node:timers/promises'
import { once } from 'node:events'
import { proxyGrant, type ProxyGrant } from '../hosting/grants'
import { openApproval } from '../hosting/signin'
import * as repo from '../db/repo'
import type { ConnectedProvider } from '../../shared/types'
import {
  parseQuota,
  quotaErrorMessage,
  quotaRequests,
  type ConnectionQuota
} from '../../shared/quota'
import { CHANNELS } from '../../shared/ipc'
import {
  CLIPROXY_VERSION,
  CODEX_PROVIDER_ID,
  IDLE_CLIPROXY_STATE,
  accountsFor,
  checksumsUrl,
  providerIdForUpstream,
  releaseAsset,
  releaseAssetUrl,
  sha256For,
  upstreamFor,
  type CliProxyAccount,
  type CliProxyLoginResult,
  type CliProxyLoginStart,
  type CliProxyState,
  type CliProxyStatus,
  type CliProxyUpstreamSpec
} from '../../shared/cliproxy'

const execFileAsync = promisify(execFile)

/** Loopback-only. Never 0.0.0.0 — see invariant 2 in the module docblock. */
const HOST = '127.0.0.1'

/** Port window for the sidecar, above Roxy's per-session dev-server range (3100-3999). */
const PORT_RANGE_START = 8317
const PORT_RANGE_END = 8399

/**
 * sha256 of each pinned release asset, recorded when CLIPROXY_VERSION was set.
 *
 * Normally the digest comes from the release's checksums.txt. These exist for
 * the offline case: when github.com is unreachable, a manual install still has
 * something to verify against instead of being waved through.
 */
// Exported so the integration test can assert it against upstream. Now that we
// trust this over the network, a wrong entry breaks every install - it has to be
// checkable.
export const PINNED_SHA256: Record<string, string> = {
  'CLIProxyAPI_8.0.32_windows_amd64.zip':
    'df364b1f2dc9fe357f6a481bfb8a4066c3e5f5ef4ad7abfe45e59b4cec547c18',
  'CLIProxyAPI_8.0.32_windows_aarch64.zip':
    '9e83b3f19f3359b52a1fe7acc763ed9285698a46d49caec650943d5b67e82010',
  'CLIProxyAPI_8.0.32_darwin_aarch64.tar.gz':
    '48fe6a391a01e730ee6ebe3f1609ff92578a97a7a9a44579013ca8f3a6d58d51',
  'CLIProxyAPI_8.0.32_darwin_amd64.tar.gz':
    'c327f421d995692f6590a752abd449db5e71df61803b7041e4d3bd59cd1e1bd8',
  'CLIProxyAPI_8.0.32_linux_amd64.tar.gz':
    '082a4a38d9470c070ac85ab2d9c4a2aa51f9a7ee19831c3b811e26fe5b7480a7',
  'CLIProxyAPI_8.0.32_linux_aarch64.tar.gz':
    '76aac452dd224490ea5ea1ea0224199d7a410f14ef39a087b81893d15c62f363'
}

/**
 * Download attempts before giving up. A corrupt archive is usually transient
 * (network blip, antivirus), so one failure should not end the feature.
 */
const DOWNLOAD_ATTEMPTS = 3
const RETRY_BACKOFF_MS = 750

/** How long to wait for the process to answer a health check before giving up. */
const HEALTH_TIMEOUT_MS = 30_000
const HEALTH_INTERVAL_MS = 250

/** OAuth polling: the user has to sign in with a browser, so this is generous. */
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000
const LOGIN_POLL_MS = 1_000

/**
 * How long to wait for the sidecar to bind a provider's OAuth callback port
 * before calling it a failure. The port itself is per-upstream (each redirect
 * URI is registered with its own provider), so it lives in the upstream spec.
 */
const CALLBACK_BIND_TIMEOUT_MS = 5_000

interface BundledCliProxyManifest {
  version: string
  platform: NodeJS.Platform
  arch: string
  binary: string
  binarySha256: string
  asset: string
  archiveSha256: string
  source: string
}

/** Metadata written by the electron-builder hook before app signing. */
function loadBundledManifest(): BundledCliProxyManifest | null {
  try {
    const parsed = JSON.parse(
      readFileSync(join(process.resourcesPath, 'cliproxy', 'manifest.json'), 'utf8')
    ) as BundledCliProxyManifest
    if (
      !/^\d+\.\d+\.\d+$/.test(parsed.version) ||
      !/^[a-f0-9]{64}$/.test(parsed.binarySha256) ||
      basename(parsed.binary) !== parsed.binary
    ) {
      return null
    }
    return parsed
  } catch {
    return null
  }
}

const bundledManifest = loadBundledManifest()
let bundledVerification: Promise<void> | null = null

function sidecarVersion(): string {
  return bundledManifest?.version ?? CLIPROXY_VERSION
}

function bundledBinPath(): string | null {
  return bundledManifest ? join(process.resourcesPath, 'cliproxy', bundledManifest.binary) : null
}

// ---- Paths -------------------------------------------------------------------

/** Root for everything this service owns, under Electron's userData. */
function root(): string {
  return join(app.getPath('userData'), 'cliproxy')
}

/** Where the extracted release for the pinned version lives. */
function installDir(): string {
  return join(root(), `v${CLIPROXY_VERSION}`)
}

/** The signed bundled executable, or the development install fallback. */
function binPath(): string {
  const bundled = bundledBinPath()
  if (bundled) return bundled
  if (app.isPackaged) {
    throw new Error('This Roxy build is missing its bundled CLIProxyAPI executable.')
  }
  return join(installDir(), process.platform === 'win32' ? 'cli-proxy-api.exe' : 'cli-proxy-api')
}

function binDir(): string {
  return dirname(binPath())
}

/** Generated config. Rewritten on every start (the port can move). */
function configPath(): string {
  return join(root(), 'config.yaml')
}

/**
 * OAuth token files. Deliberately OUTSIDE the versioned install dir so that
 * upgrading the pinned version doesn't sign the user out.
 */
function authDir(): string {
  return join(root(), 'auths')
}

/** Local secrets (proxy api-key + management key), generated once per install. */
function secretsPath(): string {
  return join(root(), 'secrets.json')
}

// ---- State -------------------------------------------------------------------

interface Secrets {
  /** Bearer key Roxy sends to its own sidecar on /v1 requests. */
  apiKey: string
  /** Key for the sidecar's Management API (login flows, auth file listing). */
  managementKey: string
}

let state: CliProxyState = { ...IDLE_CLIPROXY_STATE, version: sidecarVersion() }
let child: ChildProcess | null = null
let secrets: Secrets | null = null
/** Serializes start/stop/install so a double-click can't spawn two processes. */
let lifecycle: Promise<unknown> = Promise.resolve()
/** Set during an intentional stop so the `exit` handler doesn't report a crash. */
let stopping = false

/**
 * The upstream spec for a provider id, or a thrown error naming the id.
 *
 * Every per-subscription entry point goes through this. A wrong or missing id
 * here would otherwise surface much later as an empty account list or a login
 * that silently targets the wrong provider.
 */
function specFor(providerId: string): CliProxyUpstreamSpec {
  const spec = upstreamFor(providerId)
  if (!spec) throw new Error(`"${providerId}" is not a subscription provider.`)
  return spec
}

/** Push the current state to every open window. */
function broadcast(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(CHANNELS.cliproxyState, state)
  }
}

/** Patch + bump the revision + push. Every state change goes through here. */
function update(patch: Partial<Omit<CliProxyState, 'rev'>>): void {
  state = { ...state, ...patch, rev: state.rev + 1 }
  broadcast()
}

/** Move to a status, clearing any stale error unless one is supplied. */
function setStatus(status: CliProxyStatus, error?: string): void {
  update({ status, error })
}

/** Run lifecycle ops one at a time (see `lifecycle`). */
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = lifecycle.then(fn, fn)
  lifecycle = run.then(
    () => undefined,
    () => undefined
  )
  return run
}

// ---- Install -----------------------------------------------------------------

/** Verify the exact embedded executable that will be spawned. */
async function verifyBundledBinary(): Promise<void> {
  if (bundledVerification) return bundledVerification
  bundledVerification = (async () => {
    if (!bundledManifest) {
      throw new Error('This Roxy build is missing a valid CLIProxyAPI manifest.')
    }
    if (bundledManifest.platform !== process.platform || bundledManifest.arch !== process.arch) {
      throw new Error(
        `This Roxy build contains CLIProxyAPI for ${bundledManifest.platform}/${bundledManifest.arch}, ` +
          `not ${process.platform}/${process.arch}.`
      )
    }
    const binary = bundledBinPath()
    if (!binary) throw new Error('This Roxy build is missing its bundled CLIProxyAPI executable.')

    if (process.platform === 'darwin') {
      const bundle = dirname(dirname(dirname(process.execPath)))
      let signed = false
      try {
        await execFileAsync('/usr/bin/codesign', ['-dv', bundle])
        signed = true
      } catch {
        // Unsigned local packages keep the pristine upstream binary, so the
        // portable hash check below remains useful for development builds.
      }
      if (signed) {
        try {
          await execFileAsync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle])
          return
        } catch {
          throw new Error('Roxy or its bundled CLIProxyAPI failed macOS code-signature validation.')
        }
      }
    }

    const actual = await sha256OfFile(binary)
    if (actual !== bundledManifest.binarySha256) {
      throw new Error('The CLIProxyAPI bundled with Roxy failed its integrity check.')
    }
  })()
  return bundledVerification
}

/** Whether the release is available without a runtime download. */
async function isInstalled(): Promise<boolean> {
  if (app.isPackaged) {
    try {
      await verifyBundledBinary()
      return true
    } catch {
      return false
    }
  }
  try {
    await fsp.access(binPath())
    return true
  } catch {
    return false
  }
}

/**
 * Fetch through Chromium's network stack instead of Node's.
 *
 * Node's global `fetch` knows nothing about the machine's proxy configuration or
 * the enterprise root certificates in the OS trust store. On a corporate network,
 * a VPN, or behind TLS inspection, that is the difference between a working
 * download and a mangled one — which is precisely the failure this whole code
 * path keeps tripping over.
 *
 * Electron's `net` module uses Chromium, so it picks up system proxy settings
 * (including PAC scripts) and the OS certificate store for free.
 */
async function netFetch(url: string): Promise<Response> {
  // net.fetch is only usable once the app is ready; every caller here is well
  // past that, but guard rather than throw a confusing internal error.
  if (!app.isReady()) return fetch(url)
  return electronNet.fetch(url)
}

/**
 * Fetch a URL, falling back to the other network stack when the first fails.
 *
 * Neither stack is strictly better. Chromium handles proxies and enterprise
 * roots; Node's is unaffected by Chromium's own policy quirks. Trying both turns
 * "this environment is unsupported" into "one of them worked", which for a
 * download that is otherwise a dead end is worth the extra round trip.
 */
async function fetchWithFallback(url: string): Promise<Response> {
  try {
    const res = await netFetch(url)
    if (res.ok) return res
    // A non-2xx from Chromium may be an intercepting proxy; Node might see past
    // it. Fall through rather than accept the failure.
    const viaNode = await fetch(url)
    return viaNode.ok ? viaNode : res
  } catch {
    return fetch(url)
  }
}

/**
 * Download + verify + extract the pinned release, retrying a bad download.
 *
 * Retrying matters more than it looks. What this guards against is a corrupt
 * archive, and a corrupt archive is exactly what a flaky network, a proxy that
 * closes early, or an antivirus scanner touching the temp file produces. Those
 * are transient by nature, so dead-ending on the first one — with a raw
 * `ZIP decompression failed (-5)` from tar, no less — turns a retryable blip
 * into "this feature is broken".
 */
async function install(): Promise<void> {
  if (app.isPackaged) {
    await verifyBundledBinary()
    update({ progress: 100 })
    return
  }

  const asset = releaseAsset(process.platform, process.arch)
  if (!asset) {
    throw new Error(
      `CLIProxyAPI publishes no build for ${process.platform}/${process.arch}. ` +
        'Codex sign-in is unavailable on this platform.'
    )
  }

  update({ status: 'downloading', progress: 0, error: undefined })

  // Prefer the digest compiled into this build over anything fetched.
  //
  // checksums.txt is ~1KB of plain text on the same host as the archive, so any
  // proxy able to corrupt the download can trivially rewrite it too - and then
  // we would verify a perfectly good archive against a bad expectation and tell
  // the user their download was "modified in transit". Blaming the 20MB file for
  // the corruption of the 1KB one.
  //
  // PINNED_SHA256 was recorded when CLIPROXY_VERSION was set and ships inside the
  // application. It cannot be altered in flight, which makes it strictly more
  // trustworthy than the network. Fetch only when we have no pin for this asset.
  let expected: string | null = PINNED_SHA256[asset] ?? null
  if (!expected) {
    const sumsRes = await fetchWithFallback(checksumsUrl())
    if (!sumsRes.ok) throw new Error(`Couldn't fetch checksums (${sumsRes.status}).`)
    expected = sha256For(await sumsRes.text(), asset)
  }
  if (!expected) throw new Error(`Couldn't determine the expected checksum for ${asset}.`)

  let lastError: Error | null = null
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
    try {
      await downloadAndExtract(asset, expected)
      return
    } catch (e) {
      lastError = e instanceof Error ? e : new Error(String(e))
      // A platform or permission problem repeats identically; only integrity
      // and transport failures are worth another round trip.
      if (!isRetryable(lastError) || attempt === DOWNLOAD_ATTEMPTS) throw lastError
      update({ progress: 0 })
      await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS * attempt))
    }
  }
  throw lastError ?? new Error('Download failed.')
}

/** Whether another attempt could plausibly succeed. */
function isRetryable(error: Error): boolean {
  return /corrupt|truncat|checksum|stopped early|download failed|decompress|network|fetch|socket|ECONN|ETIMEDOUT/i.test(
    error.message
  )
}

/** One download + verify + extract attempt. */
async function downloadAndExtract(asset: string, expected: string): Promise<void> {
  const staging = await fsp.mkdtemp(join(tmpdir(), 'roxy-cliproxy-'))
  const archive = join(staging, asset)
  try {
    const res = await fetchWithFallback(releaseAssetUrl(asset))
    if (!res.ok || !res.body) throw new Error(`Download failed (${res.status}).`)
    const total = Number(res.headers.get('content-length') || 0)
    let received = 0
    const out = createWriteStream(archive)
    // Hash the stream as well as the file. Verification uses the DISK hash (the
    // bytes that get executed), but knowing whether the two agree is what
    // separates "the network sent us something else" from "something changed the
    // file after we wrote it" - and we were guessing between those.
    const streamHash = createHash('sha256')
    const source = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0])
    const progress = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        // Chromium-owned response buffers can change during synchronous progress
        // IPC. Own the bytes before broadcasting or queuing an async disk write.
        const bytes = Buffer.from(chunk)
        streamHash.update(bytes)
        received += bytes.length
        if (total > 0) {
          // Reserve the last percent for verification and extraction.
          const pct = Math.min(99, Math.floor((received / total) * 100))
          if (pct !== state.progress) update({ progress: pct })
        }
        callback(null, bytes)
      }
    })
    await pipeline(source, progress, out)

    // Verify the FILE ON DISK, not the bytes that streamed past on the way in.
    //
    // Hashing the stream was a real bug: it attests to what was RECEIVED, while
    // tar extracts what was WRITTEN. Anything that corrupts the file after the
    // socket — a short write, a full disk, a scanner rewriting the temp file —
    // sails straight through a stream hash and then explodes inside tar as
    // "ZIP decompression failed (-5)", which reads like a broken release rather
    // than a broken download. Hash what we are about to execute.
    const written = (await fsp.stat(archive)).size
    const actual = await sha256OfFile(archive)
    if (actual !== expected) {
      throw new Error(
        await describeBadDownload(archive, written, total, received, {
          expected,
          actual,
          stream: streamHash.digest('hex'),
          asset
        })
      )
    }

    // Extract into a temp dir, then swap it into place, so an interrupted
    // extraction can never leave a half-populated install that looks valid.
    const extracted = join(staging, 'x')
    await fsp.mkdir(extracted, { recursive: true })
    await extract(archive, extracted)

    // The archive verified, so a missing binary here means the release layout
    // changed — worth saying plainly instead of failing later at spawn time.
    const staged = join(
      extracted,
      process.platform === 'win32' ? 'cli-proxy-api.exe' : 'cli-proxy-api'
    )
    try {
      await fsp.access(staged)
    } catch {
      throw new Error("The release didn't contain the expected cli-proxy-api binary.")
    }

    const dest = installDir()
    await fsp.rm(dest, { recursive: true, force: true })
    await fsp.mkdir(join(dest, '..'), { recursive: true })
    await fsp.rename(extracted, dest)

    // The tar/zip executable bit is not preserved everywhere; set it.
    if (process.platform !== 'win32') {
      await fsp.chmod(binPath(), 0o755).catch(() => undefined)
    }
    update({ progress: 100 })
  } finally {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined)
  }
}

/** First bytes as hex, for identifying what a rewritten file actually is. */
function head4(buf: Buffer): string {
  return Array.from(buf.subarray(0, 4))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ')
}

/**
 * Explain a failed integrity check by INSPECTING the file, rather than asserting
 * a cause we never checked.
 *
 * The first version of this message blamed "network or antivirus" unconditionally.
 * That was a guess dressed as a diagnosis: it sent people to disable their AV for
 * what is usually a captive portal or a TLS-inspecting proxy handing back an HTML
 * error page. The bytes on disk already say which it was, so read them.
 */
// Exported for the integration test: the whole point of this function is the
// message it produces, so that message needs to be assertable.
export async function describeBadDownload(
  archive: string,
  written: number,
  total: number,
  received: number,
  digests?: { expected: string; actual: string; stream: string; asset: string }
): Promise<string> {
  const head = Buffer.alloc(512)
  let sniffed = 0
  try {
    const fh = await fsp.open(archive, 'r')
    try {
      sniffed = (await fh.read(head, 0, head.length, 0)).bytesRead
    } finally {
      await fh.close()
    }
  } catch {
    // Unreadable is itself informative, but not worth failing over here.
  }
  const text = head.subarray(0, sniffed).toString('utf8')

  // An intercepting proxy or captive portal returns a page, not an archive.
  if (/^\s*(<!doctype|<html|\{|<\?xml)/i.test(text)) {
    return (
      'The download returned a web page instead of the release file. A proxy, VPN, or ' +
      'network sign-in page is intercepting the request to github.com.'
    )
  }

  // Archives have stable magic bytes; a wrong one means substituted content.
  const isZip = head[0] === 0x50 && head[1] === 0x4b
  const isGzip = head[0] === 0x1f && head[1] === 0x8b
  const wantsZip = archive.endsWith('.zip')
  if (sniffed > 0 && ((wantsZip && !isZip) || (!wantsZip && !isGzip))) {
    return (
      'The downloaded file is not a valid archive — something replaced its contents ' +
      'in transit (usually a proxy or content filter).'
    )
  }

  // Order matters here: these overlap, and the most specific cause has to be
  // tested first or it can never be reported.
  //
  // A short write (we received N bytes but only M reached the file) is the one
  // case that genuinely implicates local software - antivirus holding the handle,
  // or a full disk. Check it before the length comparison, which would otherwise
  // absorb it and blame the network.
  if (written !== received) {
    return (
      `The file was damaged while being written (${received} bytes downloaded, ${written} on disk). ` +
      'Antivirus software or a full disk is the usual cause.'
    )
  }

  // The transfer itself ended early.
  if (total > 0 && written !== total) {
    return `The download stopped early (${written} of ${total} bytes). This is usually a network drop.`
  }

  // No content-length to compare against - typically a proxy that re-chunked the
  // response. Say exactly that rather than asserting a cause we cannot see.
  if (total === 0) {
    return (
      `The download is incomplete or damaged (${written} bytes received, and the server ` +
      'sent no length to check against). This usually means a proxy altered the response.'
    )
  }

  // Full length, correct shape, wrong hash.
  //
  // The previous version of this branch announced "something on the network is
  // rewriting the file". On a real report that turned out to be false: the bytes
  // were the correct published asset. Blaming the network was a third guess in a
  // row, so this now reports what it can actually prove.
  if (digests) {
    // The archive matches a DIFFERENT platform's release. That is an asset
    // selection bug on our side, not a network problem, and it is worth naming
    // precisely because the file is otherwise perfectly valid.
    const matched = Object.entries(PINNED_SHA256).find(([, d]) => d === digests.actual)
    if (matched) {
      return (
        `Downloaded ${matched[0]} but verified it against ${digests.asset}. ` +
        'This is a bug in Roxy - the wrong build was selected for this machine.'
      )
    }

    // The bytes we received and the bytes on disk disagree: something altered
    // the file locally, after the transfer.
    if (digests.stream !== digests.actual) {
      return (
        'The download was altered after it arrived (the bytes received and the bytes ' +
        'written to disk differ). Antivirus or endpoint-security software is the usual ' +
        'cause on this machine.'
      )
    }

    // Received and written agree, and match no other known release: what the
    // server sent genuinely is not the published file.
    return (
      `The downloaded file does not match the published ${digests.asset} ` +
      `(${written} bytes, starts ${head4(head)}, sha256 ${digests.actual.slice(0, 12)}…, ` +
      `expected ${digests.expected.slice(0, 12)}…). "Install from a file" below bypasses ` +
      'the download entirely.'
    )
  }

  return `The downloaded file failed its integrity check (${written} bytes, starts ${head4(head)}).`
}

/** sha256 of a file's actual contents on disk. */
async function sha256OfFile(file: string): Promise<string> {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

/**
 * Unpack a release archive. `tar` handles both .tar.gz and .zip and ships with
 * every platform we target (Windows has had bsdtar in System32 since 1803), so
 * this needs no archive dependency in the bundle.
 *
 * Failures are rewritten before they escape. The checksum has already passed by
 * the time we get here, so a tar error means either the archive was damaged
 * between verify and read, or this machine's tar is unusable — and the user
 * should be told that, not shown a raw
 * `ZIP decompression failed (-5): Unknown error` dump with a temp path in it.
 */
// Exported so the integration test can assert the message a corrupt archive
// produces; not part of the service's public surface.
export async function extract(archive: string, dest: string): Promise<void> {
  const tar =
    process.platform === 'win32'
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe')
      : 'tar'
  try {
    await execFileAsync(tar, ['-xf', archive, '-C', dest])
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e)
    if (/ENOENT/i.test(detail)) {
      throw new Error(
        `Couldn't run ${tar}, which is needed to unpack the download. ` +
          'On Windows it ships with the OS (build 17063 and later).'
      )
    }
    // Deliberately worded as "corrupt": that is what a post-checksum tar
    // failure means, and it tells install() this is worth retrying.
    throw new Error('The downloaded archive is corrupt and could not be unpacked.')
  }
}

// ---- Config ------------------------------------------------------------------

/** Load (or generate once) the local api key + management key. */
async function loadSecrets(): Promise<Secrets> {
  if (secrets) return secrets
  try {
    const parsed = JSON.parse(await fsp.readFile(secretsPath(), 'utf8')) as Partial<Secrets>
    if (parsed.apiKey && parsed.managementKey) {
      secrets = { apiKey: parsed.apiKey, managementKey: parsed.managementKey }
      return secrets
    }
  } catch {
    // Missing or corrupt — fall through and mint a fresh pair.
  }
  secrets = {
    apiKey: `roxy-${randomBytes(24).toString('hex')}`,
    managementKey: `roxy-mgmt-${randomBytes(24).toString('hex')}`
  }
  await fsp.mkdir(root(), { recursive: true })
  await fsp.writeFile(secretsPath(), JSON.stringify(secrets), { mode: 0o600 })
  return secrets
}

/** Quote a scalar for the YAML we generate (paths on Windows contain backslashes). */
function yamlString(value: string): string {
  return JSON.stringify(value)
}

/**
 * Write the config the sidecar runs with. Regenerated on every start because the
 * port is chosen fresh each time.
 *
 * Note the deliberate omissions: no remote management, no control panel, no
 * usage telemetry, no plugins. This instance exists to serve one desktop app on
 * loopback, so every feature that opens a second door stays shut.
 */
async function writeConfig(port: number, keys: Secrets, folder = root()): Promise<void> {
  const { apiKey, managementKey } = keys
  // The sidecar bcrypt-hashes a plaintext management key in place on startup, so
  // this file is rewritten with a hash after first run — expected, not a problem.
  const yaml = [
    '# Generated by Roxy. Edits are overwritten on every start.',
    `host: ${yamlString(HOST)}`,
    `port: ${port}`,
    `auth-dir: ${yamlString(join(folder, 'auths'))}`,
    'api-keys:',
    `  - ${yamlString(apiKey)}`,
    'remote-management:',
    '  allow-remote: false',
    `  secret-key: ${yamlString(managementKey)}`,
    '  disable-control-panel: true',
    '  disable-auto-update-panel: true',
    'debug: false',
    'logging-to-file: false',
    'usage-statistics-enabled: false',
    'plugins:',
    '  enabled: false',
    ''
  ].join('\n')
  await fsp.mkdir(join(folder, 'auths'), { recursive: true, mode: 0o700 })
  await fsp.writeFile(join(folder, 'config.yaml'), yaml, { mode: 0o600 })
}

// ---- Ports -------------------------------------------------------------------

/** Whether a TCP port is free right now, tested by actually binding it. */
function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(false))
    server.once('listening', () => server.close(() => resolve(true)))
    server.listen({ port, host: HOST, exclusive: true })
  })
}

/** First free port in the sidecar's range. */
async function pickPort(): Promise<number> {
  for (let port = PORT_RANGE_START; port <= PORT_RANGE_END; port++) {
    if (await isPortFree(port)) return port
  }
  throw new Error('No free port available for the Codex proxy.')
}

// ---- HTTP helpers ------------------------------------------------------------

/** Base URL of the running sidecar's OpenAI-compatible API. */
export function baseUrl(): string | null {
  return state.port ? `http://${HOST}:${state.port}/v1` : null
}

/** The local bearer key Roxy uses against its own sidecar. */
export async function localApiKey(): Promise<string> {
  return (await loadSecrets()).apiKey
}

/** Call the Management API. Throws with the server's message on a non-2xx. */
async function management<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!state.port) throw new Error('The Codex proxy is not running.')
  const { managementKey } = await loadSecrets()
  const res = await fetch(`http://${HOST}:${state.port}/v0/management${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${managementKey}`,
      'Content-Type': 'application/json',
      ...(init.headers ?? {})
    }
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Management request failed (${res.status}). ${body.slice(0, 200)}`)
  }
  return (await res.json()) as T
}

/** Poll `/v1/models` until the process answers, or time out. */
async function waitForHealth(port: number): Promise<void> {
  const { apiKey } = await loadSecrets()
  const deadline = Date.now() + HEALTH_TIMEOUT_MS
  let lastError = 'no response'
  while (Date.now() < deadline) {
    // A dead child means the port will never answer — fail now with its reason
    // rather than burning the full timeout.
    if (!child || child.exitCode !== null) {
      throw new Error(`The Codex proxy exited during startup. ${lastError}`)
    }
    try {
      const res = await fetch(`http://${HOST}:${port}/v1/models`, {
        headers: { Authorization: `Bearer ${apiKey}` }
      })
      if (res.ok) return
      lastError = `HTTP ${res.status}`
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e)
    }
    await new Promise((r) => setTimeout(r, HEALTH_INTERVAL_MS))
  }
  throw new Error(`The Codex proxy didn't become ready in time (${lastError}).`)
}

// ---- Accounts ----------------------------------------------------------------

interface AuthFileEntry {
  name?: string
  /** Present when the runtime auth manager answers. */
  provider?: string
  /** Present in the auth-dir-scan fallback. */
  type?: string
  email?: string
  /** The runtime manager also reports health; a disabled credential can't serve. */
  disabled?: boolean
  unavailable?: boolean
  status?: string
  updated_at?: string
  runtime_only?: boolean
  /** Runtime handle `api-call` needs; the filename is not accepted there. */
  auth_index?: string | number
}

/**
 * Signed-in accounts, read from the sidecar's auth-file listing.
 *
 * The response shape depends on whether the runtime auth manager is up: it
 * reports `provider` plus health flags, while the auth-dir-scan fallback reports
 * only `type`. Both are accepted rather than assuming one, because the fallback
 * is what answers when the manager is still coming up.
 *
 * Best-effort: a failure means "we can't tell", which must not knock a working
 * proxy into an error state - so the previous list is kept.
 */
async function readAccounts(strict = false): Promise<CliProxyAccount[]> {
  try {
    const body = await management<{ files?: (AuthFileEntry | string)[] }>('/auth-files')
    return (body.files ?? []).flatMap((f): CliProxyAccount[] => {
      if (typeof f === 'string') return safeAuthFile(f) ? [{ file: f, type: f.split('-')[0] }] : []
      if (!f.name || !safeAuthFile(f.name) || f.runtime_only) return []
      return [
        {
          file: f.name,
          type: f.provider ?? f.type ?? f.name.split('-')[0],
          ...(f.email ? { email: f.email } : {}),
          disabled: f.disabled,
          unavailable: f.unavailable,
          status: f.status,
          updatedAt: f.updated_at
        }
      ]
    })
  } catch (error) {
    if (strict) throw error
    return state.accounts
  }
}

/** Reject traversal on every platform, including Windows separators on macOS. */
function safeAuthFile(file: string): boolean {
  return (
    !!file &&
    !/[\\/\0]/.test(file) &&
    !file.startsWith('.') &&
    file.endsWith('.json') &&
    basename(file) === file
  )
}

/** Never surface JSON parser excerpts: malformed auth files still hold secrets. */
async function readAuthMetadata(file: string): Promise<Record<string, unknown>> {
  if (!safeAuthFile(file)) throw new Error('Invalid subscription auth filename.')
  try {
    const value: unknown = JSON.parse(await fsp.readFile(join(authDir(), file), 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value as Record<string, unknown>
  } catch {
    throw new Error('Subscription credential could not be read. Reconnect this account.')
  }
}

/** File identity, not email or provider, is the isolation boundary. */
export function prefixForAuthFile(file: string): string {
  if (!safeAuthFile(file)) throw new Error('Invalid subscription auth filename.')
  return `roxy-${createHash('sha256').update(file).digest('hex')}`
}

/** Re-read the account list and publish it. */
async function refreshAccounts(): Promise<CliProxyAccount[]> {
  const accounts = await readAccounts()
  update({ accounts })
  return accounts
}

// ---- Connection-scoped routing -----------------------------------------------

let connectionOperations: Promise<unknown> = Promise.resolve()
function withConnections<T>(run: () => Promise<T>): Promise<T> {
  const result = connectionOperations.then(run, run)
  connectionOperations = result.catch(() => undefined)
  return result
}

function connectionFor(id: string): ConnectedProvider {
  const row = repo.listConnectedProviders().find((p) => p.id === id)
  if (!row || !upstreamFor(row.seedId)) throw new Error('Subscription connection not found.')
  return row
}

async function setAccountPrefix(file: string): Promise<string> {
  const prefix = prefixForAuthFile(file)
  const stat = await fsp.lstat(join(authDir(), file)).catch(() => null)
  if (!stat?.isFile() || stat.isSymbolicLink())
    throw new Error('Subscription credential is missing. Reconnect this account.')
  await management('/auth-files/fields', {
    method: 'PATCH',
    body: JSON.stringify({ name: file, prefix })
  })
  // The management response alone is not enough: routing must survive restart.
  const stored = await readAuthMetadata(file)
  if (stored.prefix !== prefix) throw new Error('Could not persist subscription account isolation.')
  return prefix
}

async function reconcileConnectionsUnlocked(): Promise<ConnectedProvider[]> {
  const url = await ensureRunning()
  const key = await localApiKey()
  const accounts = await readAccounts(true)
  update({ accounts })
  const result: ConnectedProvider[] = []
  // Stable ordering makes migration of an old provider-id row deterministic.
  for (const account of [...accounts].sort((a, b) => a.file.localeCompare(b.file))) {
    const seedId = providerIdForUpstream(account.type)
    if (!seedId) continue
    const rows = repo.listConnectedProviders()
    const bound = rows.find((p) => p.proxyAuthFile === account.file)
    if (bound && bound.seedId !== seedId)
      throw new Error('Subscription credential changed upstream.')
    const legacy = rows.find((p) => p.id === seedId && !p.proxyAuthFile)
    const prefix = await setAccountPrefix(account.file)
    result.push(
      repo.storeCliProxyProvider(seedId, url, key, {
        connectionId: bound?.id ?? legacy?.id,
        proxyAuthFile: account.file,
        proxyPrefix: prefix,
        identity: account.email
      })
    )
  }
  return result
}

/** Import every auth file once, preserving a migrated legacy connection id. */
export function reconcileConnections(): Promise<ConnectedProvider[]> {
  return withConnections(reconcileConnectionsUnlocked)
}

/** A hosted approval must not import unrelated accounts from the sidecar. */
export function bindHostedAccount(
  seedId: string,
  approved: CliProxyAccount
): Promise<ConnectedProvider> {
  return withConnections(async () => {
    const url = await ensureRunning()
    const account = (await readAccounts(true)).find(
      (a) =>
        a.file === approved.file &&
        a.type === specFor(seedId).upstream &&
        a.email === approved.email
    )
    if (!account || account.disabled) throw Error('provider')
    const prefix = await setAccountPrefix(account.file)
    return repo.storeCliProxyProvider(seedId, url, await localApiKey(), {
      file: account.file,
      email: account.email,
      prefix
    })
  })
}

/** Never fall back from a missing/unhealthy binding to another account. */
export function prepareConnection(connectionId: string): Promise<ConnectedProvider> {
  return withConnections(async () => {
    let row = connectionFor(connectionId)
    if (!row.enabled) throw new Error('This subscription connection is disabled.')
    await ensureRunning()
    if (!row.proxyAuthFile) {
      await reconcileConnectionsUnlocked()
      row = connectionFor(connectionId)
    }
    if (!row.proxyAuthFile)
      throw new Error('Subscription account is not bound. Reconnect this account.')
    const account = (await readAccounts(true)).find((a) => a.file === row.proxyAuthFile)
    if (!account || account.type !== specFor(row.seedId).upstream) {
      throw new Error('Subscription credential is missing. Reconnect this account.')
    }
    if (
      account.disabled ||
      account.unavailable ||
      account.status === 'error' ||
      account.status === 'disabled'
    ) {
      throw new Error('This subscription account is unavailable. Reconnect it or try again later.')
    }
    const prefix = await setAccountPrefix(account.file)
    return repo.storeCliProxyProvider(row.seedId, baseUrl()!, await localApiKey(), {
      connectionId: row.id,
      proxyAuthFile: account.file,
      proxyPrefix: prefix,
      identity: account.email
    })
  })
}

/** Caller must prepare first; a model cannot escape the chosen file's prefix. */
export function routeModel(connectionId: string, model: string): string {
  const row = connectionFor(connectionId)
  if (!row.proxyAuthFile || row.proxyPrefix !== prefixForAuthFile(row.proxyAuthFile)) {
    throw new Error('Subscription connection has not been prepared.')
  }
  const prefix = `${row.proxyPrefix}/`
  const bare = model.startsWith(prefix) ? model.slice(prefix.length) : model
  if (!bare || /^roxy-[^/]+\//.test(bare))
    throw new Error('Model belongs to another subscription account.')
  return `${prefix}${bare}`
}

/** This endpoint enumerates one auth file, never the shared /v1/models pool. */
export async function listConnectionModels(
  connectionId: string
): Promise<{ id: string; name?: string }[]> {
  const row = await prepareConnection(connectionId)
  const body = await management<{ models?: { id?: string; display_name?: string }[] }>(
    `/auth-files/models?name=${encodeURIComponent(row.proxyAuthFile!)}`
  )
  const prefix = `${row.proxyPrefix}/`
  const seen = new Set<string>()
  return (body.models ?? []).flatMap((m) => {
    if (!m.id) return []
    const id = m.id.startsWith(prefix) ? m.id.slice(prefix.length) : m.id
    if (!id || /^roxy-[^/]+\//.test(id) || seen.has(id)) return []
    seen.add(id)
    return [{ id, ...(m.display_name ? { name: m.display_name } : {}) }]
  })
}

// ---- Quota -------------------------------------------------------------------

/** Upstream usage endpoints are rate limited; the pill refreshes far more often. */
const QUOTA_TTL_MS = 60_000
const quotaCache = new Map<string, { at: number; value: Promise<ConnectionQuota> }>()

interface ApiCallResponse {
  status_code?: number
  body?: string
}

/** The ChatGPT workspace the token was minted for; usage is per workspace. */
function codexAccountId(meta: Record<string, unknown>): string | undefined {
  if (typeof meta.account_id === 'string' && meta.account_id) return meta.account_id
  const token = meta.id_token
  if (typeof token !== 'string') return undefined
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'))
    const auth = claims?.['https://api.openai.com/auth']
    const id = auth?.chatgpt_account_id ?? claims?.chatgpt_account_id
    return typeof id === 'string' && id ? id : undefined
  } catch {
    return undefined
  }
}

async function fetchConnectionQuota(connectionId: string): Promise<ConnectionQuota> {
  const row = connectionFor(connectionId)
  const upstream = specFor(row.seedId).upstream
  const base = { connectionId, upstream, fetchedAt: Date.now() }
  if (quotaRequests(upstream).length === 0)
    return {
      ...base,
      buckets: [],
      error: 'Usage lookup is not supported for this subscription yet.'
    }
  const file = row.proxyAuthFile
  if (!file) return { ...base, buckets: [], error: 'Account is not bound. Reconnect it.' }
  if (!row.enabled) return { ...base, buckets: [], error: 'This connection is disabled.' }
  // Only reached for a connection the active chat uses, so the sidecar is needed anyway.
  if (!isLive()) await ensureRunning()
  const body = await management<{ files?: (AuthFileEntry | string)[] }>('/auth-files')
  const entry = (body.files ?? []).find(
    (f): f is AuthFileEntry => typeof f === 'object' && f.name === file
  )
  const authIndex = entry?.auth_index != null ? String(entry.auth_index).trim() : ''
  if (!authIndex) return { ...base, buckets: [], error: 'Account is not loaded by the proxy.' }
  const accountId =
    upstream === 'codex'
      ? codexAccountId(await readAuthMetadata(file).catch(() => ({})))
      : undefined

  let error = 'No usage data returned.'
  for (const req of quotaRequests(upstream, { accountId })) {
    let res: ApiCallResponse
    try {
      res = await management<ApiCallResponse>('/api-call', {
        method: 'POST',
        body: JSON.stringify({ auth_index: authIndex, ...req })
      })
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
      continue
    }
    const status = res.status_code ?? 0
    if (status < 200 || status >= 300) {
      error = quotaErrorMessage(status, res.body ?? '')
      // An auth failure won't improve on the next fallback URL.
      if (status === 401 || status === 403) break
      continue
    }
    const parsed = parseQuota(upstream, res.body ?? '')
    if (parsed.buckets.length) return { ...base, ...parsed }
  }
  return { ...base, buckets: [], error }
}

/**
 * Remaining subscription allowance for one connection. Cached briefly and
 * de-duplicated, so every open chat asking at once costs one upstream call.
 */
export function connectionQuota(connectionId: string, force = false): Promise<ConnectionQuota> {
  const hit = quotaCache.get(connectionId)
  if (hit && !force && Date.now() - hit.at < QUOTA_TTL_MS) return hit.value
  const value = fetchConnectionQuota(connectionId)
  quotaCache.set(connectionId, { at: Date.now(), value })
  // Failures are not cached for the full TTL: a transient error should clear on the next ask.
  value.then(
    (q) => {
      if (q.error && quotaCache.get(connectionId)?.value === value) quotaCache.delete(connectionId)
    },
    () => {
      if (quotaCache.get(connectionId)?.value === value) quotaCache.delete(connectionId)
    }
  )
  return value
}

/** Removes precisely one binding, including when the sidecar cannot start. */
export function disconnectConnection(connectionId: string): Promise<void> {
  return withConnections(async () => {
    const row = connectionFor(connectionId)
    if (row.proxyAuthFile) {
      const file = row.proxyAuthFile
      if (!safeAuthFile(file)) throw new Error('Invalid subscription auth filename.')
      let removedFromRuntime = false
      if (isLive()) {
        try {
          await management(`/auth-files?name=${encodeURIComponent(file)}`, { method: 'DELETE' })
          removedFromRuntime = true
        } catch {
          /* disk deletion below is authoritative */
        }
      }
      // If runtime deletion failed, stop it before deleting so cached credentials
      // cannot continue serving requests. Sibling files remain untouched.
      if (isLive() && !removedFromRuntime) await stop()
      await fsp.rm(join(authDir(), file), { force: true })
      update({ accounts: state.accounts.filter((a) => a.file !== file) })
    }
    repo.disconnectProvider(connectionId)
    if (!(await hasStoredCredentials())) await stop()
  })
}

// ---- Lifecycle ---------------------------------------------------------------

/**
 * Ensure the sidecar is installed and running, and return its base URL.
 *
 * Idempotent: an already-running instance is returned untouched, so this is safe
 * to call on every turn. Serialized through `enqueue` so concurrent callers
 * share one startup rather than racing two processes onto the same port.
 */
export function ensureRunning(): Promise<string> {
  // Fast path OUTSIDE the queue. The agent loop resolves the endpoint before
  // every model call, and a long install holds the lifecycle chain for ~30s -
  // queueing an already-satisfied request behind it would stall calls that
  // needed nothing. Checked again inside the queue, where it is authoritative.
  if (isLive()) return Promise.resolve(`http://${HOST}:${state.port}/v1`)
  return enqueue(async () => {
    if (isLive()) return `http://${HOST}:${state.port}/v1`
    try {
      if (!(await isInstalled())) await install()

      const port = await pickPort()
      await writeConfig(port, await loadSecrets())

      stopping = false
      const proc = spawn(binPath(), ['-config', configPath()], {
        cwd: binDir(),
        stdio: ['ignore', 'pipe', 'pipe'],
        // Don't hand the child a console window on Windows, and don't let it
        // outlive the app in its own process group.
        windowsHide: true
      })
      child = proc

      // Keep only the tail of stderr: enough to explain a crash, not enough to
      // grow without bound over a long session.
      let stderrTail = ''
      proc.stderr?.on('data', (b: Buffer) => {
        stderrTail = (stderrTail + b.toString()).slice(-4000)
      })
      proc.stdout?.resume()

      proc.on('exit', (code) => {
        if (child !== proc) return
        child = null
        if (stopping) return
        // Unexpected death: surface it instead of leaving the UI claiming
        // "running" against a port nothing is listening on.
        update({
          status: 'error',
          port: null,
          error: `The Codex proxy stopped unexpectedly (exit ${code ?? 'unknown'}). ${stderrTail.slice(-300)}`
        })
      })

      proc.on('error', (err) => {
        if (child !== proc) return
        child = null
        update({
          status: 'error',
          port: null,
          error: `Couldn't start the Codex proxy: ${err.message}`
        })
      })

      update({ status: 'starting', port, error: undefined })
      await waitForHealth(port)
      setStatus('running')
      await refreshAccounts()
      return `http://${HOST}:${port}/v1`
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      killChild()
      update({ status: 'error', port: null, error: message })
      throw e
    }
  })
}

/** Whether a healthy child is serving on a known port right now. */
function isLive(): boolean {
  return (
    state.status === 'running' && state.port !== null && child !== null && child.exitCode === null
  )
}

/** Kill the child process without touching the published state. */
function killChild(): void {
  const proc = child
  if (!proc) return
  stopping = true
  for (const loginState of loginAttempts.keys()) finishLogin(loginState)
  child = null
  try {
    proc.kill()
  } catch {
    // Already gone.
  }
}

/** Stop the sidecar. Idempotent; leaves the install and tokens in place. */
export function stop(): Promise<CliProxyState> {
  return enqueue(async () => {
    killChild()
    update({
      status: (await isInstalled()) ? 'stopped' : 'not-installed',
      port: null,
      error: undefined
    })
    return state
  })
}

/**
 * Current state, reconciled with what's actually on disk. Called on app start so
 * a fresh launch reports `stopped` (installed, not running) rather than the
 * `not-installed` default.
 */
export async function status(): Promise<CliProxyState> {
  if (state.status === 'not-installed' && (await isInstalled())) {
    update({ status: 'stopped' })
  }
  return state
}

// ---- Login -------------------------------------------------------------------

interface LoginAttempt {
  providerId: string
  before: Map<string, string>
  deadline: number
  timer: ReturnType<typeof setTimeout>
}
const loginAttempts = new Map<string, LoginAttempt>()
const activeLogins = new Set<string>()

/** Digests remain main-process-only: never publish auth JSON or token material. */
async function authSnapshot(providerId: string): Promise<Map<string, string>> {
  const spec = specFor(providerId)
  const result = new Map<string, string>()
  for (const account of await readAccounts(true)) {
    if (account.type !== spec.upstream) continue
    const file = join(authDir(), account.file)
    const stat = await fsp.lstat(file).catch(() => null)
    if (!stat?.isFile() || stat.isSymbolicLink()) continue
    const raw = await readAuthMetadata(account.file)
    // Our own prefix maintenance must not look like a completed OAuth login.
    delete raw.prefix
    result.set(account.file, createHash('sha256').update(stableAuthJson(raw)).digest('hex'))
  }
  return result
}

/** Ignore JSON key ordering changes caused by management metadata rewrites. */
function stableAuthJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableAuthJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableAuthJson(item)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

export function finishLogin(loginState: string): void {
  const attempt = loginAttempts.get(loginState)
  if (!attempt) return
  clearTimeout(attempt.timer)
  activeLogins.delete(attempt.providerId)
  loginAttempts.delete(loginState)
  const deviceCodes = { ...state.deviceCodes }
  delete deviceCodes[attempt.providerId]
  update({ deviceCodes })
}

/** Reserve the upstream until pollLogin completes (not merely until URL return). */
export async function startLogin(
  providerId = CODEX_PROVIDER_ID,
  hosted = false
): Promise<CliProxyLoginStart> {
  specFor(providerId)
  if (activeLogins.has(providerId))
    throw new Error('A sign-in for this subscription is already in progress.')
  activeLogins.add(providerId)
  try {
    await ensureRunning()
    const before = await authSnapshot(providerId)
    const login = await startLoginUnlocked(providerId, hosted)
    const timer = setTimeout(() => finishLogin(login.state), LOGIN_TIMEOUT_MS)
    timer.unref?.()
    loginAttempts.set(login.state, {
      providerId,
      before,
      deadline: Date.now() + LOGIN_TIMEOUT_MS,
      timer
    })
    return login
  } catch (error) {
    activeLogins.delete(providerId)
    throw error
  }
}

/** Full login orchestration for IPC; explicit reconnect cannot switch identity. */
export async function loginConnection(
  seedId: string,
  connectionId?: string,
  openExternal?: (url: string) => Promise<unknown> | void
): Promise<CliProxyLoginResult> {
  let existing = connectionId ? connectionFor(connectionId) : undefined
  if (existing && existing.seedId !== seedId)
    throw new Error('Cannot reconnect a different subscription provider.')
  if (existing && !existing.proxyAuthFile) {
    await reconcileConnections()
    existing = connectionFor(existing.id)
    if (!existing.proxyAuthFile)
      throw new Error('This connection has no account to reconnect. Add an account instead.')
  }
  const login = await startLogin(seedId)
  try {
    if (!openExternal)
      throw new Error('A browser opener is required to complete subscription sign-in.')
    await openExternal(login.url)
    const result = await pollLoginAttempt(login.state, false)
    if (!result.ok || !result.accountFile) return result
    const account = result.accounts.find((a) => a.file === result.accountFile)
    if (
      existing &&
      ((existing.proxyAuthFile && existing.proxyAuthFile !== result.accountFile) ||
        (existing.identity &&
          account?.email &&
          existing.identity.toLowerCase() !== account.email.toLowerCase()))
    ) {
      return {
        ...result,
        ok: false,
        error: 'Sign in with the same account to reconnect this connection.'
      }
    }
    const rows = await reconcileConnections()
    const bound = rows.find((p) => p.proxyAuthFile === result.accountFile)
    if (!bound || (existing && bound.id !== existing.id)) {
      return {
        ...result,
        ok: false,
        error: 'The signed-in account could not be bound to this connection.'
      }
    }
    return { ...result, connectionId: bound.id }
  } finally {
    finishLogin(login.state)
  }
}

/**
 * Begin one provider's OAuth login. Boots the sidecar if needed, then asks it
 * for an authorization URL; the caller opens that URL in the user's browser.
 *
 * The sidecar listens on a fixed loopback port for the callback — :1455 for
 * Codex, :51121 for Google/Antigravity — because those are the redirect URIs
 * registered with each upstream, so they aren't negotiable. We check the port is
 * free FIRST, because the failure otherwise happens *after* the user has signed
 * in, which is the worst possible moment to discover it.
 */
async function startLoginUnlocked(
  providerId: string = CODEX_PROVIDER_ID,
  hosted = false
): Promise<CliProxyLoginStart> {
  const spec = specFor(providerId)
  await ensureRunning()
  if (!hosted && spec.callbackPort !== null && !(await isPortFree(spec.callbackPort))) {
    throw new Error(
      `Port ${spec.callbackPort} is already in use, and the ${spec.accountLabel} sign-in redirect ` +
        `requires it. Close any running ${spec.accountLabel} CLI or proxy and try again.`
    )
  }

  // `is_webui=true` is what makes the sidecar OPEN the callback listener and
  // wait for the browser to come back.
  //
  // Without it the endpoint still returns a perfectly valid authorization URL,
  // but nothing ever binds the port - that mode expects the CALLER to host the
  // redirect, which is right for its own terminal flow and wrong for ours. The
  // failure lands at the worst possible moment: the user signs in, approves
  // consent, and only then gets ERR_CONNECTION_REFUSED, with the authorization
  // code stranded in the address bar.
  const body = await management<{
    status?: string
    url?: string
    state?: string
    error?: string
    user_code?: string
  }>(`${spec.authUrlPath}?is_webui=${!hosted}`)
  if (!body.url || !body.state) throw new Error(body.error || 'Sign-in could not be started.')
  if (body.user_code) {
    update({ deviceCodes: { ...state.deviceCodes, [providerId]: body.user_code } })
  }

  // Confirm the listener is actually up before sending anyone to the browser.
  // The endpoint returning 200 is not evidence that the port got bound, and this
  // is the last moment we can fail cheaply.
  if (
    !hosted &&
    spec.callbackPort !== null &&
    !(await waitForCallbackListener(spec.callbackPort))
  ) {
    throw new Error(
      'The sign-in listener could not start. Something may be blocking port ' +
        `${spec.callbackPort} on this machine.`
    )
  }
  return { url: body.url, state: body.state }
}

// Hosted sign-ins use CLIProxy's published OAuth callback API rather than
// opening a second listener on the Linux node. State belongs to this process.
export async function completeHostedLogin(state: string, code: string): Promise<void> {
  const attempt = loginAttempts.get(state)
  if (!attempt || Date.now() >= attempt.deadline) throw Error('Expired sign-in')
  await management('/oauth-callback', { method: 'POST', body: JSON.stringify({ state, code }) })
}

/**
 * Wait for the sidecar to bind the OAuth callback port.
 *
 * It binds asynchronously after the auth-url call returns, so a naive check
 * races it. Polling briefly turns "signed in, then refused" into a clear error
 * raised before the browser is ever opened.
 *
 * This CONNECTS rather than reusing isPortFree, which tests availability by
 * binding. Binding here would be actively harmful: polling every 100ms while the
 * sidecar is trying to bind the same port means we eventually win the race and
 * take it ourselves, causing the exact failure this function exists to detect.
 */
function waitForCallbackListener(port: number): Promise<boolean> {
  const deadline = Date.now() + CALLBACK_BIND_TIMEOUT_MS
  const attempt = (): Promise<boolean> =>
    new Promise((resolve) => {
      const socket = new net.Socket()
      const done = (ok: boolean): void => {
        socket.destroy()
        resolve(ok)
      }
      socket.setTimeout(500)
      socket.once('connect', () => done(true))
      socket.once('timeout', () => done(false))
      socket.once('error', () => done(false))
      socket.connect(port, HOST)
    })

  return (async () => {
    while (Date.now() < deadline) {
      if (await attempt()) return true
      await new Promise((r) => setTimeout(r, 100))
    }
    return false
  })()
}

/**
 * Poll until the OAuth flow completes, then refresh the account list.
 *
 * `wait` means the browser hasn't come back yet. The sidecar deletes the state
 * once it reaches a terminal status, and answers `ok` for an unknown state — so
 * a poll that arrives after completion still reads as success rather than as a
 * mysterious failure.
 */
export function pollLogin(loginState: string): Promise<CliProxyLoginResult> {
  return pollLoginAttempt(loginState, true)
}

async function pollLoginAttempt(
  loginState: string,
  release: boolean
): Promise<CliProxyLoginResult> {
  const attempt = loginAttempts.get(loginState)
  if (!attempt)
    return { ok: false, error: 'Unknown or expired sign-in attempt.', accounts: state.accounts }
  try {
    while (Date.now() < attempt.deadline) {
      if (loginAttempts.get(loginState) !== attempt)
        throw new Error('Sign-in was cancelled or expired.')
      const body = await management<{ status?: string; error?: string }>(
        `/get-auth-status?state=${encodeURIComponent(loginState)}`
      )
      if (body.status === 'ok') {
        // Upstream reports ok for unknown states too. Require exactly one new
        // or changed credential of the expected upstream, never "first account".
        const after = await authSnapshot(attempt.providerId)
        const changed = [...after].filter(([file, digest]) => attempt.before.get(file) !== digest)
        if (changed.length !== 1) {
          return {
            ok: false,
            error: 'Could not uniquely identify the signed-in account. Please try again.',
            accounts: await refreshAccounts()
          }
        }
        return { ok: true, accountFile: changed[0][0], accounts: await refreshAccounts() }
      }
      if (body.status === 'error') {
        return { ok: false, error: body.error || 'Sign-in failed.', accounts: state.accounts }
      }
      await new Promise((r) => setTimeout(r, LOGIN_POLL_MS))
    }
    return { ok: false, error: 'Timed out waiting for sign-in.', accounts: state.accounts }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      accounts: state.accounts
    }
  } finally {
    if (release) finishLogin(loginState)
  }
}

// A server login must not replace a Desktop credential, or give two sidecars
// the same rotating refresh token. This one-shot sidecar starts with no accounts.
const loginChildren = new Set<ChildProcess>()
export async function signInForHost(
  seedId: string,
  signal: AbortSignal,
  show: (code?: string) => void,
  open: typeof import('electron').shell.openExternal
): Promise<ProxyGrant> {
  const spec = specFor(seedId)
  await enqueue(async () => {
    if (await isInstalled()) return
    try {
      await install()
      setStatus('stopped')
    } catch {
      setStatus('not-installed')
      throw Error('provider')
    }
  })
  signal.throwIfAborted()
  const folder = await fsp.mkdtemp(join(tmpdir(), 'roxy-signin-'))
  let proc: ChildProcess | undefined
  let close: (() => void) | undefined
  try {
    const port = await pickPort()
    const keys = {
      apiKey: randomBytes(32).toString('hex'),
      managementKey: randomBytes(32).toString('hex')
    }
    await writeConfig(port, keys, folder)
    signal.throwIfAborted()
    proc = spawn(binPath(), ['-config', join(folder, 'config.yaml')], {
      cwd: folder,
      windowsHide: true,
      stdio: 'ignore'
    })
    loginChildren.add(proc)
    let failed = false
    proc.once('error', () => {
      failed = true
    })
    const request = async (path: string, body?: unknown) => {
      const response = await fetch(`http://${HOST}:${port}/v0/management${path}`, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${keys.managementKey}`,
          'Content-Type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.any([signal, AbortSignal.timeout(30000)])
      })
      if (!response.ok) throw Error('provider')
      return (await response.json()) as {
        status?: string
        url?: string
        state?: string
        user_code?: string
      }
    }
    const deadline = Date.now() + HEALTH_TIMEOUT_MS
    while (!(await request('/auth-files').catch(() => null))) {
      if (failed || proc.exitCode !== null || Date.now() > deadline) throw Error('provider')
      await delay(HEALTH_INTERVAL_MS, undefined, { signal })
    }
    const login = await request(`${spec.authUrlPath}?is_webui=false`)
    if (!login.url || !login.state) throw Error('provider')
    const uri = new URL(login.url)
    if (uri.searchParams.has('redirect_uri') && uri.searchParams.get('state') !== login.state)
      throw Error('provider')
    signal.throwIfAborted()
    show(login.user_code)
    close = await openApproval(
      seedId,
      login.url,
      async (state, code) => {
        await request('/oauth-callback', { state, code })
      },
      open,
      port
    )
    const end = Date.now() + LOGIN_TIMEOUT_MS
    while (Date.now() < end) {
      await delay(LOGIN_POLL_MS, undefined, { signal })
      const poll = await request(`/get-auth-status?state=${encodeURIComponent(login.state)}`)
      if (poll.status === 'error') break
      if (poll.status !== 'ok') continue
      const dir = join(folder, 'auths')
      const files = (await fsp.readdir(dir, { withFileTypes: true })).filter(
        (f) => f.isFile() && safeAuthFile(f.name)
      )
      if (files.length !== 1) throw Error('provider')
      const grant = proxyGrant.parse(
        JSON.parse(await fsp.readFile(join(dir, files[0].name), 'utf8'))
      )
      if (grant.type !== spec.upstream) throw Error('provider')
      return grant
    }
    throw Error('provider')
  } finally {
    close?.()
    if (proc) {
      loginChildren.delete(proc)
      if (proc.pid && proc.exitCode === null && proc.signalCode === null) {
        const exited = once(proc, 'exit', { signal: AbortSignal.timeout(3000) }).catch(() => {})
        proc.kill('SIGKILL')
        await exited
      }
    }
    await fsp.rm(folder, { recursive: true, force: true, maxRetries: 3 })
  }
}

export function installHostedGrant(
  seedId: string,
  grant: ProxyGrant,
  reconnect?: string
): Promise<ConnectedProvider> {
  return withConnections(async () => {
    const url = await ensureRunning()
    const existing = reconnect ? connectionFor(reconnect) : undefined
    if (
      grant.type !== specFor(seedId).upstream ||
      (existing && (existing.seedId !== seedId || !existing.proxyAuthFile))
    )
      throw Error('provider')
    const file = existing?.proxyAuthFile ?? `${grant.type}-${randomBytes(16).toString('hex')}.json`
    const prefix = prefixForAuthFile(file)
    const path = `/auth-files?name=${encodeURIComponent(file)}`
    const stat = await fsp.lstat(join(authDir(), file)).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (stat && (!existing || !stat.isFile())) throw Error('provider')
    if (
      existing &&
      !stat &&
      (!existing.identity || existing.identity.toLowerCase() !== grant.email?.toLowerCase())
    )
      throw Error('provider')
    const previous = stat ? await readAuthMetadata(file) : undefined
    if (previous) {
      if (
        previous.type !== grant.type ||
        (existing?.identity && existing.identity.toLowerCase() !== grant.email?.toLowerCase())
      )
        throw Error('provider')
      const ids = [
        'account_id',
        'account_uuid',
        'organization_uuid',
        'sub',
        'user_id',
        'org_id'
      ] as const
      if (
        ids.some((k) => previous[k] && previous[k] !== grant[k]) ||
        (!existing?.identity && !ids.some((k) => previous[k]))
      )
        throw Error('provider')
    }
    try {
      await management(path, { method: 'POST', body: JSON.stringify({ ...grant, prefix }) })
      const approved = (await readAccounts(true)).find(
        (a) => a.file === file && a.type === grant.type && !a.disabled
      )
      if (!approved) throw Error('provider')
      return repo.storeCliProxyProvider(seedId, url, await localApiKey(), {
        connectionId: existing?.id,
        file,
        email: approved.email,
        prefix: await setAccountPrefix(file)
      })
    } catch {
      await management(
        path,
        previous ? { method: 'POST', body: JSON.stringify(previous) } : { method: 'DELETE' }
      ).catch(() => {})
      throw Error('provider')
    }
  })
}

/** Sign an account out by deleting its token file from the sidecar's auth-dir. */
export async function signOut(file: string): Promise<CliProxyAccount[]> {
  if (!safeAuthFile(file)) throw new Error('Invalid subscription auth filename.')
  await management(`/auth-files?name=${encodeURIComponent(file)}`, { method: 'DELETE' })
  return refreshAccounts()
}

/**
 * Fully disconnect ONE provider: forget its signed-in accounts, then stop the
 * proxy if nothing else still needs it.
 *
 * "Disconnect" wipes the stored credential for every other provider in Settings,
 * so it has to mean the same thing here. If it only dropped the provider row,
 * someone disconnecting to remove their ChatGPT account from the app would have
 * left the tokens sitting in auth-dir - the opposite of what they asked for.
 *
 * Scoping this to one provider is the part that matters now that two of them
 * share a process. The obvious implementation - `DELETE /auth-files?all=true`,
 * then wipe auth-dir - is what this used to do, and doing that today would sign
 * a user out of their Google plan because they disconnected ChatGPT. Files are
 * therefore deleted one by one, and the proxy is only stopped once no
 * subscription is left to serve.
 *
 * Deleting requires the Management API, so the proxy is briefly started if it
 * isn't already. Every step is best-effort: the caller drops the provider row
 * regardless, because a failure here must not leave a row that cannot be removed.
 */
export async function disconnect(providerId: string = CODEX_PROVIDER_ID): Promise<void> {
  const spec = specFor(providerId)
  let removed: CliProxyAccount[] = []
  try {
    await ensureRunning()
    // Re-read rather than trusting the cached list: this is the last chance to
    // see a file that another window's login just added.
    removed = accountsFor({ ...state, accounts: await readAccounts() }, providerId)
    for (const account of removed) {
      await management(`/auth-files?name=${encodeURIComponent(account.file)}`, {
        method: 'DELETE'
      }).catch(() => undefined)
    }
  } catch {
    // Couldn't reach the proxy - the on-disk sweep below is the backstop.
  }

  // Belt and braces. The API calls above are the clean path (they also drop the
  // credentials from the running process), but "disconnect" must not silently
  // leave subscription tokens on disk just because the proxy wouldn't start.
  //
  // Only this upstream's files are touched. A blanket `rm -rf auth-dir` would
  // take the other subscription's tokens with it.
  await removeAuthFilesFor(spec, removed)

  const left = await refreshAccounts().catch(() => state.accounts)
  // Nothing signed in anywhere: the process has no reason to keep running (and
  // holding a port). If the other subscription is still live, leave it alone.
  //
  // The DISK decides this, not the parsed account list. `readAccounts` reflects
  // what the sidecar's runtime auth manager has loaded, which lags a credential
  // that was just written and reports nothing at all while the manager is still
  // coming up - and stopping on that would kill a proxy the other subscription
  // is actively using. The auth-dir is where credentials actually live, so it is
  // the only answer that cannot be a race.
  if (left.length === 0 && !(await hasStoredCredentials())) await stop()
}

/**
 * Whether any subscription still has a token file in the auth-dir.
 *
 * Deliberately counts FILES rather than parsed accounts: this gates shutting the
 * shared process down, so the safe failure is believing a credential exists when
 * it does not (the proxy stays up until quit) rather than the reverse (a live
 * subscription loses its proxy mid-session).
 */
async function hasStoredCredentials(): Promise<boolean> {
  try {
    const names = await fsp.readdir(authDir())
    // `.oauth-*.oauth` files are in-flight login handshakes, not credentials.
    return names.some((n) => n.endsWith('.json') && !n.startsWith('.'))
  } catch {
    return false
  }
}

/**
 * Delete one upstream's token files from disk.
 *
 * Used as the fallback when the Management API is unreachable, so it cannot
 * rely on the account list the API would have provided: it matches the auth-dir
 * by filename prefix (`codex-*.json`, `antigravity-*.json`), which is the naming
 * the sidecar writes, plus any file the caller already identified.
 */
async function removeAuthFilesFor(
  spec: CliProxyUpstreamSpec,
  known: CliProxyAccount[]
): Promise<void> {
  const dir = authDir()
  const targets = new Set(known.map((a) => a.file))
  try {
    for (const name of await fsp.readdir(dir)) {
      if (name === `${spec.upstream}.json` || name.startsWith(`${spec.upstream}-`)) {
        targets.add(name)
      }
    }
  } catch {
    // No auth dir at all - nothing to remove.
  }
  for (const name of targets) {
    if (!safeAuthFile(name)) continue
    await fsp.rm(join(dir, name), { force: true }).catch(() => undefined)
  }
}

/**
 * The models one subscription currently grants.
 *
 * The sidecar serves EVERY signed-in subscription from a single `/v1/models`,
 * so the response has to be partitioned before it reaches a provider's picker.
 * `owned_by` is what does it: `openai` for Codex, `antigravity` for Google's
 * plan. Without this split, a user signed into both would find Gemini models
 * listed under the ChatGPT provider, and choosing one would send the request to
 * a subscription that cannot serve it.
 *
 * Returns [] when the proxy isn't running, so the caller degrades to an empty
 * picker instead of throwing.
 */
export async function listProxyModels(
  providerId: string = CODEX_PROVIDER_ID
): Promise<{ id: string; name?: string }[]> {
  const spec = upstreamFor(providerId)
  if (!spec) return []
  if (state.status !== 'running' || !state.port) return []
  try {
    const { apiKey } = await loadSecrets()
    const res = await fetch(`http://${HOST}:${state.port}/v1/models`, {
      headers: { Authorization: `Bearer ${apiKey}` }
    })
    if (!res.ok) return []
    const body = (await res.json()) as {
      data?: { id: string; display_name?: string; owned_by?: string }[]
    }
    const owners = new Set(spec.modelOwners)
    return (body.data ?? [])
      .filter((m) => owners.has((m.owned_by ?? '').toLowerCase()))
      .map((m) => ({ id: m.id, name: m.display_name }))
  } catch {
    return []
  }
}

/**
 * Install from a file the user already has, bypassing the download entirely.
 *
 * The escape hatch. Some networks cannot be fixed from inside the app: a proxy
 * that rewrites binaries, a filter that blocks github.com outright, an
 * air-gapped machine. Retries and a second network stack do not help there, and
 * without this the feature is simply unavailable — with no way out.
 *
 * The archive still has to match the pinned release's checksum. A local file is
 * a different delivery route, not a reason to run unverified code.
 */
export async function installFromFile(archivePath: string): Promise<CliProxyState> {
  if (app.isPackaged) {
    throw new Error('CLIProxyAPI is included with Roxy and cannot be replaced at runtime.')
  }

  return enqueue(async () => {
    const asset = releaseAsset(process.platform, process.arch)
    if (!asset) throw new Error('Codex sign-in is unavailable on this platform.')

    update({ status: 'downloading', progress: 50, error: undefined })
    try {
      // Same ordering as the download path: the compiled-in digest wins. Anyone
      // installing by hand is usually doing so BECAUSE the network is hostile,
      // which is the worst case in which to trust it for the expected value.
      let want: string | null = PINNED_SHA256[asset] ?? null
      if (!want) {
        const sumsRes = await fetchWithFallback(checksumsUrl())
        if (sumsRes.ok) want = sha256For(await sumsRes.text(), asset)
      }
      if (!want) {
        throw new Error("Couldn't determine the expected checksum for this platform.")
      }

      const actual = await sha256OfFile(archivePath)
      if (actual !== want) {
        throw new Error(
          `That file doesn't match the expected ${asset} for v${CLIPROXY_VERSION}. ` +
            'Download it from the CLIProxyAPI releases page and try again.'
        )
      }

      const staging = await fsp.mkdtemp(join(tmpdir(), 'roxy-cliproxy-local-'))
      try {
        const extracted = join(staging, 'x')
        await fsp.mkdir(extracted, { recursive: true })
        await extract(archivePath, extracted)

        const staged = join(
          extracted,
          process.platform === 'win32' ? 'cli-proxy-api.exe' : 'cli-proxy-api'
        )
        try {
          await fsp.access(staged)
        } catch {
          throw new Error("That archive didn't contain the expected cli-proxy-api binary.")
        }

        const dest = installDir()
        await fsp.rm(dest, { recursive: true, force: true })
        await fsp.mkdir(join(dest, '..'), { recursive: true })
        await fsp.rename(extracted, dest)
        if (process.platform !== 'win32') {
          await fsp.chmod(binPath(), 0o755).catch(() => undefined)
        }
      } finally {
        await fsp.rm(staging, { recursive: true, force: true }).catch(() => undefined)
      }

      update({ status: 'stopped', progress: 100 })
      return state
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      update({ status: 'not-installed', progress: 0, error: message })
      throw e
    }
  })
}

/** Kill the sidecar on app quit. Best-effort and synchronous — quit won't wait. */
export function shutdownCliProxy(): void {
  for (const proc of loginChildren) proc.kill('SIGKILL')
  killChild()
}
