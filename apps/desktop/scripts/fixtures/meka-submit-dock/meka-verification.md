# Meka Submit Dock Verification

Run the native chooser and the old-format card in an isolated Chromium window:

```powershell
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock --case 'default,meka-small-flat,legacy' --theme all --viewport '360x360,390x480' --engine chromium
```

The chooser cases mount the actual dock and composer. The action bridge records clicks locally without running tools. The legacy case uses a synthetic, unpartitioned cached-card shape; it verifies that the iframe still scrolls to its action, not that old cards have fixed controls.

For the separate compatibility case, supply raw HTML from the plugin's actual multi-repository confirmation renderer, with enough rows to require scrolling. The fixture passes it through the desktop sanitizer before sending it to the dock; there is no mock layout or built-in compatibility HTML.

```powershell
$env:MEKA_SUBMIT_COMPAT_HTML = 'C:\path\to\generated-multi-repository-confirmation.html'
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock --case framed --theme all --viewport '360x360,390x480' --engine chromium
```

Keep the output overview and summary to distinguish passed browser layout checks from live-host behavior, which this fixture does not cover.

## Jira confirmation

Supply raw HTML emitted by the plugin’s Jira step with at least three candidates and a long Agent analysis. Set the tail to a unique, short phrase near the end of the analysis; this checks the full text remains reachable rather than only matching a title.

```powershell
$env:MEKA_SUBMIT_JIRA_HTML = 'C:\path\to\generated-jira-confirmation.html'
$env:MEKA_SUBMIT_JIRA_ANALYSIS_TAIL = 'Unique phrase at the end of the fixture analysis'
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock --case meka-jira --theme all --viewport '900x720,390x480,360x360' --engine chromium
```

The first full candidate must already be visible and clickable, or the first two at the normal desktop height. The check records default-layout coordinates on failure, verifies that body scrolling does not shift the editor, heading or footer, then exercises the candidate and manual-input bridges without making a real Jira request.

## Reviewer selection

Supply raw HTML produced by the plugin for the same reviewer card before and after entering a unique available reviewer name or email. Include preselected reviewers, multiple available reviewers, and ideally one case at the selection limit. Repeat with HTML from the edit route to verify its save action.

```powershell
$env:MEKA_SUBMIT_REVIEWERS_HTML = 'C:\path\to\generated-reviewers.html'
$env:MEKA_SUBMIT_REVIEWERS_FILTERED_HTML = 'C:\path\to\generated-reviewers-filtered.html'
$env:MEKA_SUBMIT_REVIEWER_QUERY = 'unique@example.invalid'
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock --case meka-reviewers --theme all --viewport '900x720,390x480,360x360' --engine chromium
```

An inline search must filter the actual list. On a prompt-only host, the fixture verifies the real keyboard submission and clears through the action bridge, showing the actual plugin-generated card for each resulting state. It never synthesizes filtered rows or imprints the product styles. Search screenshots identify which path was used.

## Final package

Use the package emitter's raw HTML directory to exercise every saved step, alongside the native picker and old cache fallback. The packaged fixtures already show the post-search state for reviewers and scope; the browser check tests the real search prompt and clear dispatch without pretending that its mock action bridge reruns the plugin.

```powershell
$env:MEKA_SUBMIT_FINAL_HTML_DIR = 'C:\Workspace\cindy-meka-plugins\.review-tmp\meka-submit-html-fixtures'
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock --case 'meka-final-jira,meka-final-scope,meka-final-review-choice,meka-final-reviewers,meka-final-edit-reviewers,meka-final-confirm,meka-final-edit-menu,default,meka-small-flat,legacy' --theme all --viewport '900x720,390x480,360x360' --engine chromium
```

## Human / Agent ownership handoff

Use one synthetic run with stable card ID, an already selected file and reviewer, and an executor spy that never writes. Drive real clicks, real plugin entry and card updates; use a fake clock for timeout, not real waits. Record both the original tool result and durable status.

- **Give → read-only:** While the original submit tool is still waiting for a person, activate the card’s give-to-Agent action. The exact same card immediately shows an ownership state, stays readable after sanitizer/dock layout, and sends no choice, resume or confirmation action from mouse, Space or Enter. Trying the pre-handoff action IDs against the plugin must not change the ledger or call approval/execution.
- **Return → correct human step:** Feed the Agent’s hand-back result through the plugin with the right run, owner and revision. Verify the same card returns to the previous step with exactly the same selected file/reviewer; a proposal that requires a decision is separate from the selection. Verify title, body scrolling and composer at all three viewports and in both themes.
- **Interruption and replay:** Repeat give/return, stop/failed Agent, wait timeout, fresh renderer with persisted ledger, stale or duplicated action/revision, another task using the old call ID, and simultaneously open runs. Each case must fail closed or explicitly release as specified; a stale CTA must not be executable and a different task must never change state.
- **Actual human authorization:** Queue a message without delivery, then deliver it while a different turn is active; test proposal-only output and an explicit human approval independently. No queued text, unaccepted steer, cached card, or Agent proposal may be accepted as user selection/approval. Only a human confirmation with the exact batch and revision can reach the synthetic executor.
- **Legacy cache:** Keep the historical unpartitioned HTML as its own fallback. It remains readable; merely loading it is not evidence of an ownership handoff or automatic migration.

