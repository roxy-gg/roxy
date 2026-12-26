# Provider Accounts

Provider catalog entries and connected accounts have separate identities:

- `ConnectedProvider.seedId` identifies a catalog entry and controls protocol behavior, logos, and public model metadata.
- `ConnectedProvider.id` identifies a saved connection and scopes credentials, sessions, model preferences, usage, and private model catalogs.
- A provider-specific counter generates stable account numbers. New connections never ask for a name; Settings can rename them afterward.
- Existing provider IDs are preserved during migration so saved chats and model preferences keep pointing to the same connection.

## Authentication

API-key and local endpoint connections create new rows by default. Updating an existing connection requires an explicit `connectionId`.

GitHub Copilot tokens, refresh promises, reauthentication state, and model catalogs are connection-scoped. Credential rotation uses compare-and-swap, and a reconnect starts a new credential session. GitHub identity is resolved before saving interactive sign-in. Reauthentication must match the original GitHub user ID.

Subscription connections share one CLIProxy process but bind to individual auth files. Each file gets a deterministic, unique model prefix. Model discovery uses that file's catalog; inference adds the prefix at the wire boundary. Missing or unusable bindings fail closed instead of falling back to the proxy's credential pool. Account sign-out removes only the bound file.

## Hosted sign-in

Update both Desktop and the Linux runtime. In Settings > Server Hosting, select **Bring my setup** to review imports or **Git** to manage repository access directly. Importing profiles never authorizes accounts. Older nodes retain their server-initiated subscription flow and do not receive Git grants.

On current nodes Desktop handles browser approval and token exchange. A temporary CLIProxy instance isolates a fresh server login from existing desktop subscriptions. Only the selected grant is handed to the paired node over certificate-pinned TLS. Copilot uses the node vault, and CLIProxy uses its own private auth directory. Neither shares a rotating grant with Desktop.

Git uses separate public device applications. To avoid asking users for an application ID, set these environment variables for **Desktop**, not the server. Never configure a client secret here.

| Host         | Desktop variable              | Registration                                                                                                                                      |
| ------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| GitHub.com   | `ROXY_GITHUB_CLIENT_ID`       | Enable device flow. OAuth apps request `repo`; for a GitHub App configure repository contents access and install it on the intended repositories. |
| GitLab.com   | `ROXY_GITLAB_CLIENT_ID`       | Non-confidential app with `read_user` and `write_repository`.                                                                                     |
| Azure DevOps | `ROXY_AZURE_DEVOPS_CLIENT_ID` | Entra public client with device flow and delegated Azure DevOps access. Specify the organization in Desktop.                                      |

Alternatively, enter the public client ID in the Git step or supply a dedicated personal access token. Use the narrowest repository permissions possible. GitLab tokens also need `read_user`. Tokens without refresh support need manual replacement. Sign-in verifies account identity, not access to every repository.

The hosted Git helper serves HTTPS credentials to processes running as the hosted service user. Treat all projects and paired devices as one trust boundary. The node encrypts Git grants with its installation vault and refreshes them on demand. Reconnect preserves identity; disconnect first to change accounts or Azure organizations. Disconnect removes the server copy, not the provider grant. Forgetting a server only removes Desktop pairing.

Connect before uploading private repositories. A standalone snapshot does not acquire ancestry or a remote retroactively. The existing Publish PR action still uses the local GitHub checkout and desktop confirmation.

## Selection

Session provider/model pairs continue to store connection IDs. An explicitly selected account that has been disconnected must not resolve to the first remaining connection. Display names do not participate in routing and renaming does not change saved selections.

## Verification

- `npm run typecheck`
- `npm run i18n`
- `npm run smoke:shared`
- `npm run smoke:i18n`
- `npm run smoke:store`
- `npm run smoke:provider-models`
- `npm run smoke:app`
- `npm run smoke:cliproxy`
- `npm run smoke:hosting` (after `npm run build`, run `npx electron out/hosting-test/hosting.cjs --ui` for the desktop flow)

The provider model test mocks HTTP and checks independent local endpoints and private API-key catalogs. Copilot tests use real credential persistence with mocked authorization, refresh, and catalog responses. CLIProxy smoke tests exercise the pinned sidecar using synthetic auth files, not paid-account inference.

For the Settings/model-picker browser fixture, start `npx vite --config test/canvas/vite.config.mjs --port 3101`, then run `npx electron test/canvas/providers.cjs`. The fixture is at `/providers.html` and uses mock accounts, never real credentials.
