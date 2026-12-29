import {
    Injectable,
    Module,
    OnApplicationShutdown,
    ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { applicationConfiguration } from '../common/application-configuration';
import { HEALTH_CONSTANTS } from '../health/health.constants';
import { HealthController } from '../health/health.controller';
import { HealthService } from '../health/health.service';
import { HealthResponse } from '../health/health.types';

/**
 * This startup module has no Prisma client, auth providers, mutation controllers,
 * gateways, scheduler or document cache. The only query is a readiness SELECT.
 * A lazy pool also lets process-only liveness succeed if the DB is unreachable.
 */
@Injectable()
export class FencedHealthService implements OnApplicationShutdown {
    private readonly pool: Pool;

    constructor(config: ConfigService) {
        const databaseUrl = config.getOrThrow<string>('DATABASE_URL');
        if (!databaseUrl) throw new Error('DATABASE_URL environment variable is missing!');
        // Match normal Prisma's node-postgres URL/TLS handling, including the
        // supplied SSL mode and pooler URL. No weakening of certificate checks.
        this.pool = new Pool({
            connectionString: databaseUrl,
            connectionTimeoutMillis: HEALTH_CONSTANTS.DATABASE_TIMEOUT_MS,
            query_timeout: HEALTH_CONSTANTS.DATABASE_TIMEOUT_MS,
            max: 1,
        });
        // Idle connection failures must not take down process-only liveness.
        this.pool.on('error', () => undefined);
    }

    async check(): Promise<HealthResponse> {
        const start = performance.now();
        const response: HealthResponse = {
            status: 'ok',
            service: HEALTH_CONSTANTS.SERVICE_NAME,
            timestamp: new Date().toISOString(),
            uptimeSeconds: Math.floor(process.uptime()),
            checks: { database: { status: 'ok' } },
        };
        try {
            await this.pool.query('SELECT 1');
            response.checks.database.latencyMs = Math.round(performance.now() - start);
            return response;
        } catch {
            response.status = 'down';
            response.checks.database = {
                status: 'down',
                latencyMs: Math.round(performance.now() - start),
                error: 'Database unavailable',
            };
            throw new ServiceUnavailableException(response);
        }
    }

    async onApplicationShutdown(): Promise<void> {
        await this.pool.end();
    }
}

@Module({
    imports: [applicationConfiguration],
    controllers: [HealthController],
    providers: [FencedHealthService, { provide: HealthService, useExisting: FencedHealthService }],
})
export class MigrationFenceModule {}
