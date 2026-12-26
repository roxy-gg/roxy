import { create } from 'zustand'
import { api } from './api'
import type { Host, HostReply } from '@shared/hosting'

export type Target = { host: Host; session: string }
type Server = Host & { online?: boolean; sessions?: HostReply['sessions'] }
type Draft = { value: string; requestId: string }
export const useHosting = create<{
  servers: Server[]
  active: Target | null
  drafts: Record<string, Draft>
}>(() => ({
  servers: [],
  drafts: {},
  active: null
}))
export function setHostedDraft(key: string, value: string, acceptedId?: string): void {
  useHosting.setState((state) => {
    if (acceptedId && state.drafts[key]?.requestId !== acceptedId) return state
    const drafts = { ...state.drafts }
    if (value) drafts[key] = { value, requestId: crypto.randomUUID() }
    else delete drafts[key]
    return { drafts }
  })
}
export function showHosted(active: Target | null): void {
  useHosting.setState({ active })
}

export async function refreshHost(host: Host): Promise<HostReply | undefined> {
  const result = await api.hosting.call(host.id, { op: 'list' }).catch(() => undefined)
  useHosting.setState((state) => ({
    servers: state.servers.map((s) =>
      s.id !== host.id ? s : { ...s, online: !!result, sessions: result?.sessions ?? s.sessions }
    )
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
export function hostingError(
  error: unknown
): 'hosting.duplicate' | 'hosting.snapshot' | 'hosting.providerError' | 'hosting.error' {
  const message = String(error)
  if (message.includes('hosting:409')) return 'hosting.duplicate'
  if (message.includes('hosting:422')) return 'hosting.providerError'
  if (message.includes('snapshot')) return 'hosting.snapshot'
  return 'hosting.error'
}
