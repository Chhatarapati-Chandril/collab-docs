import { DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Socket } from 'socket.io-client';
import { SOCKET_FACTORY } from './socket-factory';
import * as Y from 'yjs';
import {
    Awareness,
    encodeAwarenessUpdate,
    applyAwarenessUpdate,
    removeAwarenessStates,
} from 'y-protocols/awareness';
import { Auth } from './auth';
import { Maintenance } from './maintenance';
import { appLogger } from '../utils/app-logger.util';
import { Permission } from '../models/doc.model';
import { environment } from '../../../environments/environment';
import { ANONYMOUS_IDENTITIES } from '../../shared/presence-bar/anonymous-identities.constants';
import { getColorForUser } from '../../shared/utils/avatar.util';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

const REMOTE_ORIGIN = 'remote';
const INITIAL_RETRY_DELAY_MS = 1000;
const MAX_RETRY_DELAY_MS = 30000;
const UPDATE_ACK_TIMEOUT_MS = 5000;

@Injectable({ providedIn: 'root' })
export class Collab {
    private authService = inject(Auth);
    private maintenance = inject(Maintenance);
    private pausedForMaintenance = false;
    private createSocket = inject(SOCKET_FACTORY);

    private socket: Socket | null = null;
    private socketGeneration: number | null = null;
    // Auth callbacks can settle after the Engine.IO transport was replaced,
    // even when Socket.IO reuses the same namespace Socket instance.
    private authAttempt = 0;
    private ydoc: Y.Doc | null = null;
    private currentDocId: string | null = null;
    private awareness: Awareness | null = null;

    private retryTimer: ReturnType<typeof setTimeout> | undefined;
    private pendingChangesSig = signal(false);
    readonly hasPendingChanges = this.pendingChangesSig.asReadonly();

    private statusSig = signal<ConnectionStatus>('disconnected');
    private accessRevokedSig = signal(false);
    private documentDeletedSig = signal(false);
    private errorMessageSig = signal<string | null>(null);
    private roleSig = signal<Permission | null>(null);
    private isAnonymousSig = signal<boolean | null>(null);
    private anonymousIdentityIndex: number | null = null;

    readonly status = this.statusSig.asReadonly();
    readonly isConnected = computed(() => this.statusSig() === 'connected');
    readonly ready = computed(
        () =>
            this.isConnected() &&
            !this.maintenance.active() &&
            !this.accessRevokedSig() &&
            !this.documentDeletedSig(),
    );
    readonly accessRevoked = this.accessRevokedSig.asReadonly();
    readonly documentDeleted = this.documentDeletedSig.asReadonly();
    readonly errorMessage = this.errorMessageSig.asReadonly();
    readonly role = this.roleSig.asReadonly();
    readonly isAnonymous = this.isAnonymousSig.asReadonly();
    readonly canEdit = computed(
        () => !this.maintenance.active() && this.roleSig() !== 'VIEWER' && this.roleSig() !== null,
    );

    readonly getAwareness = () => this.awareness;

    constructor() {
        inject(DestroyRef).onDestroy(() => this.disconnect());
        // Track only auth and maintenance, not signals read by synchronous
        // socket teardown/reconnect callbacks.
        effect(() => {
            const token = this.authService.accessToken;
            const maintenanceActive = this.maintenance.active();
            untracked(() => {
                if (this.socket && (!token || !this.isCurrentSocket(this.socket))) {
                    this.disconnect();
                }
                if (maintenanceActive) {
                    if (this.socket && !this.pausedForMaintenance) {
                        this.pausedForMaintenance = true;
                        this.clearRetry();
                        this.authAttempt++;
                        this.roleSig.set(null);
                        this.statusSig.set('disconnected');
                        // Preserve the Y.Doc, binding and pending revisions; only
                        // disconnect the transport and its automatic retry.
                        this.socket.disconnect();
                    }
                } else if (this.pausedForMaintenance) {
                    this.pausedForMaintenance = false;
                    if (this.socket && token && this.canUseSocket(this.socket)) {
                        this.statusSig.set('connecting');
                        this.socket.connect();
                    }
                }
            });
        });
    }

    private isCurrentSocket(socket: Socket): boolean {
        return (
            this.socket === socket && this.socketGeneration === this.authService.sessionGeneration
        );
    }

