import { effectiveDocumentPermission } from '../common/constants/permission.constants';
import {
    BeforeApplicationShutdown,
    Injectable,
    Logger,
    NotFoundException,
    ServiceUnavailableException,
    UnauthorizedException,
} from '@nestjs/common';
import * as Y from 'yjs';
import { COLLAB_CONSTANTS } from '../common/constants/collab.constants';
import { Permission } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

interface ActiveDocument {
    doc: Y.Doc;
    revision: number;
    persistedRevision: number;
    checkpoint?: Promise<void>;
    timer?: NodeJS.Timeout;
}

@Injectable()
export class CollabService implements BeforeApplicationShutdown {
    private readonly logger = new Logger(CollabService.name);
    private readonly activeDocs = new Map<string, ActiveDocument>();
    private readonly loadingDocs = new Map<string, Promise<ActiveDocument>>();
    private draining = false;

    constructor(private readonly prisma: PrismaService) {}

    async getOrCreateDoc(docId: string): Promise<Y.Doc> {
        if (this.draining) throw new ServiceUnavailableException('Collaboration is shutting down');
        const existing = this.activeDocs.get(docId);
        if (existing) return existing.doc;

        let loading = this.loadingDocs.get(docId);
        if (!loading) {
            loading = this.initializeDoc(docId)
                .then((state) => {
                    this.activeDocs.set(docId, state);
                    this.startPeriodicSave(docId, state);
                    return state;
                })
                .finally(() => this.loadingDocs.delete(docId));
            this.loadingDocs.set(docId, loading);
        }
        const state = await loading;
        if (this.draining) throw new ServiceUnavailableException('Collaboration is shutting down');
        return state.doc;
    }

    private async initializeDoc(docId: string): Promise<ActiveDocument> {
        const document = await this.prisma.document.findUnique({
            where: { id: docId },
            select: { yjsSnapshot: true },
        });
        if (!document) throw new NotFoundException('Document not found');

        const doc = new Y.Doc();
        if (document.yjsSnapshot) Y.applyUpdate(doc, new Uint8Array(document.yjsSnapshot));
        const state: ActiveDocument = { doc, revision: 0, persistedRevision: 0 };
        // Track structural updates, including deletes; duplicate updates are ignored by Yjs.
        // Attach only after hydration so loading an unchanged snapshot never marks it dirty.
        doc.on('update', () => state.revision++);
        return state;
    }

    async applyUpdate(docId: string, update: Uint8Array): Promise<void> {
        while (!this.draining) {
            const doc = await this.getOrCreateDoc(docId);
            if (this.draining) break;
            // A final flush may have evicted the original instance while this caller awaited it.
            if (this.activeDocs.get(docId)?.doc !== doc) continue;
            Y.applyUpdate(doc, update);
            return;
        }
        throw new ServiceUnavailableException('Collaboration is shutting down');
    }

    /**
     * Capture a point-in-time independent snapshot for a previously authorized copy.
     * This never creates a room or forces a source checkpoint. If eviction happens
     * during the database read, that read was itself a coherent point in time.
     */
    async snapshotForCopy(docId: string): Promise<Uint8Array<ArrayBuffer> | null> {
        const active = this.activeDocs.get(docId);
        if (active) return Buffer.from(Y.encodeStateAsUpdate(active.doc));

        // The authorization lookup can predate a recent checkpoint/eviction;
        // fetch fresh persisted bytes instead of reusing the earlier document row.
        const stored = await this.prisma.document.findUnique({
            where: { id: docId },
            select: { yjsSnapshot: true },
        });
        if (!stored) throw new NotFoundException('Document not found');

        // A room can have loaded while the database read was pending. Prefer
        // its accepted updates, without retaining a reference to the mutable Y.Doc.
        const nowActive = this.activeDocs.get(docId);
        return nowActive ? Buffer.from(Y.encodeStateAsUpdate(nowActive.doc)) : stored.yjsSnapshot;
    }

