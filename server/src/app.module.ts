import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { UsersModule } from './users/users.module';
import { DocsModule } from './docs/docs.module';
import { CollabModule } from './collab/collab.module';
import { ShareModule } from './share/share.module';
import { NotificationsModule } from './notifications/notifications.module';
import { applicationConfiguration } from './common/application-configuration';
import { MIGRATION_FENCE_ENV, parseMigrationFence } from './migration-fence/migration-fence.config';
import { MyLoggerModule } from './my-logger/my-logger.module';
import { PrismaModule } from './prisma/prisma.module';
import { HashService } from './common/hash/hash.service';
import { DatabaseSweeperService } from './common/services/database-sweeper.service';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { APP_GUARD } from '@nestjs/core';
import { RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_TTL } from './common/constants/app.constants';
import { HealthModule } from './health/health.module';
import { AiModule } from './ai/ai.module';
import { CloudinaryModule } from './cloudinary/cloudinary.module';

@Module({
    imports: [
        applicationConfiguration,
        ThrottlerModule.forRoot([
            {
                ttl: RATE_LIMIT_TTL,
                limit: RATE_LIMIT_MAX_REQUESTS,
            },
        ]),
        HealthModule,
        MyLoggerModule,
        PrismaModule,
        AuthModule,
        UsersModule,
        DocsModule,
        CollabModule,
        ShareModule,
        NotificationsModule,
        AiModule,
        CloudinaryModule,
        ScheduleModule.forRoot(),
    ],
    controllers: [AppController],
    providers: [
        AppService,
        HashService,
        DatabaseSweeperService,
        {
            provide: APP_GUARD,
            useClass: ThrottlerGuard,
        },
    ],
})
export class AppModule {
    constructor() {
        // Defensive: never permit a writable application boot if a caller
        // bypasses the supported startup factory.
        if (parseMigrationFence(process.env[MIGRATION_FENCE_ENV])) {
            throw new Error('Writable AppModule cannot start while migration fence is enabled');
        }
    }
}