    private canUseSocket(socket: Socket): boolean {
        return (
            this.isCurrentSocket(socket) &&
            !this.maintenance.active() &&
            !this.accessRevokedSig() &&
            !this.documentDeletedSig()
        );
    }

    private clearRetry(): void {
        if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
    }

    connect(docId: string): Y.Doc {
        if (this.socket && this.isCurrentSocket(this.socket) && this.currentDocId === docId) {
            return this.ydoc!;
        }
        this.disconnect(); // tear down any previous doc/socket/awareness first

        this.currentDocId = docId;
        this.socketGeneration = this.authService.sessionGeneration;
        this.ydoc = new Y.Doc();
        this.awareness = new Awareness(this.ydoc);

        this.statusSig.set('connecting');
        this.accessRevokedSig.set(false);
        this.documentDeletedSig.set(false);
        this.errorMessageSig.set(null);
        this.roleSig.set(null);
        this.isAnonymousSig.set(null);
        this.anonymousIdentityIndex = Math.floor(Math.random() * ANONYMOUS_IDENTITIES.length);

        let attemptedToken: string | null = null;
        const socket = this.createSocket(`${environment.socketUrl}/docs`, {
            autoConnect: false,
            auth: (callback) => {
                if (!this.canUseSocket(socket)) return;
                const attempt = ++this.authAttempt;
                const isLatest = () => this.canUseSocket(socket) && this.authAttempt === attempt;
                void firstValueFrom(this.authService.socketToken$()).then(
                    (token) => {
                        if (isLatest()) {
                            attemptedToken = token;
                            callback({ token, docId });
                        }
                    },
                    () => {
                        if (isLatest()) {
                            socket.disconnect();
                            retryConnection();
                        }
                    },
                );
            },
        });
        this.socket = socket;
        const retryConnection = this.registerListeners(() => attemptedToken);
        if (this.maintenance.active()) {
            this.pausedForMaintenance = true;
            this.statusSig.set('disconnected');
        } else socket.connect();
        return this.ydoc;
    }