    async saveSnapshot(docId: string): Promise<void> {
        const state = this.activeDocs.get(docId);
        if (!state) return;
        // Each caller must wait until at least the revision it observed has been committed.
        const target = state.revision;
        while (state.persistedRevision < target) {
            if (!state.checkpoint) {
                const revision = state.revision;
                const snapshot = Buffer.from(Y.encodeStateAsUpdate(state.doc));
                state.checkpoint = this.persistSnapshot(docId, state, revision, snapshot).finally(
                    () => (state.checkpoint = undefined),
                );
            }
            await state.checkpoint;
        }
    }

    private async persistSnapshot(
        docId: string,
        state: ActiveDocument,
        revision: number,
        snapshot: Uint8Array<ArrayBuffer>,
    ): Promise<void> {
        await this.prisma.document.update({
            where: { id: docId },
            data: { yjsSnapshot: snapshot, snapshotUpdatedAt: new Date() },
        });
        // Only mark the captured revision saved after the database confirms its write.
        // Edits received during this write remain dirty for the next checkpoint.
        state.persistedRevision = revision;
        this.logger.log(`Snapshot saved to DB for document: ${docId}`);
    }

    private startPeriodicSave(docId: string, state: ActiveDocument): void {
        if (this.draining) return;
        state.timer = setInterval(() => {
            this.saveSnapshot(docId).catch((error: unknown) => {
                this.logger.error(`Failed to save snapshot for ${docId}`, error);
            });
        }, COLLAB_CONSTANTS.SAVE_INTERVAL_MS);
    }

    async cleanupDoc(docId: string, canEvict: () => boolean = () => true): Promise<void> {
        await this.loadingDocs.get(docId);
        const state = this.activeDocs.get(docId);
        if (!state) return;

        // Wait for any earlier write and flush newer revisions before eviction. A failed write
        // rejects this attempt but leaves the live document and timer intact for recovery.
        do {
            if (state.checkpoint) await state.checkpoint;
            await this.saveSnapshot(docId);
            if (!canEvict() || this.activeDocs.get(docId) !== state) return;
        } while (state.persistedRevision < state.revision);

        // No await between final dirty and occupancy checks and destroying the instance.
        // A peer that rejoined while the database write was in flight keeps the live document.
        if (state.timer) clearInterval(state.timer);
        this.activeDocs.delete(docId);
        state.doc.destroy();
        this.logger.log(`Cleaned up memory for document: ${docId}`);
    }

    async beforeApplicationShutdown(): Promise<void> {
        this.draining = true;
        await Promise.allSettled(this.loadingDocs.values());
        for (const state of this.activeDocs.values()) {
            if (state.timer) clearInterval(state.timer);
        }
        // Prisma disconnects only in OnApplicationShutdown, after this flush completes and
        // the HTTP/WebSocket server is disposed. Fail visibly if a checkpoint cannot be saved.
        await Promise.all([...this.activeDocs.keys()].map((docId) => this.cleanupDoc(docId)));
        this.logger.log('Collaboration drain complete: all active checkpoints flushed');
    }

    async authorizeUserForDocument(
        userId: string,
        docId: string,
    ): Promise<{ role: Permission; isAnonymous: boolean }> {
        const doc = await this.prisma.document.findUnique({
            where: { id: docId },
            select: {
                ownerId: true,
                publicAccess: true,
                isAnonymous: true,
                permissions: { where: { userId }, select: { permission: true } },
            },
        });

        if (!doc) {
            throw new NotFoundException('Document not found');
        }

        const role = effectiveDocumentPermission(
            userId,
            doc.ownerId,
            doc.permissions[0]?.permission,
            doc.publicAccess,
        );

        if (!role) {
            throw new UnauthorizedException('You do not have permission to access this document');
        }

        return {
            role,
            isAnonymous: doc.isAnonymous,
        };
    }
}
