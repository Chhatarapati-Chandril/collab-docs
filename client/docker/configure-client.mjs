// This file runs inside the local development container only. Never inject
// server secrets into the browser bundle; Google OAuth client IDs are public.
import { writeFileSync } from 'node:fs';

const clientId = (process.env.DOCKER_GOOGLE_CLIENT_ID ?? '').trim();
if (clientId && !/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
    throw new Error('DOCKER_GOOGLE_CLIENT_ID must be a Google OAuth web client ID');
}
const environment = {
    production: false,
    apiUrl: '/api/v1',
    socketUrl: 'http://localhost:3000',
    GOOGLE_CLIENT_ID: clientId,
};
writeFileSync(
    new URL('../src/environments/environment.docker.ts', import.meta.url),
    'export const environment = ' + JSON.stringify(environment, null, 4) + ';\n',
);
