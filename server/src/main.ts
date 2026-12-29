import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import { randomUUID } from 'node:crypto';
import { applicationConfiguration } from './common/application-configuration';
import { installMigrationFence, isHealthNamespace } from './migration-fence/migration-fence.http';
import { MIGRATION_FENCE_ENV, parseMigrationFence } from './migration-fence/migration-fence.config';
import { MyLoggerService } from './my-logger/my-logger.service';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { ValidationPipe } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import type { Request } from 'express';
import type { CorsOptionsCallback } from '@nestjs/common/interfaces/external/cors-options.interface';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { SWAGGER_PATH } from './common/constants/app.constants';

async function bootstrap() {
    // Resolve environment before importing any feature modules. Fenced boot
    // never imports or initializes mutation services or websocket gateways.
    await applicationConfiguration;
    const migrationFence = parseMigrationFence(process.env[MIGRATION_FENCE_ENV]);
    const bootId = randomUUID();
    const rootModule = migrationFence
        ? (await import('./migration-fence/migration-fence.module.js')).MigrationFenceModule
        : (await import('./app.module.js')).AppModule;
    const isProduction = process.env.NODE_ENV === 'production';
    const logger = new MyLoggerService();

    const app = await NestFactory.create(rootModule, {
        bufferLogs: true,
        logger,
    });

    app.setGlobalPrefix('api/v1', {
        exclude: ['/'],
    });

    app.enableShutdownHooks();

    app.enableCors((req: Request, callback: CorsOptionsCallback) => {
        callback(null, {
            origin: process.env.CLIENT_URL || 'http://localhost:4200',
            credentials: true,
            methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
            // Health paths permit GET/HEAD only, and a fence rejects every
            // other preflight. Keep ordinary application CORS behavior.
            preflightContinue: migrationFence || isHealthNamespace(req.path),
            exposedHeaders: ['X-CollabDocs-Migration-Fence', 'X-CollabDocs-Boot-ID', 'Retry-After'],
        });
    });

    installMigrationFence(app, migrationFence, bootId);
    if (!migrationFence) app.use(cookieParser());

    app.useGlobalPipes(
        new ValidationPipe({
            whitelist: true,
            forbidNonWhitelisted: true,
            transform: true,
            stopAtFirstError: true,
            forbidUnknownValues: true,
            validationError: {
                target: false,
                value: false,
            },
        }),
    );

    const httpAdapterHost = app.get(HttpAdapterHost);

    app.useGlobalFilters(new AllExceptionsFilter(httpAdapterHost, logger));

    if (!migrationFence && !isProduction) {
        const config = new DocumentBuilder()
            .setTitle('CollabDocs API')
            .setDescription('The REST API documentation for the CollabDocs project')
            .setVersion('1.0')
            .addBearerAuth()
            .build();

        const document = SwaggerModule.createDocument(app, config);

        SwaggerModule.setup(SWAGGER_PATH, app, document);
    }

    const port = Number(process.env.PORT) || 3000;

    await app.listen(port);

    logger.log(
        `Application is running on port ${port}; mode=${migrationFence ? 'fenced' : 'normal'} bootId=${bootId}`,
        'Bootstrap',
    );
}

void bootstrap().catch((error: unknown) => {
    // Startup errors may include connection-string details. Do not expose
    // raw errors here; the strict flag parser's fixed message is safe.
    const invalidFence =
        error instanceof Error &&
        error.message === `${MIGRATION_FENCE_ENV} must be exactly true or false when set`;
    console.error(invalidFence ? error.message : 'CollabDocs startup failed; check configuration.');
    process.exitCode = 1;
});
