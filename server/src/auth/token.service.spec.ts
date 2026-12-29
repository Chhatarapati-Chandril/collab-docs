import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { TokenService } from './token.service';

const config = {
    JWT_ACCESS_SECRET: 'unit-access-secret',
    JWT_REFRESH_SECRET: 'unit-refresh-secret',
    JWT_ACCESS_EXPIRES_IN_MINUTES: '15',
    JWT_REFRESH_TOKEN_EXPIRES_IN_DAYS: '7',
};
const payload = { sub: 'test-user', email: 'user@example.invalid' };

describe('TokenService', () => {
    const service = new TokenService(new JwtService(), new ConfigService(config));

    it('signs and verifies access tokens with the configured lifetime', () => {
        const token = service.verifyAccessToken(service.generateAccessToken(payload));
        expect(token).toMatchObject(payload);
        const decoded = token as typeof token & { iat: number; exp: number };
        expect(decoded.exp - decoded.iat).toBe(900);
    });

    it('signs refresh tokens with a separate key and a seven-day lifetime', () => {
        const refresh = service.generateRefreshToken(payload);
        const token = service.verifyRefreshToken(refresh);
        expect(token).toMatchObject(payload);
        const decoded = token as typeof token & { iat: number; exp: number };
        expect(decoded.exp - decoded.iat).toBe(604800);
        expect(() => service.verifyAccessToken(refresh)).toThrow();
        expect(() => service.verifyRefreshToken(service.generateAccessToken(payload))).toThrow();
    });

    it('issues distinct refresh JWTs within the same second', () => {
        jest.useFakeTimers({ now: new Date('2026-12-29T00:00:00Z') });
        try {
            const first = service.generateRefreshToken(payload);
            const second = service.generateRefreshToken(payload);
            expect(first).not.toEqual(second);
            expect(service.verifyRefreshToken(first)).toHaveProperty('jti');
            expect(service.verifyRefreshToken(second)).toHaveProperty('jti');
        } finally {
            jest.useRealTimers();
        }
    });

    it('rejects invalid or expired JWTs', () => {
        expect(() => service.verifyRefreshToken('not-a-jwt')).toThrow();
        const expired = new JwtService().sign(payload, {
            secret: config.JWT_ACCESS_SECRET,
            expiresIn: -1,
        });
        expect(() => service.verifyAccessToken(expired)).toThrow();
    });

    it('rejects non-positive token lifetime configuration', () => {
        expect(
            () =>
                new TokenService(
                    new JwtService(),
                    new ConfigService({ ...config, JWT_ACCESS_EXPIRES_IN_MINUTES: '0' }),
                ),
        ).toThrow();
    });
});
