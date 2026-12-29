import { Injectable, OnModuleInit, OnApplicationShutdown, Logger } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnApplicationShutdown {
    private readonly logger = new Logger(PrismaService.name);

    constructor(private configService: ConfigService) {
        const databaseUrl = configService.get<string>('DATABASE_URL');

        if (!databaseUrl) {
            throw new Error('DATABASE_URL environment variable is missing!');
        }

        // The adapter owns this pool and closes it on Prisma disconnect.
        const adapter = new PrismaPg({ connectionString: databaseUrl });

        super({
            adapter,
            log: ['warn', 'error'],
        });
    }

    async onModuleInit(): Promise<void> {
        await this.$connect();
        this.logger.log('Database connected');
    }

    async onApplicationShutdown(): Promise<void> {
        await this.$disconnect();
        this.logger.log('Database disconnected');
    }
}
