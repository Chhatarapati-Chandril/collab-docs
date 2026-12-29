import { NotificationType, Prisma } from '@prisma/client';
import { DatabaseSweeperService } from './database-sweeper.service';
import { PrismaService } from '../../prisma/prisma.service';

describe('DatabaseSweeperService', () => {
    const now = new Date(2026, 5, 15, 12);
    const refreshDelete = jest.fn();
    const notificationDelete = jest.fn();
    const prisma = {
        refreshToken: { deleteMany: refreshDelete },
        notification: { deleteMany: notificationDelete },
    } as unknown as PrismaService;
    const service = new DatabaseSweeperService(prisma);

    beforeEach(() => {
        jest.useFakeTimers().setSystemTime(now);
        refreshDelete.mockReset().mockResolvedValue({ count: 1 });
        notificationDelete.mockReset().mockResolvedValue({ count: 1 });
    });

    afterEach(() => jest.useRealTimers());

    it('uses exclusive expiry and seven-day read-retention cutoffs while excluding pending requests', async () => {
        await service.performNightlyCleanup();
        expect(refreshDelete).toHaveBeenCalledTimes(1);
        expect(refreshDelete).toHaveBeenCalledWith({ where: { expiresAt: { lt: now } } });
        expect(notificationDelete).toHaveBeenCalledTimes(1);
        expect(notificationDelete).toHaveBeenCalledWith({
            where: {
                isRead: true,
                createdAt: { lt: new Date(2026, 5, 8, 12) },
                NOT: {
                    type: NotificationType.ACCESS_REQUEST,
                    meta: { path: ['resolvedAction'], equals: Prisma.AnyNull },
                },
            },
        });
    });

    it('rejects token deletion failure before starting notification cleanup', async () => {
        const error = new Error('database unavailable');
        refreshDelete.mockRejectedValueOnce(error);
        await expect(service.performNightlyCleanup()).rejects.toBe(error);
        expect(notificationDelete).not.toHaveBeenCalled();
    });
});