## Cancel and reopen

Run from the Desktop repository root. This standalone fixture bundles the real Desktop pipe, card service, sanitizer and projection in memory, dispatches through the plugin's real tool and card-action entrypoints, and uses only a synthetic task, memory KV and fake timers:

```powershell
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON apps/desktop/scripts/fixtures/meka-submit-dock/meka-cancel-reopen.mjs
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON apps/desktop/scripts/fixtures/meka-submit-dock/meka-cancel-reopen.mjs --require-prompt-reopen
```

The first invocation records the current behavior and asserts the safety invariants. The second adds the regression gate: reopen must settle (or explicitly report the recovery route) before advancing the old plugin wait budget. Stop exercises the pipe's cancellation boundary, not a real desktop window, Agent, or user's task.

The pre-fix snapshot showed: a card cancel settled the original tool, retired the old card and allocated a fresh run; the old run's late synthetic terminal card did not replace a newer dock card. Host Stop (twice) and Host timeout closed their respective host calls but left an active draft and an outstanding plugin waiter. A second submit stayed pending until fake wait-budget advancement, then resumed the same Jira step without posting a new card. The Host discarded the old call's late tool result. An already-started or unknown write remained blocked, including an attempted cancellation. No executor was called.

After the fix, keep the same observations and additionally exercise all of these at the host integration boundary:

- Same draft resume after Stop/timeout is explicit and prompt; an explicitly cancelled or restarted draft allocates a different run with fresh facts and a clickable card. Retrying an already-stopped call does not cancel another call or reopen an old action.
- A known failure before write can release the draft; an uncertain write remains fenced until verification. A genuine partial or late receipt appears once in history and cannot move the active card. Neither a late successful tool result nor a stale action counts as approval.
- A read-only handoff or stale confirmation cannot be replayed on either the old or new run. A valid explicit handback restores only its matching draft, and another task's Stop, pending text or action has no effect.

## Facts after cancellation

```powershell
node apps/desktop/scripts/fixtures/meka-submit-dock/meka-facts-reopen.mjs
```

The standalone fixture tests the checked-out package and also bundles the current source in memory, exercising the real message handler, wire result and card events. It uses fake time, an in-memory ledger, synthetic executor payloads, and no external calls. The synthetic P4 shape has an empty staged list, four unstaged workspace files, and optionally seven changelists. Both a single-layer executor envelope and a direct payload must reach the Jira card; after a human fixture chooses the issue, the scope card has four files and none checked. Tests with missing, empty, malformed and incomplete facts are separate from the Stop/timeout fixture.

Evidence reports the result code, how many files made it into the ledger, whether a card/action was produced, and facts revision after retransmission. Do not use agreement between the two local plugin entrypoints to claim which package or argument values reached the incident task.

## Final isolated cross-layer run

The checked-out package SHA-256 was `d30bf4bd34fed6e4e0d1cae882ff5fe4641dda5af52361d51f3325449cf23cc3`. Both CLI gates above passed, including `--require-prompt-reopen`; the facts gate exercised that package plus the source rebuilt in memory. Omitted `changes` can request facts; explicit empty/null/string inputs fail with `FACTS_INVALID`. Valid facts with a cancelled run ID fail with `RUN_NOT_ACTIVE`, not silent reassignment. Valid direct/wrapped four-file P4 inventories let the same fresh run reach Jira and then an unselected four-file scope. A separate mixed synthetic input still let valid Git proceed when P4 supplied an inner failure envelope; this does not identify what caused the historical incident.

- Main service + plugin source: the original wait returns `paused_for_agent`; old card HTML and old controls are rejected, an Agent suggestion remains separate from the selected reviewer, and handback with answers, a stale checkpoint, or another task fails. Explicit current handback restores the original card and reviewer using fresh actions. Revisioned cancel settles the returned waiter, and a new start gets another run. Host Stop/timeout leave the old plugin waiter but immediately expose same-run recovery; the late result is rejected. An unknown write never reopens, and no approval or executor request is dispatched. KV, ownership/transport ports and clocks are isolated substitutes, not real Desktop IPC.
- Separate Main and store tests: 69 cases passed, including consumed or stale confirmation and current-run guards. The browser does not call those Main ports.
- Chromium: final generated handoff and two-target confirm HTML passed at 360×360 in light and dark. Real sanitizer, dock and ChatInput; raw card updates and action inbox are explicit mocks. Read-only and advice panels dispatch nothing from prior button coordinates, Space or Enter. Returned cancel and fresh candidate click; the confirmation footer remains reachable when scrolling its body. No automatic return on natural Agent termination/Stop, on-disk recovery, or historical-task root cause was verified.

