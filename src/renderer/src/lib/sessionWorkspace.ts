import { workspaceMedia, type WorkspaceInspectorApi } from '@shared/workspace-inspector'
import { api } from './api'

// Use the document's immutable namespaced session key, not the selected chat:
// an edit can finish after the user has switched devices or workspaces.
export function sessionWorkspace(key: string): WorkspaceInspectorApi {
  if (!key.startsWith('hosted:')) return api.workspace
  const [, host, session] = key.split(':')
  const unavailable = { ok: false, reason: 'unavailable' } as const
  return {
    confirmDiscard: api.workspace.confirmDiscard,
    async inspect() {
      const { inspection } = await api.hosting.call(host, { op: 'inspect', session })
      if (!inspection) throw Error('unavailable')
      return inspection
    },
    async list(_, rootId, path) {
      return (
        (await api.hosting.call(host, { op: 'directory', session, rootId, path })).directory ??
        unavailable
      )
    },
    async read(_, rootId, path, comparison) {
      return (
        (await api.hosting.call(host, { op: 'readFile', session, rootId, path, comparison }))
          .file ?? unavailable
      )
    },
    async write(_, rootId, path, content, revision) {
      return (
        (await api.hosting.call(host, { op: 'saveFile', session, rootId, path, content, revision }))
          .saved ?? unavailable
      )
    },
    async preview(_, rootId, path) {
      const media = workspaceMedia(path)
      if (!media) return unavailable
      const { preview } = await api.hosting.call(host, { op: 'previewFile', session, rootId, path })
      if (!preview?.ok) return preview ?? unavailable
      return {
        ok: true,
        ...media,
        size: preview.size,
        url: `data:${media.mime};base64,${preview.bytes}`
      }
    }
  }
}
