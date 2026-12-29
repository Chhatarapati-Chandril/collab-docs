import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryService } from './cloudinary.service';
import { PrismaService } from '../prisma/prisma.service';

jest.mock('cloudinary', () => ({
    v2: { config: jest.fn(), uploader: { upload_stream: jest.fn(), destroy: jest.fn() } },
}));

describe('Cloudinary cover lifecycle boundary', () => {
    const create = jest.fn();
    const findUnique = jest.fn();
    const update = jest.fn();
    const count = jest.fn();
    const prisma = {
        coverAsset: { create, findUnique, update },
        document: { count },
    } as unknown as PrismaService;
    const config = new ConfigService({
        CLOUDINARY_CLOUD_NAME: 'fixture',
        CLOUDINARY_API_KEY: 'synthetic-key',
        CLOUDINARY_API_SECRET: 'synthetic-secret',
    });
    const file = {
        buffer: Buffer.from([1, 2]),
        mimetype: 'image/png',
        size: 2,
    } as Express.Multer.File;
    const validId = 'collabdocs/covers/00000000-0000-4000-8000-000000000000';
    const upload = cloudinary.uploader.upload_stream as unknown as jest.Mock;
    const destroy = cloudinary.uploader.destroy as unknown as jest.Mock;

    beforeEach(() => {
        jest.resetAllMocks();
    });

    it('rejects invalid uploads before provider contact or registry creation', async () => {
        const service = new CloudinaryService(config, prisma);
        await expect(
            new CloudinaryService(new ConfigService({}), prisma).uploadCover('a', file),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
            service.uploadCover('a', undefined as unknown as Express.Multer.File),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
            service.uploadCover('a', { ...file, mimetype: 'image/svg+xml' }),
        ).rejects.toBeInstanceOf(BadRequestException);
        await expect(
            service.uploadCover('a', { ...file, size: 5 * 1024 * 1024 + 1 }),
        ).rejects.toBeInstanceOf(BadRequestException);
        expect(upload).not.toHaveBeenCalled();
        expect(create).not.toHaveBeenCalled();
    });

    it('refuses to register a mismatched provider ID or compensate with unsafe deletion', async () => {
        const service = new CloudinaryService(config, prisma);
        upload.mockImplementation((_options, callback: (error: null, result: unknown) => void) => ({
            end: () => callback(null, { public_id: 'collabdocs/covers/foreign-id' }),
        }));
        await expect(service.uploadCover('uploader', file)).rejects.toBeInstanceOf(
            BadRequestException,
        );
        expect(create).not.toHaveBeenCalled();
        expect(destroy).not.toHaveBeenCalled();
    });

    it('does not call provider deletion for untrusted, live, referenced, or already deleted assets', async () => {
        const service = new CloudinaryService(config, prisma);
        await service.deleteRetiredCover('collabdocs/covers/not-server-issued');
        await service.deleteRetiredCover(null);
        expect(findUnique).not.toHaveBeenCalled();
        for (const asset of [
            null,
            { retiredAt: null },
            { retiredAt: new Date(), deletedAt: new Date() },
        ]) {
            findUnique.mockResolvedValueOnce(asset);
            await service.deleteRetiredCover(validId);
        }
        findUnique.mockResolvedValueOnce({ retiredAt: new Date(), deletedAt: null });
        count.mockResolvedValueOnce(1);
        await service.deleteRetiredCover(validId);
        expect(destroy).not.toHaveBeenCalled();
        expect(update).not.toHaveBeenCalled();
    });
});
