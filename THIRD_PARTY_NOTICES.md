# Source attribution

Metis is a local development fork of [Synara](https://github.com/Emanuele-web04/synara), based on commit `eaa61eded31b6755d4f30ba8eabc5d905cf817cb`. The root LICENSE retains upstream copyright notices and MIT terms. Upstream package names and protocol identifiers remain for compatibility.

The following modules are adapted directly from [T3 Code](https://github.com/pingdotgg/t3code), commit `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`:

| Local file                                        | Upstream source                                 | Adaptation                                                                                                                                                           |
| ------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| packages/shared/src/workbenchThreadSort.ts        | packages/client-runtime/src/state/threadSort.ts | Extract timestamp and stable sorting functions; local structural sort-order type; omit unused pin/reorder functions; use non-mutating toSorted for local lint policy |
| apps/web/src/components/HighlightedSearchText.tsx | apps/web/src/components/ThreadSearchMatch.tsx   | Export existing highlighter; omit unused excerpt wrapper                                                                                                             |

At the same commit, `apps/server/src/provider/Layers/ClaudeProvider.ts` and
`apps/server/src/provider/Layers/claudeUsageLimits.ts` supplied the SDK usage request
and per-model weekly limits adapted for `apps/server/src/providerUsage/providers/claude.ts`.
Metis uses its existing login checks and usage snapshots.

`packages/shared/src/workbenchRemote.ts` reuses `packages/shared/src/relayUrl.ts` and the fragment-token setter from `packages/shared/src/remote.ts` at the same T3 commit; the pairing pathname is adapted to Synara `/pair`. `scripts/workbench-remote.ts` follows the connector invocation in T3 `apps/server/src/cloud/ManagedEndpointRuntime.ts` (token in environment, `cloudflared tunnel run`); it uses Synara process boundaries and intentionally does not include T3 provisioning or its supervisor service.

The standalone mobile proposal uses Tabler icons from the installed `@tabler/icons-react` package. The icon MIT license is retained at `docs/workbench/mobile-preview/TABLER-LICENSE`. No Termany source is included.

The Metis desktop shared-service attachment reuses the existing Synara Electron window/preload and `/pair` cookie bootstrap. `apps/desktop/src/metisSharedService.ts` adapts the private-file ownership/no-follow checks from Synara `apps/server/src/externalMcp/bridge.ts` at the commit above; Windows ACL handling is intentionally not duplicated and shared attachment fails closed on Windows. T3 `apps/desktop/src/backend/DesktopBackendPool.ts` and `DesktopBackendConfiguration.ts` were reviewed as references; their multi-process backend ownership and incompatible environment registry were not copied. This attachment adds only the missing Metis launcher-state glue, not a second authentication protocol.

`apps/web/src/pairingBootstrap.ts` adapts the manual token entry, auto-submit-then-strip ordering and per-failure messages of T3 `apps/web/src/components/auth/PairingRouteSurface.tsx` at the T3 commit above. It remains a plain-DOM page ahead of the Synara app bundle and calls the existing Synara `/api/auth/bootstrap`; T3's hosted pairing, environment registry and React surface were not copied.

The Workbench overview supplies the shared sorter with its latest execution/activity timestamp, and uses the original search highlighter for titles. Source checkouts under .upstream are references only and are not bundled.

The provider usage overview extends Synara's `packages/shared/src/providerUsage.ts` and
`apps/server/src/providerUsage/providers/{codex,claude}.ts` at
`ec3b1f6ef9c2f656f26dd9711339fe1265d8cb5c`. Claude Code usage reuses the SDK probe
and process launcher from `apps/server/src/provider/Layers/{ProviderHealth,ClaudeAdapter}.ts`.

## Agent Orchestrator design reference

The delivery summary, automatic PR/CI feedback and persistent provider host changes were informed by [Agent Orchestrator](https://github.com/OrchestratorInc/agent-orchestrator), commit `e06b1a824e64ab882c041da4d58ec7c0c24cc188` (Apache-2.0). References: `backend/pkg/contract/kanban.go`, `backend/internal/lifecycle/reactions.go`, and `backend/internal/adapters/chatdriver/persistenthost`. No Go source was copied. The implementation extends the existing Synara Kanban components, GitHub/PullRequest services, orchestration receipts, `CodexAppServerManager`, event journal and shared process/JSONL boundaries. T3's provider lifecycle was reviewed at the commit above; its incompatible runtime was not transplanted. File-level provenance and adaptations are recorded in `docs/workbench/upstream.json`.

The instance controller (2026-10-14) reuses the existing Synara orchestration engine, command receipts and ChatView, plus this fork's Metis memory service. T3 `docs/internals/connection-runtime.md` and `packages/client-runtime/src/connection/registry.ts` at the T3 commit above informed the separation of instance identity and conversation lifetime; no T3 runtime code was copied. Paths and adaptations are recorded in `docs/workbench/upstream.json`.

The controller `/clear` fix reuses Synara's `apps/web/src/components/ChatView.tsx` clear-command entrypoint (reviewed at `ec3b1f6ef`) and this fork's persisted controller and navigation hook. T3's `ChatView.tsx` fresh-thread handler at the T3 commit above was also reviewed; no T3 code was copied. Only controller conversations rotate the persistent identity binding; ordinary clear behavior is retained.

The Feishu instance-controller route (2026-10-20) reuses this fork's `MetisControllerService`, Feishu transport, managed attachments, and Synara command receipts/turn projections at `2b550b726a43e4b45a302524dc88bb2ef838e0fc`. The T3 server/packages at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc` were searched for a Feishu equivalent; no implementation was found or copied.

The project-update conversation feature reuses this fork’s Synara paired transport, durable chat outbox, engine receipts, process runner and shared chat gutters at `b22e6cd7f`. The original Synara process runner was also reviewed at `eaa61eded31b6755d4f30ba8eabc5d905cf817cb`. T3 `apps/web/src/components/Sidebar.tsx` at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc` was reviewed for layout references; no T3 code was copied. Provenance is recorded in `docs/workbench/upstream.json`.

Remote chat attachments (2026-10-17) reuse this fork’s Synara attachment intake, image/file chips, managed storage quotas and cleanup at `616d313842952948cf19e67291aaca6f79689623`. T3 `apps/mobile/src/lib/attachmentUpload.ts` at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc` was reviewed for capability and lifecycle handling; no T3 source was copied. The peer adapter keeps binary chunks separate from durable commands and preserves owner/thread-scoped claims.

Remote chat presentation (2026-10-17) reuses this fork’s Synara `ChatView.tsx`, `ChatEmptyStateHero.tsx`, `TranscriptQuickComposerForm.tsx`, `ChatComposerFooter.tsx`, and model/runtime presentation helpers at `d592f1b44174997a65179dad6d9047c3da8754b8`. T3 `NoProjectsHero.tsx` and `chat/ChatComposer.tsx` at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc` were reviewed; no T3 source was copied. Shared landing and composer presentation retain the existing device-scoped transport and read-only remote settings.

The plugin catalog transport fix (2026-10-21) reuses Synara's `codexAppServerManager.ts`,
`codexAppServerTransport.ts`, and `packages/shared/src/jsonrpc-stdio.ts` (local base
`5e302f244`, upstream reviewed at `ec3b1f6ef9c2f656f26dd9711339fe1265d8cb5c`).
T3's generated `V2PluginListParams` schema at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`
was reviewed; no T3 code was copied. Dedicated metadata readers retain account scope and
use a bounded larger receive budget while chat and write budgets remain unchanged.

## T3 Code license

The Agent task management additions reuse Synara's existing Activity rows,
terminal drawer/PTY manager, orchestration command receipts, pending interaction
rules, private-file checks and lifecycle locks. Local adaptation started at
`362f8b80063dc737ce9b163af287d4a977689e7d`. T3's `Sidebar.tsx`, `Sidebar.logic.ts`,
`ThreadTerminalDrawer.tsx`, terminal `Manager.ts` and `ManagedEndpointRuntime.ts`
were inspected at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`; the actionable and
failed-state priority design is adapted to Synara's session and settlement model.
No T3 runtime/event store or Herdr source was transplanted. Source paths, targets
and adaptations are recorded in `docs/workbench/upstream.json`. Existing license
notices remain in force.

Peer task machine labels additionally reference T3 `apps/web/src/components/Sidebar.tsx`
at `6002c5c68c637de2cd2557bd6c40e46c153e39b1`; no code was copied from that revision.

MIT License

Copyright (c) 2026 T3 Tools Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

Codex history rollback compatibility (2026-10-22) adapts `readCodexHistoryMode` and
`rollbackCodexThread` from T3 `apps/server/src/provider/Layers/CodexSessionRuntime.ts`
at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`; its `CodexAdapter.ts` was also reviewed.
The Synara manager at `eaa61eded31b6755d4f30ba8eabc5d905cf817cb` remains the runtime
baseline. The port reuses Metis full-history pagination and session ownership,
validates native turn IDs before mutation, and returns the hydrated retained
prefix after an acknowledged paginated `thread/revert`. Legacy histories retain
`thread/rollback`; uncertain mutations are not retried.

## WebSocket upgrade cancellation (2026-10-24)

The pinned `@effect/platform-node` patch adapts Effect-TS/effect-smol
`packages/platform-node/src/NodeHttpServer.ts` and its distributed JavaScript
at `8881a9b606d84a6f5eb6615279138322984f5368` (MIT). It settles rejected or
aborted WebSocket acquisition, removes temporary listeners, and closes any
late successful upgrade so authenticated session leases cannot remain occupied.
Synara `SessionCredentialService.ts` / `wsRpc.ts` at
`ec3b1f6ef9c2f656f26dd9711339fe1265d8cb5c` and T3 server sources at
`f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc` were reviewed; no replacement
authentication or admission implementation was introduced. Upstream licenses
remain unchanged.

## Personal thoughts (2026-11-02)

Reviewed Synara `apps/web/src/components/chat/environment/EnvironmentNotesSection.tsx`
at `eaa61eded31b6755d4f30ba8eabc5d905cf817cb` and T3 Code
`apps/web/src/components/Sidebar.tsx` at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`.
No T3 source was copied. The new Thoughts surface reuses the existing local
Synara UI primitives, route chrome, owner RPC authorization, private atomic
writes and Metis Gateway lifecycle (local base `5a88e4ceb954aedd3c2ad2084bbbc367e64186da`).
Personal journal storage and tools are separate from the long-term memory index.
Existing upstream MIT notices remain applicable.

## Agent Router (2026-11-05)

Extends local Synara-derived text generation, task control, orchestration and atomic
write modules at Metis commit `5a88e4ceb954aedd3c2ad2084bbbc367e64186da`. Reviewed
T3 Code `apps/server/src/textGeneration/CodexTextGeneration.ts` and
`apps/server/src/orchestration/decider.ts` at
`f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`; no T3 code copied. Existing licenses
remain applicable. Adds `smol-toml` (BSD-3-Clause) for allowlisting provider/auth TOML
configuration in the Router's isolated Codex home. See
[Router design](docs/workbench/agent-router.md) and
[upstream provenance](docs/workbench/upstream.json).

The independent-worker extension additionally reuses the local gateway creation
coordinator, operation repository, startup compensation, completion outbox,
GitCore worktree boundary and Metis controller patterns at
`6915116b42d0be3b2231139624bf6671ef47c6df`. Frontend changes reuse
`ChatMarkdown.tsx`'s Thought navigation link, `useChatTurnSubmission.ts`,
`useChatTurnExecution.ts` and the `ChatView.browser.tsx` websocket harness. Reviewed
T3 Code `apps/web/src/components/ChatView.tsx` at the pinned revision above as an
additional design reference; no T3 source copied and no new license introduced.

The Router Feishu integration (2026-11-05) reuses the local bridge allowlist,
transport, controller and account alias resolver from `c5a1669d0`, and extracts
the existing websocket Router runtime for both ingress paths. T3 has no equivalent
Feishu transport (reviewed commit above); no additional upstream source copied.

Router task association reuses the local Router inbox/receipts and Feishu delivery
records at `43c55e493`, plus the SDK normalized `replyToMessageId` and send result
message IDs. T3 orchestration at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`
was reviewed; no task-association implementation was copied.

Native-steer result binding (2026-11-05) extends the existing
`ProviderCommandReactor.ts` and `decider.ts` bind-turn command at local commit
`74be62f6e`. Reviewed Synara `ProviderCommandReactor.ts` at
`ec3b1f6ef9c2f656f26dd9711339fe1265d8cb5c` and T3 orchestration at
`f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`; no additional upstream source copied.

Router conversational presentation (2026-11-05) extends the local isolated
`routeMessage` channel, dispatch receipts, completion outbox and Feishu delivery
records at `f001715c7`. Reviewed Synara's text-generation service at
`eaa61eded31b6755d4f30ba8eabc5d905cf817cb` and T3's
`apps/server/src/textGeneration/TextGenerationPrompts.ts` at
`f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`. No additional upstream code copied;
existing licenses and provider execution boundaries remain intact.

Feishu outbound delivery reuses the existing Synara-derived gateway, Feishu configuration/SDK and atomic receipt writer at local base `28ec2a8a130c30d9e5778e9b45304b2556c845d0`. The T3 apps/packages at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc` have no Feishu equivalent. No additional upstream code was copied; source paths and adaptations are recorded in `docs/workbench/upstream.json`.

### Composer drawing board (2026-11-08)

Reviewed Synara `eaa61eded31b6755d4f30ba8eabc5d905cf817cb`
(`apps/web/src/components/ui/dialog.tsx`, `apps/web/src/components/ChatView.tsx`)
and T3 Code `71c2d3a302092b94511eb7e6ab4e6844a66dbf22`
(`apps/web/src/components/chat/ChatComposer.tsx`, `apps/web/src/components/ui/dialog.tsx`).
Neither inspected component tree provided a reusable drawing board. The original
Canvas 2D editor reuses local Synara dialog, button, input, icons and image intake;
no T3 source was copied and no new third-party dependency was added.

The file-preview change highlights (2026-11-25) extend Synara `apps/web/src/components/WorkspaceFilePreview.tsx`, `apps/web/src/lib/editorGutterDiff.ts`, `apps/web/src/components/DiffPanelChangeNavigation.tsx`, and `apps/server/src/git/Layers/GitCore.ts`, reviewed at `ec3b1f6ef9c2f656f26dd9711339fe1265d8cb5c`. Existing single-file Git queries, preview grants, file watchers and theme tokens are reused for full-row highlights and sibling-worktree references. Source/Diff switching reuses `apps/web/src/components/chat/FileDiffView.tsx`; scrollbar-adjacent markers extract the button renderer from `apps/web/src/components/DiffPanelChangeMarkers.tsx` into `ChangeOverviewRuler`, with source-line and rendered-diff block positioning added for the file preview. T3 `apps/web/src/components/files/ReadOnlySourcePreview.tsx` and `FilePreviewPanel.tsx` at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc` were reviewed; no corresponding overview ruler was found and no T3 source was copied.

File-source search shares the Synara transcript find controls and matching logic from `apps/web/src/components/chat/ThreadFindBar.tsx` and `threadFind.logic.ts` at `ec3b1f6ef9c2f656f26dd9711339fe1265d8cb5c`. The file preview paints matches using the CSS Custom Highlight API. T3 Code’s `apps/web/src/components/files/FilePreviewPanel.tsx` and `apps/web/src/components/chat/AssistantCitationSource.tsx` were reviewed at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`.

The dock file-tree divider adapts T3 Code’s `apps/web/src/hooks/useResizeDrag.ts` and the hit area in `apps/web/src/components/preview/RightPanelResizeHandle.tsx` at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`. It extends Synara’s `apps/web/src/components/chat/DockExplorerPane.tsx` with the keyboard and reset behavior from `apps/web/src/components/EditorWorkspaceView.tsx` at `ec3b1f6ef9c2f656f26dd9711339fe1265d8cb5c`.

## Project removal and SQLite execution

Metis adapts the ordered removal of threads and their project from T3 Code's `apps/server/src/orchestration/decider.ts` at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc`. It requires the confirmed list of threads to match the current project. The changes build on Synara's `apps/web/src/hooks/useSidebarThreadActions.ts`, `apps/server/src/profileStatsArchive.ts` and `apps/server/src/persistence/NodeSqliteClient.ts` reviewed at `ec3b1f6ef9c2f656f26dd9711339fe1265d8cb5c`. Metis retains one SQLite connection, adds indexed lookups for legacy payloads and runs file-backed Node queries in a worker.

## Long voice notes

Long voice notes (2026-12-23) extend the existing recorder and composer at local base
`db2574fe7d2a48575a44518403b59cf0ac022a3c`, reusing `voiceRecorderEncoding.ts`,
`indexedDb.ts`, `browserDownload.ts` and the existing recorder controls.
The pinned Synara recorder at `ec3b1f6ef9c2f656f26dd9711339fe1265d8cb5c`
was read remotely and matches the existing capture baseline. The configured T3
checkout and Git object are absent locally; its remote tree request timed out.
No additional third-party implementation or dependency was imported. Source paths
and adaptations are recorded in `docs/workbench/upstream.json`.

The local ticket workflow extends the Synara Kanban board, chat, sidebar and provider adapters reviewed at `ec3b1f6ef9c2f656f26dd9711339fe1265d8cb5c`. The T3 Code sidebar and chat at `f5ef0ddb90a8c36584e181b1913e7b8a5df30ffc` were checked for an equivalent. Ticket column headers adapt the text alignment from T3 Code’s `WorkspaceBreadcrumb.tsx` at that revision. No T3 runtime was copied. Source paths and adaptations are recorded under `localTickets` in `docs/workbench/upstream.json`.

Chat ticket drafts reuse Synara’s `apps/server/src/agentGateway/Layers/AgentGateway.ts` and `apps/web/src/components/chat/ComposerColumnFrame.tsx` and adapt the durable activity pattern in `apps/server/src/automation/proposalActivity.ts` at the same Synara revision. We reviewed T3 Code’s `apps/web/src/components/chat/ProposedPlanCard.tsx` at the revision above for confirmation behavior. The existing Metis ticket dialog handles owner approval.
