# Workspace design system

The authenticated workspace follows the public landing’s restrained, product-first identity. Light retains its existing cobalt action color; Dark uses near-black canvas, graphite surfaces and neutral white or gray controls, without a blue or purple background cast. Documents and work are the focal point.

## Foundation

`client/src/app/shared/styles/_workspace-ui.scss` defines the opt-in `--cd-ui-*` CSS custom properties and Sass mixins.

| Concern | Primitive |
| --- | --- |
| Page width and responsive padding | `ui.page-shell` |
| Page title and type hierarchy | `ui.page-heading` |
| Cards, lists and contained surfaces | `ui.panel` |
| Empty/error/retry state layouts | `ui.state-panel` |
| Native controls and keyboard focus | `ui.control`, `ui.focus-ring` |
| Shared enabled hover/pressed and icon-only targets | `ui.interaction-background`, `ui.icon-action` |
| Primary and secondary actions | `ui.primary-button`, `ui.quiet-button` |
| Material segmented controls and outlined fields | `ui.toggle-group`, `ui.form-field` |

Import from the shared stylesheet using the appropriate relative path and the `ui` namespace; use these primitives instead of redefining component-specific colors. Material menus, selects, autocompletes and dialogs opt into the shared overlay treatment with `cd-ui-menu`, `cd-ui-select`, `cd-ui-autocomplete`, and `cd-ui-dialog` respectively. Do not modify globally applied Angular Material styles to restyle a single page. The owned workspace action-menu buttons opt into `appStableMenuFocus` for rapid keyboard dismissal; the public open/close lifecycle makes only the closing panel inert until reopening, preventing Material’s deferred initial focus from claiming the next control. Recovery targets the exact panel and never deliberately changes Tab or outside focus.

The root tokens follow the existing `ThemeService` and use the browser color scheme for System mode. In Dark, the principal canvas, surface and raised surface are #101010, #191919 and #242424, with distinct ink, muted and rule tokens. Selection and focus are neutral and legible; a small rose signal on the guest studio distinguishes actual local coauthor edits, not online presence. The card preview tint token preserves the existing light rendering and removes color tint in Dark; user-selected cover artwork remains document content, never recolored as theme chrome. Focus rings are visible on keyboard controls and motion respects reduced-motion settings. The existing `@lucide/angular` standalone SVG components provide lightweight, locally rendered icons in the workspace; decorative icons remain hidden from screen readers, while icon-only actions keep explicit accessible names. The original stacked-page `BrandMark` serves both the guest and authenticated workspace.

## Layout boundaries

- The desktop dashboard keeps its existing grid columns, card aspect ratio, and concise title / edited date footer. One primary create action shares the page-heading row; search, ownership, sort and view form one discovery row when space permits. On phones the header remains one title/create row, search and ownership are each full width, and sort/view pair in the final row. The same DOM controls and natural focus order are used at all widths. Custom cover artwork remains intact. Blank previews use a title initial or document icon, not fictitious document content.
- The navigation header remains 52px. The editor has its own canvas and toolbar styles; do not apply workspace palette or typography across the editor.
- An icon card action retains a 44px hit target with a smaller 34px visible face on cover artwork. Native radio controls use stable label width and a selected underline, not moving checkmark space. Destructive action menu items are opt-in danger ink and separated; avatar initials use their existing contrast-safe identity color consistently. Mobile controls remain at least 44px where practical and the workspace may naturally reflow. Use native focus, menu, selection and scrolling semantics instead of intercepting the user's keyboard or wheel events.
- The inbox distinguishes unread notifications from requests that still require a decision. On narrow phones, Deny and Approve stay together below the role control. Retain the existing recovery and acknowledgement locks; marking an item read must not resolve the request.
- Profile editing aligns the name value with a visible Edit affordance and one contextual keyboard focus ring, uses an explicit native submit action; invalid or failed updates retain the draft, and cancellation or successful acknowledgement returns focus to the edit button.
- Sharing dialogs opt into workspace overlays without restyling the editor canvas. Individual role and access controls reflect acknowledged server state, stay locked through the acknowledged mutation and the actual select-overlay dismissal, and restore the previous selection on failure. This prevents the closing transparent backdrop from consuming an immediate retry while preserving the normal Material animation.

## Verification

The required Chromium journey checks actual achromatic dark surfaces on the dashboard, rendered contrast of workspace text and controls, fixed desktop card/header geometry, local SVG visibility, narrow viewport reflow, keyboard action menu dismissal, explicit and System colors, and separation from the protected editor canvas. Existing real sharing and dashboard journeys remain part of the same fail-closed pipeline.

Role selects and input typography share scoped Material overrides. The Share dialog pairs invite role and action on narrow screens, treating Done as a secondary closure action. The notification row separates read state from actual permission decisions. The drafting desk keeps the primary append action separate from paired Copy/Regenerate controls on narrow screens and indicates text-area focus at the composer surface; its real provider/authorization/Yjs semantics are unchanged. Guest controls reuse the same state mixin with local material colors.