    private registerListeners(attemptedToken: () => string | null): () => void {
        const socket = this.socket!;
        const ydoc = this.ydoc!;
        const awareness = this.awareness!;
        const generation = this.authService.sessionGeneration;
        let authRejected = false;
        let retriedAuth = false;
        let receivedSync = false;
        let receivedSession = false;
        let serverVector: Uint8Array | null = null;
        let presenceAnnounced = false;
        let retryDelay = INITIAL_RETRY_DELAY_MS;
        let connectionEpoch = 0;
        let revision = 0;
        const pending = new Set<number>();

        const isAdmitted = () =>
            this.canUseSocket(socket) &&
            receivedSync &&
            receivedSession &&
            socket.connected &&
            this.statusSig() !== 'disconnected';

        const resetHandshake = () => {
            connectionEpoch++;
            receivedSync = false;
            receivedSession = false;
            serverVector = null;
            presenceAnnounced = false;
            // Old peer cursors do not describe the current transport. Peers will
            // reannounce their latest local awareness state; document edits persist.
            const remoteClients = [...awareness.getStates().keys()].filter(
                (clientId) => clientId !== awareness.clientID,
            );
            removeAwarenessStates(awareness, remoteClients, REMOTE_ORIGIN);
        };

        // Cursor/presence is ephemeral, unlike Yjs document updates. Never
        // enqueue it in Socket.IO's offline buffer or relay another peer's timeout.
        const publishPresence = () => {
            if (!isAdmitted()) return;
            socket.volatile.emit(
                'awareness-update',
                encodeAwarenessUpdate(awareness, [awareness.clientID]),
            );
        };

        const publishPending = () => this.pendingChangesSig.set(pending.size > 0);
        const sendUpdate = (update: Uint8Array, revisions: number[]) => {
            const epoch = connectionEpoch;
            socket
                .timeout(UPDATE_ACK_TIMEOUT_MS)
                .emit('update', update, (error: Error | null, accepted: boolean) => {
                    if (!this.canUseSocket(socket) || epoch !== connectionEpoch) return;
                    if (!error && accepted === true) {
                        for (const rev of revisions) pending.delete(rev);
                        publishPending();
                        if (isAdmitted() && !pending.size) {
                            retryDelay = INITIAL_RETRY_DELAY_MS;
                            this.statusSig.set('connected');
                            this.errorMessageSig.set(null);
                        }
                    } else if (pending.size && isAdmitted()) {
                        this.errorMessageSig.set(
                            'Some changes are still held in this tab. Keep it open while reconnecting.',
                        );
                        // Lost acknowledgement may mean the update was accepted; Yjs makes replay idempotent.
                        socket.disconnect();
                        scheduleReconnect();
                    }
                });
        };
        const scheduleReconnect = () => {
            if (
                !this.canUseSocket(socket) ||
                this.retryTimer !== undefined ||
                !this.authService.accessToken
            )
                return;
            this.statusSig.set('disconnected');
            this.retryTimer = setTimeout(() => {
                this.retryTimer = undefined;
                if (this.canUseSocket(socket) && this.authService.accessToken) {
                    this.statusSig.set('connecting');
                    socket.connect();
                }
            }, retryDelay);
            retryDelay = Math.min(retryDelay * 2, MAX_RETRY_DELAY_MS);
        };
        const finishHandshake = () => {
            if (!isAdmitted()) return;
            if (!presenceAnnounced) {
                presenceAnnounced = true;
                publishPresence();
            }
            if (!pending.size) {
                retryDelay = INITIAL_RETRY_DELAY_MS;
                this.statusSig.set('connected');
                this.errorMessageSig.set(null);
                return;
            }
            if (!this.canEdit()) {
                this.statusSig.set('connected');
                this.errorMessageSig.set(
                    'Some local edits could not be accepted with your current access. Keep this tab open to recover them.',
                );
                return;
            }
            if (serverVector) {
                const update = Y.encodeStateAsUpdate(ydoc, serverVector);
                serverVector = null;
                this.statusSig.set('connecting');
                sendUpdate(update, [...pending]);
            }
        };

        socket.on('connect', () => {
            if (!this.canUseSocket(socket)) return;
            this.clearRetry();
            resetHandshake();
            this.statusSig.set('connecting');
            appLogger.success(`Socket connected — document ${this.currentDocId}`);
        });

        socket.on('disconnect', (reason: string) => {
            if (!this.isCurrentSocket(socket)) return;
            this.authAttempt++;
            resetHandshake();
            this.statusSig.set('disconnected');
            appLogger.warn(`Socket disconnected: ${reason}`);
            this.maintenance.checkSoon();
            if (reason !== 'io server disconnect') {
                retriedAuth = false;
                authRejected = false;
                return;
            }
            if (
                !this.canUseSocket(socket) ||
                !authRejected ||
                retriedAuth ||
                !this.authService.accessToken
            )
                return;
            authRejected = false;
            retriedAuth = true;
            const attempt = this.authAttempt;
            const isLatest = () => this.canUseSocket(socket) && this.authAttempt === attempt;
            void firstValueFrom(
                this.authService.refreshRejectedToken$(attemptedToken(), generation),
            ).then(
                () => {
                    if (isLatest() && this.authService.accessToken) socket.connect();
                },
                () => {
                    if (isLatest()) {
                        socket.disconnect();
                        scheduleReconnect();
                    }
                },
            );
        });

        socket.on('connect_error', (err: Error) => {
            if (!this.canUseSocket(socket)) return;
            this.statusSig.set('disconnected');
            this.maintenance.checkSoon();
            appLogger.error(`Socket connection failed: ${err.message}`);
        });

        socket.on('sync', (data: ArrayBuffer) => {
            if (!this.canUseSocket(socket)) return;
            const serverDoc = new Y.Doc();
            try {
                Y.applyUpdate(serverDoc, new Uint8Array(data));
                serverVector = Y.encodeStateVector(serverDoc);
                Y.applyUpdate(ydoc, new Uint8Array(data), REMOTE_ORIGIN);
            } finally {
                serverDoc.destroy();
            }
            receivedSync = true;
            finishHandshake();
            appLogger.success('Initial document state synced');
        });

        socket.on('session', (payload: { role: Permission; isAnonymous: boolean }) => {
            if (!this.canUseSocket(socket)) return;
            retriedAuth = false;
            authRejected = false;
            this.roleSig.set(payload.role);
            this.isAnonymousSig.set(payload.isAnonymous);
            this.updateLocalAwarenessUser(payload.isAnonymous);
            receivedSession = true;
            finishHandshake();
            appLogger.info(`Session role: ${payload.role}, isAnonymous: ${payload.isAnonymous}`);
        });

        socket.on('update', (data: ArrayBuffer) => {
            if (!this.canUseSocket(socket)) return;
            Y.applyUpdate(ydoc, new Uint8Array(data), REMOTE_ORIGIN);
        });

        // Awareness already drops the peer's cursor/presence state automatically
        // (via the 'removed' array in awareness's own 'update' event below).
        // This listener is just for a clean log line — no separate presence signal needed.
        socket.on('user-left', (payload: { userId: string }) => {
            if (!this.canUseSocket(socket)) return;
            appLogger.info(`User left the document: ${payload.userId}`);
        });

        socket.on('access-unavailable', (payload: { message: string }) => {
            if (!this.canUseSocket(socket)) return;
            this.roleSig.set(null);
            this.errorMessageSig.set(payload.message);
            socket.disconnect();
            scheduleReconnect();
        });

        socket.on('access-revoked', (payload: { message: string }) => {
            if (!this.canUseSocket(socket)) return;
            this.accessRevokedSig.set(true);
            this.roleSig.set(null);
            socket.disconnect();
            this.errorMessageSig.set(payload.message);
            appLogger.error(`Access revoked: ${payload.message}`);
        });

        socket.on('document-deleted', (payload: { message: string }) => {
            if (!this.canUseSocket(socket)) return;
            this.documentDeletedSig.set(true);
            this.roleSig.set(null);
            socket.disconnect();
            this.errorMessageSig.set(payload.message);
            appLogger.error(`Document deleted: ${payload.message}`);
        });

        socket.on('error', (payload: { message: string }) => {
            if (!this.canUseSocket(socket)) return;
            this.errorMessageSig.set(payload.message);
            authRejected = payload.message === 'Invalid or expired token';
            appLogger.error(`Collab error: ${payload.message}`);
        });

        // Forward LOCAL edits to the server; skip re-broadcasting updates we just applied FROM the server
        ydoc.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin === REMOTE_ORIGIN || !this.isCurrentSocket(socket)) return;
            const currentRevision = ++revision;
            pending.add(currentRevision);
            publishPending();
            if (isAdmitted() && this.canEdit()) {
                sendUpdate(update, [currentRevision]);
            }
        });

        socket.on('awareness-update', (data: ArrayBuffer) => {
            if (!this.canUseSocket(socket)) return;
            applyAwarenessUpdate(awareness, new Uint8Array(data), REMOTE_ORIGIN);
        });

        awareness.on(
            'update',
            (
                {
                    added,
                    updated,
                    removed,
                }: { added: number[]; updated: number[]; removed: number[] },
                origin: unknown,
            ) => {
                if (origin === REMOTE_ORIGIN) return;
                if ([...added, ...updated, ...removed].includes(awareness.clientID)) {
                    publishPresence();
                }
            },
        );
        return scheduleReconnect;
    }

    private updateLocalAwarenessUser(isAnonymous: boolean): void {
        if (!this.awareness) return;

        if (isAnonymous) {
            const idx = this.anonymousIdentityIndex ?? 0;
            const identity = ANONYMOUS_IDENTITIES[idx % ANONYMOUS_IDENTITIES.length];
            const name = `Anonymous ${identity.name}`;
            this.awareness.setLocalStateField('user', {
                name,
                avatarEmoji: identity.emoji,
                color: getColorForUser(name),
                isAnonymous: true,
            });
        } else {
            const user = this.authService.user();
            const name = user?.displayName ?? 'Anonymous';
            this.awareness.setLocalStateField('user', {
                name,
                color: getColorForUser(user?.id ?? name),
                isAnonymous: false,
            });
        }
    }

    disconnect(): void {
        this.clearRetry();
        this.authAttempt++;
        // Best-effort departure on an admitted live transport; a disconnected
        // socket must not queue the awareness tombstone for a future session.
        this.awareness?.setLocalState(null);
        const socket = this.socket;
        this.socket = null;
        this.socketGeneration = null;
        socket?.removeAllListeners();
        socket?.disconnect();
        this.pendingChangesSig.set(false);
        this.pausedForMaintenance = false;
        this.awareness = null;
        // Awareness subscribes to its Y.Doc's destruction; destroy exactly once.
        this.ydoc?.destroy();
        this.ydoc = null;
        this.currentDocId = null;
        this.statusSig.set('disconnected');
        this.roleSig.set(null);
        this.isAnonymousSig.set(null);
        this.anonymousIdentityIndex = null;
    }
}
