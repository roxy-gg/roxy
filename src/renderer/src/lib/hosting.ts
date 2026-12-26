import { create } from 'zustand'
import { api } from './api'
import type { Host, HostReply } from '@shared/hosting'
import type { ComposerDraft } from './composerDrafts'

export type Target = { host: Host; session: string }
type Server = Host & { online?: boolean; sessions?: HostReply['sessions']; projects?: string[] }
type Draft = ComposerDraft & { requestId: string }
export const useHosting = create<{
  servers: Server[]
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

const refreshing = new Map<string, symbol>()
export async function refreshHost(host: Host): Promise<HostReply | undefined> {
  const generation = Symbol()
  refreshing.set(host.id, generation)
  const result = await api.hosting.call(host.id, { op: 'list' }).catch(() => undefined)
  if (refreshing.get(host.id) !== generation) return result
  refreshing.delete(host.id)
  useHosting.setState((state) => ({
    servers: state.servers.map((s) =>
      s.id !== host.id
        ? s
        : {
            ...s,
            online: !!result,
            projects: result ? result.projects : s.projects,
            sessions: result?.sessions ?? s.sessions
          }
    ),
    active:
      result?.sessions &&
      state.active?.host.id === host.id &&
      !result.sessions.some((s) => s.id === state.active?.session)
        ? null
        : state.active
  }))
  return result
}
export async function reloadHosts(): Promise<void> {
  const hosts = await api.hosting.list()
  useHosting.setState((state) => ({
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
  if (message.includes('hosting:423')) return 'hosting.locked'
  if (message.includes('hosting:507')) return 'hosting.diskFull'
  if (message.includes('hosting:429')) return 'hosting.uploadBusy'
  if (message.includes('hosting:415') || message.includes('imageLimit')) return 'hosting.imageLimit'
  if (message.includes('hosting:409')) return 'hosting.duplicate'
  if (message.includes('hosting:422')) return 'hosting.providerError'
  if (message.includes('snapshot')) return 'hosting.snapshot'
  return 'hosting.error'
}
