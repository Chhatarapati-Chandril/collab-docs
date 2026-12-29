import { Controller, Get, HttpStatus, Logger, Res } from '@nestjs/common';
import type { Response } from 'express';

import { HealthService } from './health.service';
import { HealthResponse } from './health.types';

@Controller('health')
export class HealthController {
    private readonly logger = new Logger(HealthController.name);

    constructor(private readonly healthService: HealthService) {}

    // Legacy /health is deliberately process-only too: recurring monitors must
    // not wake the database. Database readiness is explicit at /health/ready.
    @Get(['', 'live'])
    live() {
        return { status: 'ok', uptimeSeconds: Math.floor(process.uptime()) };
    }

    @Get('ready')
    async check(@Res({ passthrough: true }) res: Response): Promise<HealthResponse> {
        const startedAt = performance.now();

        const response = await this.healthService.check();

        const durationMs = Math.round(performance.now() - startedAt);

        this.logger.log(`GET /health/ready completed in ${durationMs}ms`);

        // Return the sanitized readiness checks even on failure, rather than
        // allowing the generic exception filter to discard their structure.
        if (response.status === 'down') res.status(HttpStatus.SERVICE_UNAVAILABLE);

        return response;
    }
}
