import { Injectable, computed, effect, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { Socket } from 'socket.io-client';
import { SOCKET_FACTORY } from './socket-factory';
import * as Y from 'yjs';
import { Awareness, encodeAwarenessUpdate, applyAwarenessUpdate } from 'y-protocols/awareness';
import { Auth } from './auth';
import { Maintenance } from './maintenance';
import { appLogger } from '../utils/app-logger.util';
import { Permission } from '../models/doc.model';
import { environment } from '../../../environments/environment';
import { ANONYMOUS_IDENTITIES } from '../../shared/presence-bar/anonymous-identities.constants';
import { getColorForUser } from '../../shared/utils/avatar.util';

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected';

const REMOTE_ORIGIN = 'remote';

@Injectable({ providedIn: 'root' })
export class Collab {
    private authService = inject(Auth);
    private maintenance = inject(Maintenance);
    private pausedForMaintenance = false;
    private createSocket = inject(SOCKET_FACTORY);

    private socket: Socket | null = null;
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
        effect(() => {
            if (!this.authService.accessToken && this.socket) this.disconnect();
            if (this.maintenance.active()) {
                if (this.socket && !this.pausedForMaintenance) {
                    this.pausedForMaintenance = true;
                    if (this.retryTimer) clearTimeout(this.retryTimer);
                    this.retryTimer = undefined;
                    this.roleSig.set(null);
                    this.statusSig.set('disconnected');
                    // Leave the Y.Doc, binding and pending acknowledgement set
                    // intact; disconnect only the transport and its auto-retry.
                    this.socket.disconnect();
                }
            } else if (this.pausedForMaintenance) {
                this.pausedForMaintenance = false;
                if (
                    this.socket &&
                    this.authService.accessToken &&
                    !this.accessRevokedSig() &&
                    !this.documentDeletedSig()
                ) {
                    this.statusSig.set('connecting');
                    this.socket.connect();
                }
            }
        });
    }

    connect(docId: string): Y.Doc {
        if (this.socket && this.currentDocId === docId) {
            return this.ydoc!;
        }
        this.disconnect(); // tear down any previous doc/socket/awareness first

        this.currentDocId = docId;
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
                if (this.maintenance.active()) return;
                void firstValueFrom(this.authService.socketToken$()).then(
                    (token) => {
                        if (
                            this.socket === socket &&
                            !this.maintenance.active() &&
                            !this.accessRevokedSig() &&
                            !this.documentDeletedSig()
                        ) {
                            attemptedToken = token;
                            callback({ token, docId });
                        }
                    },
                    () => {
                        if (this.socket === socket) {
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
        let retryDelay = 1000;
        let connectionEpoch = 0;
        let revision = 0;
        const pending = new Set<number>();

        const publishPending = () => this.pendingChangesSig.set(pending.size > 0);
        const sendUpdate = (update: Uint8Array, revisions: number[]) => {
            const epoch = connectionEpoch;
            socket
                .timeout(5000)
                .emit('update', update, (error: Error | null, accepted: boolean) => {
                    if (this.socket !== socket || epoch !== connectionEpoch) return;
                    if (!error && accepted === true) {
                        for (const rev of revisions) pending.delete(rev);
                        publishPending();
                        if (receivedSync && receivedSession && !pending.size) {
                            this.statusSig.set('connected');
                            this.errorMessageSig.set(null);
                        }
                    } else if (
                        pending.size &&
                        !this.accessRevokedSig() &&
                        !this.documentDeletedSig()
                    ) {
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
                this.socket !== socket ||
                this.maintenance.active() ||
                this.retryTimer ||
                this.accessRevokedSig() ||
                this.documentDeletedSig() ||
                !this.authService.accessToken
            )
                return;
            this.statusSig.set('disconnected');
            this.retryTimer = setTimeout(() => {
                this.retryTimer = undefined;
                if (
                    this.socket === socket &&
                    !this.maintenance.active() &&
                    this.authService.accessToken &&
                    !this.accessRevokedSig() &&
                    !this.documentDeletedSig()
                ) {
                    this.statusSig.set('connecting');
                    socket.connect();
                }
            }, retryDelay);
            retryDelay = Math.min(retryDelay * 2, 30000);
        };
        const finishHandshake = () => {
            if (this.maintenance.active() || !receivedSync || !receivedSession || !socket.connected)
                return;
            retryDelay = 1000;
            if (!pending.size) {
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
            connectionEpoch++;
            this.statusSig.set('connecting');
            receivedSync = false;
            receivedSession = false;
            serverVector = null;
            appLogger.success(`Socket connected — document ${this.currentDocId}`);
        });

        socket.on('disconnect', (reason: string) => {
            connectionEpoch++;
            this.statusSig.set('disconnected');
            receivedSync = false;
            receivedSession = false;
            serverVector = null;
            appLogger.warn(`Socket disconnected: ${reason}`);
            this.maintenance.checkSoon();
            if (reason !== 'io server disconnect') {
                retriedAuth = false;
                authRejected = false;
                return;
            }
            if (
                this.maintenance.active() ||
                !authRejected ||
                retriedAuth ||
                this.socket !== socket ||
                this.accessRevokedSig() ||
                this.documentDeletedSig() ||
                !this.authService.accessToken
            )
                return;
            authRejected = false;
            retriedAuth = true;
            void firstValueFrom(
                this.authService.refreshRejectedToken$(attemptedToken(), generation),
            ).then(
                () => {
                    if (
                        this.socket === socket &&
                        !this.maintenance.active() &&
                        this.authService.accessToken &&
                        !this.accessRevokedSig() &&
                        !this.documentDeletedSig()
                    )
                        socket.connect();
                },
                () => {
                    if (this.socket === socket) {
                        socket.disconnect();
                        scheduleReconnect();
                    }
                },
            );
        });

        socket.on('connect_error', (err: Error) => {
            this.statusSig.set('disconnected');
            this.maintenance.checkSoon();
            appLogger.error(`Socket connection failed: ${err.message}`);
        });

        socket.on('sync', (data: ArrayBuffer) => {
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
            Y.applyUpdate(ydoc, new Uint8Array(data), REMOTE_ORIGIN);
        });

        // Awareness already drops the peer's cursor/presence state automatically
        // (via the 'removed' array in awareness's own 'update' event below).
        // This listener is just for a clean log line — no separate presence signal needed.
        socket.on('user-left', (payload: { userId: string }) => {
            appLogger.info(`User left the document: ${payload.userId}`);
        });

        socket.on('access-unavailable', (payload: { message: string }) => {
            this.roleSig.set(null);
            this.errorMessageSig.set(payload.message);
            socket.disconnect();
            scheduleReconnect();
        });

        socket.on('access-revoked', (payload: { message: string }) => {
            this.accessRevokedSig.set(true);
            this.roleSig.set(null);
            socket.disconnect();
            this.errorMessageSig.set(payload.message);
            appLogger.error(`Access revoked: ${payload.message}`);
        });

        socket.on('document-deleted', (payload: { message: string }) => {
            this.documentDeletedSig.set(true);
            this.roleSig.set(null);
            socket.disconnect();
            this.errorMessageSig.set(payload.message);
            appLogger.error(`Document deleted: ${payload.message}`);
        });

        socket.on('error', (payload: { message: string }) => {
            this.errorMessageSig.set(payload.message);
            authRejected = payload.message === 'Invalid or expired token';
            appLogger.error(`Collab error: ${payload.message}`);
        });

        // Forward LOCAL edits to the server; skip re-broadcasting updates we just applied FROM the server
        ydoc.on('update', (update: Uint8Array, origin: unknown) => {
            if (origin === REMOTE_ORIGIN) return;
            const currentRevision = ++revision;
            pending.add(currentRevision);
            publishPending();
            if (receivedSync && receivedSession && socket.connected && this.canEdit()) {
                sendUpdate(update, [currentRevision]);
            }
        });

        socket.on('awareness-update', (data: ArrayBuffer) => {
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
                if (origin === REMOTE_ORIGIN || this.maintenance.active()) return; // don't re-broadcast remote-originated changes
                const changedClients = [...added, ...updated, ...removed];
                const update = encodeAwarenessUpdate(awareness, changedClients);
                socket.emit('awareness-update', update);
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
        if (this.retryTimer) clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
        this.pendingChangesSig.set(false);
        this.pausedForMaintenance = false;
        this.socket?.disconnect();
        this.socket = null;
        this.awareness?.destroy();
        this.awareness = null;
        this.ydoc?.destroy();
        this.ydoc = null;
        this.currentDocId = null;
        this.statusSig.set('disconnected');
        this.roleSig.set(null);
        this.isAnonymousSig.set(null);
        this.anonymousIdentityIndex = null;
    }
}
