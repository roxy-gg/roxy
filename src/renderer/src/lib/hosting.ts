import { create } from 'zustand'
import { api } from './api'
import type { Host, HostReply } from '@shared/hosting'
import type { ComposerDraft } from './composerDrafts'
import { uniqueSlug } from '@shared/slugs'

export type Target = { host: Host; session: string }
export type HostedRow = NonNullable<HostReply['sessions']>[number] & {
  creating?: boolean
  createFailed?: boolean
}
export type Server = Host & {
  online?: boolean
  sessions?: HostedRow[]
  projects?: string[]
  generations?: HostReply['generations']
}
type Draft = ComposerDraft & { requestId: string }
export const useHosting = create<{
  servers: Server[]
  failed?: boolean
  active: Target | null
  drafts: Record<string, Draft>
}>(() => ({
  servers: [],
  drafts: {},
  active: null
}))
export function setHostedDraft(
  key: string,
  update: ((draft: ComposerDraft) => ComposerDraft) | string
): void {
  useHosting.setState((state) => {
    if (typeof update === 'string' && state.drafts[key]?.requestId !== update) return state
    const drafts = { ...state.drafts }
    const next =
      typeof update === 'function' ? update(drafts[key] ?? { value: '', images: [] }) : null
    if (next && (next.value || next.images.length))
      drafts[key] = { ...next, requestId: crypto.randomUUID() }
    else delete drafts[key]
    return { drafts }
  })
}
export function showHosted(active: Target | null): void {
  useHosting.setState({ active })
}

export async function createHosted(
  host: Server,
  project: string,
  retry?: HostedRow
): Promise<void> {
  const current = useHosting.getState()
  const clientId = retry?.id ?? crypto.randomUUID()
  const title =
    retry?.title ??
    uniqueSlug(host.sessions?.filter((c) => c.project === project).map((c) => c.title))
  const row = { id: clientId, title, project, creating: true, busy: false }
  // Keep the temporary row and draft across list refreshes. A late response
  // must not steal focus from another chat or a different server.
  useHosting.setState({
    active: { host, session: clientId },
    servers: current.servers.map((s) =>
      s.id === host.id
        ? { ...s, sessions: [row, ...(s.sessions ?? []).filter((c) => c.id !== clientId)] }
        : s
    )
  })
  let session: string | undefined
  try {
    const result = await api.hosting.call(host.id, { op: 'create', project, title, clientId })
    session = result.session
    if (!session) throw Error('missing')
  } finally {
    refreshing.delete(host.id)
    useHosting.setState((state) => {
      const drafts = { ...state.drafts }
      const key = `hosted:${host.id}:${clientId}`
      if (session && session !== clientId && drafts[key]) {
        drafts[`hosted:${host.id}:${session}`] = drafts[key]
        delete drafts[key]
      }
      const active =
        session && state.active?.host.id === host.id && state.active.session === clientId
          ? { host, session }
          : state.active
      return {
        active,
        drafts,
        servers: state.servers.map((s) =>
          s.id !== host.id
            ? s
            : {
                ...s,
                sessions: [
                  { id: session ?? clientId, title, project, busy: false, createFailed: !session },
                  ...(s.sessions ?? []).filter((c) => c.id !== clientId && c.id !== session)
                ]
              }
        )
      }
    })
    void refreshHost(host)
  }
}

const refreshing = new Map<string, symbol>()
export async function refreshHost(host: Host): Promise<HostReply | undefined> {
  const generation = Symbol()
  refreshing.set(host.id, generation)
  const result = await api.hosting.call(host.id, { op: 'list' }).catch(() => undefined)
  if (refreshing.get(host.id) !== generation) return result
  refreshing.delete(host.id)
  useHosting.setState((state) => {
    const server = state.servers.find((s) => s.id === host.id)
    if (!server) return state
    const pending =
      server.sessions?.filter(
        (c) => c.creating || (c.createFailed && !result?.sessions?.some((s) => s.id === c.id))
      ) ?? []
    const sessions = result?.sessions
      ? [...pending, ...result.sessions.filter((c) => !pending.some((p) => p.id === c.id))]
      : server.sessions
    const updated = {
      ...server,
      online: !!result,
      projects: result ? result.projects : server.projects,
      generations: result ? result.generations : server.generations,
      sessions
    }
    const active =
      state.active?.host.id === host.id &&
      result?.sessions &&
      sessions &&
      !sessions.some((s) => s.id === state.active?.session)
        ? null
        : state.active
    return { servers: state.servers.map((s) => (s.id === host.id ? updated : s)), active }
  })
  return result
}
export async function reloadHosts(): Promise<void> {
  const hosts = await api.hosting.list()
  useHosting.setState((state) => ({
    failed: false,
    servers: hosts.map((h) => ({ ...state.servers.find((s) => s.id === h.id), ...h })),
    drafts: Object.fromEntries(
      Object.entries(state.drafts).filter(([key]) =>
        hosts.some((h) => key.startsWith(`hosted:${h.id}:`))
      )
    ),
    active: hosts.some((h) => h.id === state.active?.host.id) ? state.active : null
  }))
}
export function hostingError(error: unknown) {
  const message = String(error)
  if (message.includes('gitMismatch')) return 'hosting.gitMismatch'
  if (message.includes('gitConflict')) return 'hosting.gitConflict'
  if (message.includes('gitBaseMissing')) return 'hosting.gitBaseMissing'
  if (message.includes('gitPush')) return 'hosting.gitPush'
  if (message.includes('gitPublish')) return 'hosting.gitPublish'
  if (message.includes('hosting:428') || message.includes('noCommits')) return 'hosting.noCommits'
  if (message.includes('hosting:416')) return 'hosting.gitHistory'
  if (message.includes('hosting:412')) return 'hosting.changed'
  if (message.includes('hosting:424')) return 'hosting.ownership'
  if (message.includes('hosting:423')) return 'hosting.locked'
  if (message.includes('hosting:507')) return 'hosting.diskFull'
  if (message.includes('hosting:429')) return 'hosting.uploadBusy'
  if (message.includes('hosting:415') || message.includes('imageLimit')) return 'hosting.imageLimit'
  if (message.includes('hosting:409')) return 'hosting.duplicate'
  if (message.includes('hosting:422')) return 'hosting.providerError'
  if (message.includes('snapshot')) return 'hosting.snapshot'
  return 'hosting.error'
}
