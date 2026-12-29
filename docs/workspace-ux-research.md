# Workspace UX research and implementation

## What we reviewed

Public product documentation and design guidelines were reviewed for their concrete
document-discovery, creation, inbox and navigation workflows. These are reference
patterns, not claims of having signed into or fully audited every product.
The objective is a faster, clearer CollabDocs workspace without cloning another
product, adding dependencies, or expanding the server API.

| Reference | Useful pattern | CollabDocs decision |
| --- | --- | --- |
| [Google Drive](https://support.google.com/drive/answer/2375114), [keyboard access](https://support.google.com/accessibility/answer/12169158) | Find files, switch layouts, navigate by keyboard | Visible search, grid/list toggle and independent actions |
| [Notion search](https://www.notion.com/help/search), [sidebar](https://www.notion.com/help/navigate-with-the-sidebar) | Search and recently used content separate from navigation | Clear workspace scope and persistent layout choice |
| [Linear inbox](https://linear.app/docs/inbox), [filters](https://linear.app/docs/filters) | Triage work, not just timestamps | Unread and needs-response filters are different |
| [Dropbox Paper](https://help.dropbox.com/view-edit/paper-faqs) | Recent and searchable docs | Recent edit order remains the default |
| [Coda](https://help.coda.io/hc/en-us/articles/39555785830029-Find-docs-in-your-workspace) | Find by title, person or date | Title/owner search and created/edited/title sorting |
| [Microsoft Word backstage](https://support.microsoft.com/en-us/office/collab-files/start-backstage-with-the-file-tab) | Create vs open existing work | Prominent New document action separate from discovery |
| [Figma file browser](https://help.figma.com/hc/en-us/articles/14381406380183-Guide-to-the-file-browser), [search](https://help.figma.com/hc/en-us/articles/4422774037271-Search-for-files-folders-and-people) | File tiles and searchable discovery | Original desktop preview tiles with concise title and edit timestamp |
| [Craft navigation](https://support.craft.do/en/introduction/navigation) | Searchable titles, recent ordering | Keep navigation simple; don't add folders without a real model |
| [Nuclino recent](https://help.nuclino.com/8a23b725-use-the-recent-view), [search](https://help.nuclino.com/c9fac7f0-use-search) | Recent edits, search | Preserve recent ordering while supporting alternative sorts |
| [Confluence navigation](https://support.atlassian.com/confluence-cloud/docs/what-is-the-new-navigation-in-confluence/), [search](https://support.atlassian.com/confluence-cloud/docs/search-for-pages-and-posts) | Create/find and contextual metadata | Header, discoverable search and explicit filters |
| [Asana inbox](https://help.asana.com/s/article/inbox) | Read status distinct from work/action | Explicit Mark as read, request status remains actionable |
| [GitHub notifications](https://docs.github.com/en/subscriptions-and-notifications/how-tos/viewing-and-triaging-notifications/managing-notifications-from-your-inbox) | All/unread/triage | View counts and meaningful filtered-empty screens |
| [ClickUp Docs Hub](https://help.clickup.com/hc/en-us/articles/14235667017495-Docs-Hub) | Title search, owner and date | Matching readable grid/list dates |
| [Slite search](https://slite.com/help/o027EztSWNJhRM/Search) | Search only accessible docs | Filter returned permission-scoped records only |
| [Slab home](https://help.slab.com/en/articles/7061771-your-slab-home-page), [search](https://help.slab.com/en/articles/3936158-searching-slab-content) | Discovery and recents | Keep default view familiar and predictable |
| [Airtable home](https://support.airtable.com/articles/6915359572-airtable-home-screen), [gallery](https://support.airtable.com/articles/6624642620-getting-started-with-airtable-gallery-views) | Layout choices and sorting | Explicit layout controls, responsive cards/table |

Additional design guidance: [WCAG 2.2 reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow),
[WCAG quick reference](https://www.w3.org/WAI/WCAG22/quickref/),
[Pause, Stop, Hide](https://www.w3.org/WAI/WCAG22/Understanding/pause-stop-hide),
[Carbon empty states](https://www.carbondesignsystem.com/building-blocks/core/patterns/empty-states),
[Carbon search](https://www.carbondesignsystem.com/building-blocks/core/patterns/search),
[Material list accessibility](https://m3.material.io/components/lists/accessibility),
[Primer empty states](https://primer.style/product/ui-patterns/empty-states).

The result deliberately keeps the existing blue Material theme, CollabDocs serif wordmark,
permission controls and document creation modes. It avoids fake document previews,
full-content search, remote results, folders, favorites or unread automation not
supported by the API. Dashboard search is a case-insensitive filter of the returned
titles and owner labels ("Me" for owned docs); the current server returns both
unpaginated, permission-scoped collections. It never searches document bodies.
Sorting operates on a new array and retains stable input order for equal keys.

## Concrete improvements

- Retain the familiar desktop title/filter/view/create toolbar, original watermark previews, and grid spacing; add a compact search/sort row, with mobile wrapping. Discoverable title/owner search, stable
  sorting, ownership filters, persisted grid/list choice and a result count.
- Native Open and Actions buttons are siblings, not nested interactive regions.
  Actions remain visible on touch and with keyboard focus; Enter on the menu does
  not navigate. Space or Enter on Open uses native button behavior.
- Desktop columns become wrapped date metadata on narrow screens. Cards deliberately show title and edited timestamp only, as requested during review; filters handle ownership and list dates retain creation time. Role-gated actions are unchanged. Error, initial-empty,
  shared-empty and filtered-empty states remain distinct; successful creation,
  permission actions and retry behavior are preserved.
- Navbar routes, account and notification count have accessible names, and theme
  selection is a regular menu with three explicit options rather than a hidden
  context menu/long press. Navbar height remains 52px; editor shell sizing is untouched.
- Notifications distinguish unread from unresolved access requests. Explicit Mark as
  read is independent of approval/denial. Pending mutations disable duplicate
  controls; server rejection remains actionable and does not silently mark read.
- Sign-in is above decorative art for narrow screens; decorative artwork is hidden
  from assistive technology and on very narrow screens. Finite animations are disabled
  under reduced-motion preference. The existing Google SDK receives an adaptive width;
  the login and maintenance lifecycle are preserved.

## Browser evidence

Actual optimized Angular E2E build, Chromium, NestJS and isolated PostgreSQL 17,
with synthetic user/document data and only external ID verification stubbed.
No production accounts, data or changes. The screenshot fixture had six owned and
two shared documents and three notifications. Before/after captures were taken at
1365×768, 390×844 and 320×720. The same fixture shape was recreated for both builds.

| Viewport / mode | Before document scroll width | After document scroll width |
| --- | ---: | ---: |
| 1365px desktop grid | 1365px | 1365px |
| 390px light grid | 959px | 390px |
| 320px dark grid | 959px | 320px |
| 390px list | not measured | 390px |
| 390px inbox | not measured | 390px |

The real browser regression visits the dashboard, sorts and searches synthetic
documents, checks keyboard menu focus and normal document opening, exercises
both themes at narrow widths, and resolves a genuine access request without
conflating read and pending state. Rendered Angular tests also verify immutable
sorting and distinct search-empty/error states, menu key isolation, and pending
mutation guards. This is targeted accessibility and responsive verification, not
a claim of blanket WCAG conformance. No dependencies or production settings changed.

The remaining editor canvas and websocket architecture work is separate.

## Mobile-only refinement after desktop review

The reviewed desktop still uses the established four-column 256px cards at
1365px. On a 390px phone the first candidate used one full-width 358px
card per row, and at 320px the New document button wrapped below the view
toggle. That meant much of the initial viewport was controls and decorative
thumbnail area rather than documents.

Additional mobile references:
[Google Drive Android layout and sort controls](https://support.google.com/drive/answer/2375177?co=GENIE.Platform%3DAndroid),
[Google Drive Android search and filters](https://support.google.com/drive/answer/2375114?co=GENIE.Platform%3DAndroid),
[Apple Files icon/list views and sorting](https://support.apple.com/guide/iphone/modify-files-and-folders-iphc61044c11/ios),
and [Apple HIG buttons](https://developer.apple.com/design/human-interface-guidelines/buttons).
These favour discoverable compact layouts while keeping search, sort, list and
grid choices, and comfortable touch targets. They are design references rather
than a claim of exact platform-native behavior.

- Use the existing creation control with a concise visible "New" label on screen
  widths up to 480px, retaining its "New document" accessible name, icon,
  menu and both creation modes. This avoids a wasted row around the view toggle.
- At 380–620px use two grid columns and compact thumbnails; at narrower widths
  retain one readable column with a shorter thumbnail. Long titles wrap fully
  at 16px rather than being clipped; the accessible Open name includes the
  complete title. The native action menu remains a 44×44 CSS px target.
- No owner labels or badges reintroduced. List view, search/sort, permissions,
  navbar, login, inbox and backend remain unchanged. No device-specific schema,
  duplicated component or template, or device detection. The mobile-only rules
  are maintained separately in `_home.mobile.scss` and `_doc-card.mobile.scss`,
  included by each component's base Sass stylesheet.

Actual synthetic Chromium evidence:

| Viewport | #52 card width | Touch refinement card width | Document scroll width |
| --- | ---: | ---: | ---: |
| 1365px desktop | 256px × 4 columns | 256px × 4 columns | 1365px |
| 390px light | 358px × 1 column | 173px × 2 columns | 390px |
| 320px dark | 288px × 1 column | 288px × 1 column, shorter preview | 320px |

The existing browser workspace journey now tests actual touch-enabled Chromium:
long titles remain fully rendered at 16px, the create/view controls share a row,
menu target dimensions are at least 44×44 CSS px, touch opens the create and action
menus without accidental navigation, and a genuine shared Viewer sees only the
permitted Make a copy action. The test failed against the pre-refinement build
(390px: first card y373, second card y715.875), then passed with the two-column
layout. It retains its original test identity and all keyboard, inbox, light/dark,
list and editor-open assertions. Desktop geometry is explicitly asserted.
Synthetic images were visually inspected at 1365px, 390px, and 320px;
no real phone hardware or production data accessed.

## Desktop polish candidate

The mobile refinement and approved 4-card desktop geometry remain intact.
A second review of real desktop renders at 1440×900 and 1024×768 identified
a concrete laptop-width issue: the title/toolbar unnecessarily wrapped at
1024px, moving the first document row down 44px. We also found a system-dark
preview inconsistency: the card stylesheet hard-coded the light texture and
only overrode it for explicit dark, while the existing global tokens already
cover both explicit and automatic dark mode.

Further references: [Linear's calmer interface refresh](https://linear.app/now/behind-the-latest-design-refresh),
[Vercel Geist typography](https://vercel.com/geist/typography) and
[color roles](https://vercel.com/geist/colors),
[Material elevation](https://m3.material.io/styles/elevation/applying-elevation),
[Primer color usage](https://primer.style/product/getting-started/foundations/color-usage/).
Their useful common principles are clear primary-vs-secondary action hierarchy,
consistent semantic color tokens and type roles, subtle surface separation,
and responsive density rather than additional decorations or features.

- Retain the CollabDocs Fraunces wordmark and title, dotted initial-letter
  preview, concise title/edited timestamp, card aspect ratio and content
  columns. Improve heading scale/explicit line height, use quiet tinted selected
  controls and keep the saturated primary color for New document; search/sort
  use coherent surface tokens.
- Desktop-only toolbar compacts at smaller laptop widths. Card/menu edges,
  shadow and optional pointer hover are restrained; reduced-motion users keep
  non-moving card behavior. Navbar height and structure remain unchanged, with
  a subtle translucent token shadow and a semantic banner landmark.
- Reuse existing global preview texture variables so system dark and explicit
  dark render identically; no new palette, JS, dependencies or fake previews.
  Mobile controls and card density remain those of the touch refinement.

Actual deterministic fixture: ten synthetic documents (three with synthetic
geometric cover images, seven with original initial/default previews), real
local API, NestJS, PostgreSQL17, optimized Angular and Chromium. Stable
document IDs and title/date fixture shape in both builds; no production data.

| Viewport | Before toolbar height | After toolbar height | Before → after first card top | Card width before/after |
| --- | ---: | ---: | ---: | ---: |
| 1440 light/dark | 65px | 65px | 241px → 241px | 256px |
| 1024 light/dark | 109px | 65px | 285px → 241px | 293.33px |

Both document scroll widths equal their respective viewports. Heading box at
1440 now has a proper 44px line-height instead of a 20px box containing
36px text. Measured selected-filter text/background contrast is 7.26:1 in
both themes. The shared navbar shadow is explicitly translucent (9%).
The same dark-preview background CSS value was verified in explicit and
system dark modes, previously 10% vs 40% white overlay respectively.
The existing real browser workspace regression fails against the old 1024px
toolbar: heading/creation control center difference 56px (expected <3px).
It passes after the fix, preserving 1365px 256px cards, exercising the
1024px list/grid and no overflow, explicit/system dark parity, plus all
existing touch/keyboard/permission flows. Angular tests and exact coverage
counters remain unchanged. This is a separate review candidate, not a
production deployment or a blanket accessibility compliance claim.
