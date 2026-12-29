import { ConfigService } from '@nestjs/config';
import { HashService } from './hash.service';

const service = new HashService(new ConfigService({ SALT_ROUNDS: '4' }));

describe('HashService', () => {
    it('hashes and verifies passwords without storing plaintext', async () => {
        const hash = await service.hash('test-password');
        expect(hash).not.toBe('test-password');
        await expect(service.compare('test-password', hash)).resolves.toBe(true);
        await expect(service.compare('wrong-password', hash)).resolves.toBe(false);
    });

    it('hashes full high-entropy refresh tokens deterministically', () => {
        const first = `${'a'.repeat(90)}first`;
        const second = `${'a'.repeat(90)}second`;
        expect(service.hashToken(first)).toMatch(/^[a-f0-9]{64}$/);
        expect(service.hashToken(first)).toBe(service.hashToken(first));
        expect(service.hashToken(first)).not.toBe(service.hashToken(second));
    });
});
