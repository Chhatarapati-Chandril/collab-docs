# Real-time collaboration lifecycle

CollabDocs uses **Socket.IO** as its transport and **Yjs** as the document
replication model. The collaboration gateway is responsible for authenticated
session admission, room membership, message validation and relay. The
collaboration service controls the active Y.Doc, binary snapshots, dirty
revisions, checkpoint serialization and drain. Permission checks use the same
effective-role resolver as REST. No provider substitution is required for
this split.

## Admission and updates

1. Validate the handshake token and document identifier.
2. Query the effective document permission; an unauthorized request never
   hydrates an active document.
3. Pin the document during asynchronous hydration, so last-peer cleanup
   cannot evict that exact Y.Doc before the new peer is admitted.
4. Recheck current permission after hydration. A pending socket has no room
   membership, no session data and no ability to relay updates or awareness.
5. Join the room and immediately capture the current Yjs state. With the
   current synchronous in-memory adapter there is no async yield between
   join, snapshot and the initial `sync` / `session` events.
6. Re-authorize every document write. A viewer, revoked, disconnected or
   not-yet-admitted session cannot submit a write. Boolean ACK means the
   update was accepted into the active Y.Doc, **not** PostgreSQL durability.
7. Reconnect synchronizes the latest state; client replay is based on Yjs
   state vectors and idempotent operations, not a socket session ID. A
   temporary authorization failure closes the connection recoverably; a
   genuine permission denial is terminal.
8. Disconnect releases active occupancy. An aborted admission also unpins
   the document and arranges ordinary empty-room cleanup; eviction rechecks
   both pending admissions and live room occupancy after persistence.

This is intentionally a single-process architecture. A shared Socket.IO
adapter alone does not share Y.Doc state, checkpoint ownership or the
admission pin across replicas; an asynchronous/distributed adapter requires a
separate admission/replication design and verification. No Redis or new
infrastructure is introduced.

## Design references

- [Socket.IO rooms](https://socket.io/docs/v4/rooms/): server-owned membership;
  room membership ends on disconnect.
- [Socket.IO delivery guarantees](https://socket.io/docs/v4/delivery-guarantees/):
  ordered events that arrive, but default at-most-once delivery; a reconnect
  must resync missed state.
- [Yjs document updates](https://docs.yjs.dev/api/document-updates):
  commutative, associative, idempotent binary updates and state-vector diffs.
- [Hocuspocus server hooks](https://tiptap.dev/docs/hocuspocus/server/hooks):
  separates authentication, message handling and persistence lifecycle.
- [Hocuspocus persistence](https://tiptap.dev/docs/hocuspocus/guides/persistence):
  retain structural binary Yjs state rather than reconstructing from editor
  JSON. CollabDocs already follows that principle via dirty checkpoints.

## Verification

A deterministic regression delays only the final authorization boundary in a
real Nest / Socket.IO / PostgreSQL fixture. The old gateway admitted a
waiting peer into the room, acknowledged its pre-admission write, and delivered
both owner data and presence before initial sync. The corrected gateway
rejects that write, admits no room traffic before the boundary, and delivers
the latest snapshot and current downgraded role after the barrier releases.
Additional tests exercise revocation and disconnect during the same boundary,
pinning and checkpoint eviction, snapshot rehydration, and one deletion event
per peer. Existing replay, concurrent editing, permission and database-outage
tests remain mandatory. No production data or forced live outages are used.
