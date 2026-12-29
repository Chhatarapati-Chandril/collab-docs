import { NotFoundException } from '@nestjs/common';
import * as Y from 'yjs';
import { PrismaService } from '../prisma/prisma.service';
import { CollabService } from './collab.service';

describe('CollabService point-in-time copy snapshots', () => {
    const findUnique = jest.fn();
    const update = jest.fn();
    let service: CollabService;

    function text(snapshot: Uint8Array | null): string {
        const doc = new Y.Doc();
        try {
            if (snapshot) Y.applyUpdate(doc, snapshot);
            return doc.getText('body').toString();
        } finally {
            doc.destroy();
        }
    }

    beforeEach(() => {
        jest.resetAllMocks();
        findUnique.mockResolvedValue({ yjsSnapshot: null });
        update.mockResolvedValue({});
        service = new CollabService({
            document: { findUnique, update },
        } as unknown as PrismaService);
    });

    afterEach(async () => {
        await service.beforeApplicationShutdown();
    });

    it('copies active edits by value without querying or checkpointing the source', async () => {
        const active = await service.getOrCreateDoc('doc');
        active.getText('body').insert(0, 'original');
        const snapshot = await service.snapshotForCopy('doc');
        active.getText('body').insert(0, 'later ');
        expect(text(snapshot)).toBe('original');
        expect(findUnique).toHaveBeenCalledTimes(1);
        expect(update).not.toHaveBeenCalled();
    });

    it('preserves persisted bytes for cold documents and rejects deleted documents', async () => {
        const source = new Y.Doc();
        try {
            source.getText('body').insert(0, 'persisted');
            findUnique.mockResolvedValueOnce({ yjsSnapshot: Y.encodeStateAsUpdate(source) });
            expect(text(await service.snapshotForCopy('doc'))).toBe('persisted');
            expect(update).not.toHaveBeenCalled();
            findUnique.mockResolvedValueOnce(null);
            await expect(service.snapshotForCopy('missing')).rejects.toBeInstanceOf(
                NotFoundException,
            );
        } finally {
            source.destroy();
        }
    });

    it('uses the active room if hydration finished while a cold snapshot read was pending', async () => {
        let finishRead!: (row: { yjsSnapshot: null }) => void;
        findUnique.mockReturnValueOnce(
            new Promise<{ yjsSnapshot: null }>((resolve) => (finishRead = resolve)),
        );
        const pendingCopy = service.snapshotForCopy('doc');
        const doc = await service.getOrCreateDoc('doc');
        doc.getText('body').insert(0, 'hydrated and edited');
        finishRead({ yjsSnapshot: null });
        expect(text(await pendingCopy)).toBe('hydrated and edited');
        expect(update).not.toHaveBeenCalled();
    });
});
