import { ConfigModule } from '@nestjs/config';

// Load process environment and .env consistently before selecting the startup
// module. A deployed environment variable takes precedence over .env.
export const applicationConfiguration = ConfigModule.forRoot({
    isGlobal: true,
    expandVariables: true,
});
