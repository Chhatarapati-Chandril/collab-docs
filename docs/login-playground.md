# Guest writing studio

The sign-in page has three paths. **Sign in with Google** enters the real authenticated workspace. **Merge two edits** demonstrates two independent edits in one local document. **Try the editor** gives the visitor a real editable notebook without an account. Nothing typed in either guest interaction is sent to the backend or persisted. The application's ordinary health and authentication checks are independent.

## One document, two replicas

Quill, Yjs and the binding load on first editing intent, not on first paint. The notebook owns two in-memory Yjs documents, initially seeded with the same sample text. The hero's collaboration action pauses their local transport, makes different insertions from the same base state on each replica, exchanges their incremental state-vector updates, and reports success only if both replicas agree. The notebook below is attached to that same document, not a recording or second mock-up. If the visitor has removed the source sentence, the action preserves their writing and suggests a reset instead of replacing it.

The notebook accepts regular rich-text edits, plain-text paste, formatting, a second local coauthor action and a reset. The notebook title can be changed in its header. Reload discards all guest text. The production sign-in, retry, responsive button sizing and maintenance fence are independent of the local demo.

## Layout and motion

On a roomy desktop viewport (at least 960 × 620 CSS pixels), each chapter takes at least a screen. Fragment links scroll smoothly to full-height chapters; wheel, trackpad and touch gestures remain continuous and can stop anywhere. No scroll snapping or wheel handler competes with native momentum. The preview and active notebook reserve the same writing area so lazy activation does not shift the next chapter. Narrow or short screens use normal document flow. Reduced motion disables smooth scrolling. The shared appearance menu remains reachable while scrolling. Angular Material supplies keyboard navigation and focus restoration, and the menu marks the chosen Light, Dark or System mode. The workspace disclosures use native exclusive details and progressive, reduced-motion-aware expansion.

The desktop stage centers two independently rendered manuscript sheets in one continuous field. Its margin notes follow the two actual proposed insertions rather than a simulated online presence. Their live typography, text input, keyboard focus and finite transforms remain ordinary browser content; the paper artwork contains no baked-in product copy. Edit the underlined word in the left draft and merge. The mobile toolbar exposes the same input at a comfortable tap target. Use the labeled fold button or arrow keys on its range to change the spread. The paper itself is selectable content, not a focusable overlay. The open notebook indicates writing focus in its narrow margin, keeping the caret and selection without a rectangular focus border. A gesture ends in 920 ms with at most 29 sampled poses. Direct scrubbing interrupts the movement. Reduced motion goes directly to the target pose, even when the system preference changes mid-turn.

## Verify

Run `npm run lint --prefix client`, then the repository's [CI guide](ci.md). Chromium checks both themes and narrow windows, sign-in fixtures and retries, native wheel/keyboard/anchor navigation, measured contrast, finite and reduced motion, rich-text formatting and local merges. It also checks that new editing modules are loaded on demand and that the hero's merged text reaches the real notebook without an API or socket request. Synthetic identities in these automated checks are not evidence of a real Google OAuth session.
