# Login and guest playground

The public login has two distinct entry points. **Sign in with Google** uses the existing identity service and normal authenticated workspace. **Try the editor** opens an ephemeral notebook in the page. It neither creates an account nor sends document content to a server. The normal application health and authentication checks are independent of this demo.

## What runs where

- The hero's paper fold is an original SVG rendered from 37 projected leaves. The hinged pages open once on entry. Click the sculpture, press Enter or Space while it is focused, or scrub with the native range. Each gesture ends in 920 ms and draws at most 29 poses, then stops. Direct scrubbing cancels motion. Reduced motion goes straight to the requested pose, including when the system preference changes mid-turn. No third-party artwork, graphics library or animation assets are loaded.
- The anonymous notebook loads Quill, Yjs and the binding only when explicitly activated. Both replicas live in the tab; “Try teammate edit” inserts into the second replica. It is not a simulation of a remote authenticated session. Reloading discards the draft.
- The readable preview and editable seed share the same sample content. The theme controls, Google identity button/retry and maintenance fence remain independent of the playground.

## Check the change

Run `npm run lint --prefix client` and `bash scripts/ci/frontend-tests.sh` with the locked dependencies installed. The standard browser CI uses a synthetic Google identity and local PostgreSQL. It tests anonymous-to-protected navigation, narrow/landscape sign-in geometry, keyboard access, rich-text formatting, replica merge, reset, plain-text paste and non-persistence. It does not certify a real Google account sign-in on a deployed domain.

For visual review, open `/login` at 1440×900, 390×844, 320×720 and 667×375. Check both themes. Use the range with arrow keys; enter the playground without signing in; type a line, add a teammate edit, then reload. No site account or live document is required.

## Art direction

The original composition sets one cobalt document surface against an otherwise white or graphite canvas. Its name field changes the label printed on the top sheet and the name of the actual local notebook; the document body is independent. [NestJS](https://nestjs.com/) and [Figma](https://www.figma.com/) informed the single, emphatic interactive stage. [Notion](https://www.notion.com/) informed the transition to an actual working document, and [SpaceX](https://www.spacex.com/) informed the simple viewport hierarchy. The paper geometry and copy are original. The workspace index uses native disclosures, and the hero control works with touch, a mouse or the arrow keys. There is no scroll hijacking or looping motion.

The browser gate measures twelve rendered text/background pairs and the two collaborator markers under both color schemes, and verifies the two graphite surfaces do not shift towards green.

At desktop sizes (at least 960 × 620 CSS pixels), the intro, notebook and workspace index each take at least a viewport. Native proximity snapping and smooth fragment links are enabled only when motion is allowed. Smaller or short windows use ordinary content-height flow; no scroll or wheel event is intercepted.
