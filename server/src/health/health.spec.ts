import { Logger } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

describe('Health controller and database probe contract', () => {
    const query = jest.fn();
    const setStatus = jest.fn();
    const prisma = { $queryRaw: query } as unknown as PrismaService;
    const response = { status: setStatus } as unknown as Response;
    const controller = new HealthController(new HealthService(prisma));

    beforeEach(() => {
        query.mockReset().mockResolvedValue([{ '?column?': 1 }]);
        setStatus.mockReset();
        jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
        jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    });

    afterEach(() => jest.restoreAllMocks());

    it('returns process status without a database probe or database attestation', () => {
        for (let i = 0; i < 5; i++) {
            expect(controller.live()).toEqual({
                status: 'ok',
                uptimeSeconds: expect.any(Number),
            });
        }
        expect(query).not.toHaveBeenCalled();
    });

    it('checks the database only for readiness using a fixed SELECT and returns the ready shape', async () => {
        const ready = await controller.check(response);
        expect(query).toHaveBeenCalledTimes(1);
        expect(query).toHaveBeenCalledWith(expect.arrayContaining(['SELECT 1']));
        expect(ready).toEqual({
            status: 'ok',
            service: 'collab-docs-api',
            timestamp: expect.any(String),
            uptimeSeconds: expect.any(Number),
            checks: { database: { status: 'ok', latencyMs: expect.any(Number) } },
        });
        expect(setStatus).not.toHaveBeenCalled();
    });

    it.each([
        { kind: 'Error object', failure: new Error('synthetic connection detail') },
        { kind: 'non-Error rejection', failure: 'synthetic raw failure' },
    ])(
        'returns sanitized structured down checks with 503 without changing liveness ($kind)',
        async ({ failure }) => {
            query.mockRejectedValueOnce(failure);
            const down = await controller.check(response);
            expect(setStatus).toHaveBeenCalledWith(503);
            expect(down).toEqual({
                status: 'down',
                service: 'collab-docs-api',
                timestamp: expect.any(String),
                uptimeSeconds: expect.any(Number),
                checks: {
                    database: {
                        status: 'down',
                        latencyMs: expect.any(Number),
                        error: 'Database unavailable',
                    },
                },
            });
            expect(JSON.stringify(down)).not.toContain('synthetic');
            expect(controller.live().status).toBe('ok');
            expect(query).toHaveBeenCalledTimes(1);
        },
    );
});
