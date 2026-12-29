import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { v2 as cloudinary, UploadApiResponse } from 'cloudinary';
import { PrismaService } from '../prisma/prisma.service';
import 'multer';

export interface CloudinaryUploadResult {
    url: string;
    secureUrl: string;
    publicId: string;
    width: number;
    height: number;
    format: string;
}

@Injectable()
export class CloudinaryService {
    private readonly logger = new Logger(CloudinaryService.name);
    private isConfigured = false;

    constructor(
        private readonly configService: ConfigService,
        private readonly prisma: PrismaService,
    ) {
        const cloudName = this.configService.get<string>('CLOUDINARY_CLOUD_NAME');
        const apiKey = this.configService.get<string>('CLOUDINARY_API_KEY');
        const apiSecret = this.configService.get<string>('CLOUDINARY_API_SECRET');

        if (cloudName && apiKey && apiSecret) {
            cloudinary.config({
                cloud_name: cloudName,
                api_key: apiKey,
                api_secret: apiSecret,
                secure: true,
            });
            this.isConfigured = true;
            this.logger.log(`Cloudinary configured successfully for cloud: ${cloudName}`);
        } else {
            this.logger.warn('Cloudinary credentials missing from configuration.');
        }
    }

    /**
     * Upload an image buffer to Cloudinary under folder `collabdocs/covers/`
     * Enforces 16:9 responsive optimizations, max 5MB, and allowed image MIME types.
     */
    async uploadCover(userId: string, file: Express.Multer.File): Promise<CloudinaryUploadResult> {
        if (!this.isConfigured) {
            throw new BadRequestException('Cloudinary service is not configured');
        }

        if (!file || !file.buffer) {
            throw new BadRequestException('No image file provided');
        }

        const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
        if (!allowedMimeTypes.includes(file.mimetype)) {
            throw new BadRequestException(
                `Unsupported image format (${file.mimetype}). Supported formats: JPEG, PNG, WebP.`,
            );
        }

        const maxSizeBytes = 5 * 1024 * 1024; // 5 MB
        if (file.size > maxSizeBytes) {
            throw new BadRequestException('Image exceeds the maximum upload limit of 5 MB');
        }

        const publicId = `collabdocs/covers/${randomUUID()}`;
        const uploaded = await new Promise<CloudinaryUploadResult>((resolve, reject) => {
            const uploadStream = cloudinary.uploader.upload_stream(
                {
                    public_id: publicId,
                    overwrite: false,
                    resource_type: 'image',
                    allowed_formats: ['jpg', 'jpeg', 'png', 'webp'],
                    transformation: [
                        { width: 1600, height: 900, crop: 'limit' },
                        { quality: 'auto', fetch_format: 'auto' },
                    ],
                },
                (error, result: UploadApiResponse | undefined) => {
                    if (error || !result || result.public_id !== publicId) {
                        this.logger.error('Failed to upload image to Cloudinary', error);
                        return reject(
                            new BadRequestException('Failed to upload image to Cloudinary'),
                        );
                    }

                    resolve({
                        url: result.url,
                        secureUrl: result.secure_url,
                        publicId: result.public_id,
                        width: result.width,
                        height: result.height,
                        format: result.format,
                    });
                },
            );

            uploadStream.end(file.buffer);
        });
        // Only IDs issued by a successful server upload enter the trusted registry.
        // If this DB write fails, leave the unattached asset rather than risking an unsafe deletion.
        await this.prisma.coverAsset.create({
            data: { publicId, ownerId: userId, secureUrl: uploaded.secureUrl },
        });
        return uploaded;
    }

    /** Lock registry rows in a stable order before changing document references. */
    async lockAssets(tx: Prisma.TransactionClient, ids: (string | null | undefined)[]) {
        for (const publicId of [...new Set(ids.filter((id): id is string => !!id))].sort()) {
            await tx.$queryRaw`SELECT "publicId" FROM cover_assets WHERE "publicId" = ${publicId} FOR UPDATE`;
        }
    }

    /** Retire atomically with detaching the last reference; retired IDs cannot be attached again. */
    async retireUnused(
        tx: Prisma.TransactionClient,
        publicId: string | null,
    ): Promise<string | null> {
        if (!publicId) return null;
        const asset = await tx.coverAsset.findUnique({ where: { publicId } });
        if (!asset || asset.retiredAt) return null; // Legacy / unknown IDs are never deleted.
        if (await tx.document.count({ where: { coverPublicId: publicId } })) return null;
        await tx.coverAsset.update({ where: { publicId }, data: { retiredAt: new Date() } });
        return publicId;
    }

    /** Only committed, trusted, unreferenced assets can reach the external delete API. */
    async deleteRetiredCover(publicId: string | null): Promise<void> {
        if (
            !this.isConfigured ||
            !publicId ||
            !/^collabdocs\/covers\/[0-9a-f-]{36}$/i.test(publicId)
        )
            return;
        try {
            const asset = await this.prisma.coverAsset.findUnique({ where: { publicId } });
            if (!asset?.retiredAt || asset.deletedAt) return;
            if (await this.prisma.document.count({ where: { coverPublicId: publicId } })) return;
            const response = (await cloudinary.uploader.destroy(publicId, {
                resource_type: 'image',
            })) as { result?: string };
            if (response.result === 'ok' || response.result === 'not found') {
                await this.prisma.coverAsset.update({
                    where: { publicId },
                    data: { deletedAt: new Date() },
                });
            } else {
                this.logger.warn(`Cloudinary cleanup pending for ${publicId}`);
            }
        } catch (error) {
            // The document mutation already committed. Keep a durable pending retirement for retry.
            this.logger.error(`Cloudinary cleanup pending for ${publicId}`, error);
        }
    }

    @Cron('0 3 * * *', { name: 'cover-retirement-retry' })
    async retryRetiredCovers(): Promise<void> {
        if (!this.isConfigured) return;
        const pending = await this.prisma.coverAsset.findMany({
            where: { retiredAt: { not: null }, deletedAt: null },
            select: { publicId: true },
            orderBy: { retiredAt: 'asc' },
            take: 20,
        });
        for (const asset of pending) await this.deleteRetiredCover(asset.publicId);
    }

    /**
     * Generate an optimized responsive delivery URL for thumbnails
     */
    getOptimizedThumbnailUrl(publicId: string, width = 800, height = 450): string {
        if (!this.isConfigured || !publicId) {
            return '';
        }

        return cloudinary.url(publicId, {
            secure: true,
            transformation: [
                { width, height, crop: 'fill', gravity: 'auto' },
                { quality: 'auto', fetch_format: 'auto' },
            ],
        });
    }
}
