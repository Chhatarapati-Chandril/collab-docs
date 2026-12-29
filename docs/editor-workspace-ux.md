# Editor workspace: design and engineering rationale

The editor is a **continuous rich-text surface**, not a page-layout engine. The changes are grounded in the actual Angular/Quill/Yjs implementation and observed browser behavior, not a visual clone of another product.

## Research and design decisions

| Reference (official documentation or demo) | Relevant pattern | Decision in CollabDocs |
|---|---|---|
| [Google Docs: Pages and pageless](https://support.google.com/docs/answer/11528737) | Both fixed pages and continuous writing are valid; each collaborator can choose text width in pageless mode | Offer default local paper-like and optional wide views, without claiming page breaks or changing shared content |
| [Google Docs: outline](https://support.google.com/docs/answer/6367684) | Heading-based document navigation | Outline from actual Quill heading elements, no persisted navigation metadata |
| [Microsoft Word: navigation pane](https://support.microsoft.com/en-us/word/use-the-navigation-pane-in-word) | Jump between sections without reorganizing a document | Keep outline links and editing caret separate |
| [Notion: writing and editing](https://www.notion.com/help/writing-and-editing-basics) and [style customization](https://www.notion.com/help/customize-and-style-your-content) | Typography, width and structure support readable writing | A restrained paper surface with optional wide layout and responsive reading measure |
| [Dropbox Paper: formatting](https://help.dropbox.com/view-edit/formatting) | Writing-first formatting controls | Preserve established Quill controls in clear groups; add real font-family and text-size selectors through built-in Quill formats |
| [ONLYOFFICE: navigation](https://helpcenter.onlyoffice.com/docs/userguides/document-editor/tools-and-settings/navigation) and [interface](https://helpcenter.onlyoffice.com/docs/userguides/document-editor/program-interface) | Stable workspace with headings and editing commands | Explicit outline and toolbar, no second editable surface |
| [HackMD tutorials](https://hackmd.io/c/tutorials/%2Fs%2Ffeatures) | Document structure and editor-focused workflows | Manage view state independently from shared document data |
| [CKEditor: decoupled document UI](https://ckeditor.com/docs/ckeditor5/latest/framework/deep-dive/ui/document-editor.html), [toolbar](https://ckeditor.com/docs/ckeditor5/latest/getting-started/setup/toolbar.html) | Distinct toolbar and document surface | Responsive wrapped control groups and independently scrolling document |
| [Quill: toolbar](https://quilljs.com/docs/modules/toolbar/), [API](https://quilljs.com/docs/api/), [history](https://quilljs.com/docs/modules/history) | Use the engine's existing controls, operations and history | Label generated controls, preserve Delta APIs, use user-only undo |
| [Yjs: collaborative editor](https://docs.yjs.dev/getting-started/a-collaborative-editor) and [awareness](https://docs.yjs.dev/getting-started/adding-awareness) | Quill user-only history; CRDT document and awareness are distinct | Keep one binding and one Y.Text; view preferences never write to CRDT |
| [Lexical: collaboration](https://lexical.dev/docs/collaboration/react) and [playground](https://playground.lexical.dev/) | A stable editor engine owns selection and local history | No parallel editor for viewing modes or custom DOM editing |
| [Tiptap Pages](https://tiptap.dev/docs/pages/overview) and [collaboration caveats](https://tiptap.dev/docs/pages/guides/collaboration) | True editable pagination requires compatible editor schema; unsupported nodes may be lost | No paid pagination dependency or schema conversion in this change |
| [Paged.js](https://pagedjs.org/en/documentation/4-how-paged.js-works/) and [CSS fragmentation](https://www.w3.org/TR/css-break-3/) | Pagination is a separate transformation of a presentation | A real print-preview feature must be a detached read-only render, not fake dividers inside the live editor |
| [WCAG: no keyboard trap](https://www.w3.org/WAI/WCAG22/Understanding/no-keyboard-trap) | Editors that consume Tab must have an accessible exit | Escape from the writing surface focuses the toolbar; generated toolbar controls have names |

The references represent distinct design and architecture families, not a claim of logging into every commercial editor. Multiple public documentation pages and demo descriptions were examined; actual interaction evidence comes from our isolated application. The code and lockfiles confirm **Quill 2.0.3, ngx-quill and y-quill**, not Tiptap. There are no Tiptap/ProseMirror imports in `client/src`; dependency removal is separate from this UI change and must be independently tested.

## State and correctness boundaries

- One Quill instance, one `Y.Text('content')`, one existing QuillBinding: switching layout, opening the outline or scrolling does not edit a Delta, emit a CRDT update or change a snapshot.
- History is user-only. Quill transforms local undo/redo against received remote operations rather than adding a remote edit to the local undo stack. Hydration is not a local undo action. Viewers cannot invoke editing actions.
- The local assistant captures Yjs relative positions on real user selection changes and validates the selected Delta before applying a response. Prefix edits can move a selection safely; modifications to the range, including formatting, invalidate it. A collapsed caret cannot become a replacement range. Local navigation clears the old target instead of overwriting unrelated text. This is not a per-response immutable bookmark system: the visible current selection is the intended target.
- Search/navigation and visibility are local presentation. `Live` means an admitted live session, not a promise of database durability. Existing server checkpoint and permission contracts remain unchanged.
- PDF export still uses the existing jsPDF pipeline; normalizes export width independently of local paper/wide preferences. True multipage editing, print preview, page headers/footers, tables crossing page boundaries, and a storage-engine migration are separate features, not implied by a paper-like surface.

## Browser evidence (disposable fixture)

Local Chromium 158, actual Angular + NestJS + Socket.IO + PostgreSQL 17.12; only Google identity and Gemini provider boundaries are synthetic. Public icon font was supplied locally in screenshots to avoid external requests. No production data or services.

At a 390px viewport, the original header had 463px scroll width and the formatting toolbar 774px scroll width (controls clipped). The candidate header and toolbar both fit 390px. The default desktop paper surface is 794 CSS px, following A4 proportions without simulating broken pages. An independent 320px baseline found the original assistant's right edge near 370px; the mobile regression now checks both 320 and 390px including send/close/maximize. The original editor's Tab behavior lacked a known exit; Escape now returns focus to document view controls. Actual before/after screenshots use the same synthetic text and title.

Automated journeys check heading/outline navigation, local layout changes and no outgoing document update, responsive controls, local history with concurrent clients, and assistant selection under concurrent edits. See [browser tests](../client/e2e/journeys.spec.cjs) and [local helper tests](../client/src/app/pages/editor/editor-view.spec.ts). This does not claim complete WCAG conformance, cross-browser testing, IME testing or true paginated editing. Shared share-dialog/presence accessibility, dashboard navigation, runtime/socket lifecycle and print preview have their own changes and verification.
