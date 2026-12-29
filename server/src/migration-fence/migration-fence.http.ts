import type { INestApplication } from '@nestjs/common';
import type { Request, Response, NextFunction } from 'express';
import type { Server } from 'node:http';
import { MIGRATION_MESSAGE, MIGRATION_RETRY_AFTER_SECONDS } from './migration-fence.config';

const healthPaths = new Set(['/api/v1/health', '/api/v1/health/live', '/api/v1/health/ready']);

export function isHealthNamespace(path: string): boolean {
    return /^\/api\/v1\/health(?:\/|$)/i.test(path);
}

// Preserve ordinary Express case/trailing-slash liveness aliases in normal
// mode only. Readiness and every fenced route require an exact path.
const normalLivenessAlias = /^\/api\/v1\/health(?:\/live)?\/?$/i;

export function installMigrationFence(
    app: INestApplication,
    fenced: boolean,
    bootId: string,
): void {
    const body = JSON.stringify({ statusCode: 503, message: MIGRATION_MESSAGE });

    // Install before body parsing, routing or guards. CORS must already be
    // configured with preflightContinue=true in fenced mode.
    app.use((req: Request, res: Response, next: NextFunction) => {
        const health =
            (req.method === 'GET' || req.method === 'HEAD') &&
            (healthPaths.has(req.path) || (!fenced && normalLivenessAlias.test(req.path)));
        if (fenced || health) {
            res.setHeader('X-CollabDocs-Migration-Fence', String(fenced));
            res.setHeader('X-CollabDocs-Boot-ID', bootId);
            res.setHeader('Cache-Control', 'no-store');
        }
        if (health || (!fenced && !isHealthNamespace(req.path))) {
            next();
            return;
        }
        if (!fenced) {
            res.status(404).json({ statusCode: 404, message: 'Not Found' });
            return;
        }
        res.setHeader('Retry-After', MIGRATION_RETRY_AFTER_SECONDS);
        res.status(503).type('application/json').send(body);
    });

    if (!fenced) return;

    // There is deliberately no Socket.IO server in this process. Reject raw
    // upgrades (and CONNECT tunneling) explicitly, before any session/auth.
    const httpServer = app.getHttpServer() as Server;
    const rejectUpgrade = (_req: unknown, socket: import('node:stream').Duplex) => {
        socket.on('error', () => undefined);
        socket.end(
            [
                'HTTP/1.1 503 Service Unavailable',
                'Connection: close',
                'Content-Type: application/json',
                'Cache-Control: no-store',
                `Retry-After: ${MIGRATION_RETRY_AFTER_SECONDS}`,
                'X-CollabDocs-Migration-Fence: true',
                `X-CollabDocs-Boot-ID: ${bootId}`,
                `Content-Length: ${Buffer.byteLength(body)}`,
                '',
                body,
            ].join('\r\n'),
        );
    };
    httpServer.on('upgrade', rejectUpgrade);
    httpServer.on('connect', rejectUpgrade);
}