```powershell
$env:MEKA_SUBMIT_FINAL_HTML_DIR = 'C:\Workspace\cindy-meka-plugins\.review-tmp\meka-submit-html-fixtures'
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock --case 'meka-final-handoff,meka-final-confirm' --theme all --viewport 360x360 --engine chromium --output artifacts/ui-check/meka-handoff-final-d30bf4bd
```

Evidence: `artifacts/ui-check/meka-cancel-reopen-final-d30bf4bd.json`, `artifacts/ui-check/meka-facts-reopen-final-d30bf4bd.json`, and `artifacts/ui-check/meka-handoff-final-d30bf4bd/meka-submit-dock-bXhRPL/summary.json` plus `overview.png`.

## P4 batch approval and execution chain

Run from the Desktop repository root:

```powershell
node apps/desktop/scripts/fixtures/meka-submit-dock/meka-submit-batch-chain.mjs
```

Standalone in-process integration (about 1.3 seconds locally). This covers the boundary missing between the renderer/card fixture and the approval/executor unit tests: use the current packaged submit plugin to select one synthetic P4 file, reach the actual confirmation card, and drive its callback through the Main card dispatcher, installed-source/target eligibility functions, card sanitizer/service, approval, native-confirm slot and executor slot/pipe. Market evidence and owner state are synthetic injected records, but the real composition checks them. The window answer, Jira/reviewer/registration transport, plugin KV, and P4 executor are fakes; the P4 port adopts approval using the same real confirm slot. No Electron startup, real window, installed profiles, production maker-host authorization/setup checks, PSB or P4 requests, or actual writes.

The smallest input distinguishing the incident from a user decline is a normal `:cx` from a root manual development install: the card delivers, but a valid batch cannot obtain a native approval. The fixture verifies the current typed `MEKA_BATCH_SOURCE_UNTRUSTED` (not the incident's historical generic response), despite matching package and manifest evidence. A trusted market caller with a manual P4 target instead sees `MEKA_BATCH_TARGET_UNSUPPORTED`. Both branches show zero dialogs and dispatch zero writes; these are separate failure points and do not establish a downstream failure in the historical task.

## Declarative flow card (renderer)

The five `flow-*` cases fabricate the host `MekaFlowView` (stage, status, actions, phase) and the persisted markers, then render the real renderer components. They cover the two host states, the native scope body, the 44px locked row, the suspended tombstone and the history receipt:

```powershell
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock --case 'flow-user-html,flow-user-scope,flow-agent,flow-suspended,flow-receipt' --theme all --viewport '360x360,390x480,900x720' --engine chromium
```

`flow-user-html` checks the contracted card heights (`min(48dvh, 440px)`, short-window `calc(100dvh - 96px)`), the single body scroll region, host-rendered header/footer, the fixed role order (cancel left; then secondary → advice → back → primary; extra secondary in the more menu), hidden plugin-authored action buttons and the busy indicator. `flow-user-scope` checks that the legacy card header/footer/fourth row are gone, that flat rows show the workspace-relative path (muted directory + filename, full path in the row title), that suggested files start selected, that the local selection controls continue (including the plugin-disabled regression), and that one batch prompt carries `{scopeToken, selection, intent}`. `flow-agent`/`flow-suspended` check the 44px non-focusable status row and the paused tombstone. `flow-receipt` checks the history-only static card and that the composer dock disappeared. The fixture's `getMekaSubmitScope` and `dispatchCardAction` are mocks: plugin transport, host action validation/approval, persistence across restart, and the real submit plugin are not verified here.

## Native choices and prompt input (renderer)

The `ticket-choices`, `reviewers-choices` and `prompt-input` cases cover the first-screen feedback (Agent note stays in the body, candidates are native rows, input appears on demand in a fixed footer slot):

```powershell
node apps/desktop/scripts/ui-page/cli.mjs --page meka-submit-dock --case 'ticket-choices,reviewers-choices,prompt-input' --theme all --viewport '360x360,390x480,900x720' --engine chromium
```

`ticket-choices` checks single-mode rows (radio-style rows in the body, note above them, clicking a row only marks it locally, footer stays fixed while the body scrolls, and the role-ordered「确定」dispatches the selected row's `actionId`; a single available option is preselected by unit tests). `reviewers-choices` checks multi-mode native checkboxes, the initial selection, the footer selected count, confirm disabled at zero, and that exactly one confirmation prompt carries `{selected:[…]}` in option order without dispatching during toggling. `prompt-input` checks that the footer input slot only appears after the prompt action is clicked, the retained action row (cancel left, secondary right) is disabled while it is open, cancel closes it without dispatching, and Enter dispatches the trimmed text as `prompt`. The fixture still fakes the host dispatcher; nothing here proves plugin-side handling or host approval.


Both market-shaped variants (normal `:cx` and current `:cx:<revision>` after handoff) show one fake native confirmation, pass exactly the approved plan/arguments through the fake executor once, produce one completed receipt, and block request replay. Old original CTA, wrong sender or revision, native decline, expiry before approval completes, expiry after approval but before dispatch, and mismatched args all result in zero fake writes. The trace distinguishes approval rejection before a native dialog, dialog cancellation/expiry, and post-approval executor denial, rather than treating every denial as a user choice.
