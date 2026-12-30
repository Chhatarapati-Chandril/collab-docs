# Browser end-to-end verification

The required `Browser end-to-end` job uses Playwright Chromium, a built Angular app with a loopback-only E2E environment, the exact backend artifact produced by the validated backend job, and a fresh PostgreSQL 17 database with all migrations. The actual Nest bootstrap, auth routes, HTTP-only refresh cookie, database, Angular router, Quill and Socket.IO are exercised. External Google ID token verification is stubbed in the test harness process, and the maintenance recovery journey fulfills the SDK script request with a local synthetic script that renders and clicks a test identity button. No external network is contacted; browser network is restricted to the two local application origins. No production auth bypass or test endpoint exists. Gemini SDK calls are replaced by a fail-closed synthetic provider fixture with a non-secret placeholder key (actual auth, document access, prompt and SSE controller remain real); Cloudinary credentials are blank. Tests use no live accounts or content.

Required workflow manifest:
- Unauthenticated navigation to a protected editor redirects to sign-in.
- Owner dashboard → blank creation → rename → actual editor typing → checkpoint → dashboard/fresh editor reopen, with scoped PostgreSQL snapshot verification.
- Two isolated browser contexts share through the UI, synchronize edits and enforce a live Editor→Viewer downgrade.
- Real normal→fenced→normal backend processes: active editor gets the maintenance modal in the same tab; fresh visitor keeps protected URL without auth/Google SDK traffic while fenced, automatically recovers to normal Google button and actual synthetic login; existing editor reconnects Live. It also validates a narrow 320px sign-in button inside the viewport and reduced-motion artwork. The harness-only loopback control restarts the actual backend, never a production runtime toggle.

- Workspace sends two synthetic AI responses through the real authorized SSE endpoint, appends once without an editor and once with two live editor tabs, checks both replicas, disables repeat append, and independently checks exact PostgreSQL checkpoint content.

- The dedicated drafting desk opens a linked document in a narrow dark viewport, groups its primary Append separately above the paired Copy/Regenerate actions at 320/390 with all targets 44px and the last reply reachable above the composer, exposes its live context with the keyboard, navigates the tool menu, retries a synthetic provider failure on the same turn and stops a later stream without altering the persisted document. A separate two-tab owner journey deletes a disposable source from the dashboard and checks that its open desk replaces the conversation with a clear terminal state.

- Workspace title/owner discovery and sorting, long-title laptop reflow, keyboard document action isolation and focus return, explicit/system theme consistency, touch-first 390px light/320px dark grid and list reflow, native Space to open, and actual notification read/pending/deny flows.

- The shared workspace foundation verifies real pointer hover/pressed contrast without geometry shift, compact visible card action inside a 44px true hit target, desktop header label/icon bounds and rendered light/dark contrast, achromatic Canvas/Surface/Ink controls and card placeholders in dark mode, the approved desktop card footprint and 52px navbar, 44px grid/list controls, rapid keyboard Escape dismissal and focus restoration on the appearance, create and list/grid card action menus, and isolation of the protected editor canvas. A deliberately early close followed by focus on the List radio reproduces the previous stale focus boundary; an actual ArrowLeft must switch back to Grid while preserving the expected focus destination.

- Profile keyboard editing preserves validation, a single visible keyboard outline without a duplicate border, saves one acknowledged identity change and restores focus; the inbox tests role/decision buttons remain reachable and share controls use acknowledged real permissions.

- An owner sharing at a 320 CSS-pixel viewport can reach labeled invitation and access controls without horizontal clipping, observes role and submit on one row plus a visibly disabled non-hovering invalid submit that activates on valid input, invite a viewer, see both real collaborators with readable avatars, change access to Editor live, and close the dialog with Escape returning focus to the trigger. The fixture checks browser-computed avatar contrast, actual layout bounds and real backend permissions. After an injected fast permission rejection, the existing role must stay unchanged and the retry control must not become enabled until its exact old MatSelect overlay has detached; the next real retry upgrades the collaborator live.
- The editor canvas switches local width modes, navigates actual heading outline, escapes the keyboard writing area, keeps toolbar and assistant usable at 320/390px, and emits no document update for view changes.
- Two authenticated editor contexts prove local undo/redo preserves remote changes and hydration is not undoable; downgrade disables undo/redo and persisted text remains correct.
- Two active editor tabs exercise a real assistant response, relative selection movement after a peer prefix insertion, and refusal to apply a stale selection after an interior edit.
- Native print preview uses real document content, generates multi-page A4 PDF in Chromium, preserves the persisted snapshot, refuses external media, retains readable inline raster images, restores focus on Escape, fits a narrow viewport, and closes on role change/revocation. The maintenance journey also verifies preview closure.
- Actual Engine.IO transport interruption: the editor remains editable offline; unacknowledged changes are retained, replay exactly once after authorized reconnection, presence returns, and persisted content is verified.

- A touch-emulated mobile browser verifies 44px primary controls, actual font/bold editing with compact/expanded toolbar, real touch scrolling and persisted text; a desktop browser scrolls using its wheel without scrolling the outer page. Short landscape/desktop/mobile assistant controls remain reachable.

- Wide desktop Chrome uses one document-action/view row at 1280/1440 CSS pixels with five actual collaborator avatars and a long title, while light/dark 1152/1024 retain the stacked fallback. Verify keyboard focus order, actual edit/checkpoint, title control and assistant behavior.

- A real notification authorization outage/reconnect restores missed durable notifications and unread state in the mounted inbox without duplicate refresh or stale-account events.
- Login reflows across desktop and touch viewports, follows system theme and reduced motion, keeps the Google button within its bounds, and suppresses duplicate authentication callbacks.
- The interactive login demonstration uses two local Yjs replicas: actual rich text edits converge, reset clears the local demo, and no document persistence or WebSocket request is made.
- The guest studio uses continuous native wheel/anchor/keyboard navigation in both full/short windows, incremental wheel deltas and stable lazy notebook geometry, actual bounded fold animation and reduced-motion handling, neutral readable surfaces in both themes, and two genuine lazy local manuscript edits converging into the editable notebook. The appearance menu supports keyboard dismissal, exclusive choices and system preference. Writing preserves selection and visible keyboard focus without rectangular pointer outlines.

- The dark workspace feature deck identity now verifies actual detailed revision cards, conservative actual gradient-stop text contrast, and local merge evidence in both appearances at 1440/1280 desktop and 390/320 narrow widths; native Enter and touch switch the exclusive details, the complete desktop chapter fits, and the notebook link opens the same real local editor. The unnumbered product guide uses native exclusive disclosures, visible keyboard focus, reduced motion, an actual sign-in return anchor and narrow-screen reflow. Guest studio palette checks verify neutral opaque dark surfaces, contrast and the official Google button dark styling; the editor canvas remains outside this palette change.

The JSON report gate rejects any missing, skipped, failed or retried scenario. The quality gate requires browser job success; installation or startup failure fails CI rather than silently skipping. Screenshots/traces/storage-state files are not uploaded (synthetic credentials/cookies are still sensitive).

For local reproduction, install the locked dependencies, build the backend, apply migrations to a **fresh loopback** database named `collabdocs_test` with `TEST_DATABASE_URL` and `DIRECT_URL` set to that URL. Then run in `client`:

```sh
npm run build:e2e
npx --no-install playwright install chromium
npm run test:e2e
```

A normal production build does not select the E2E environment. The harness rejects existing database data and never reuses an existing web server. Repeat with a new disposable database. No real deployment is tested or changed by CI.
