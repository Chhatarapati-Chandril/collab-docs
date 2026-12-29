import {
    BadRequestException,
    ForbiddenException,
    Injectable,
    NotFoundException,
} from '@nestjs/common';
import { Permission, Document, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateDocumentDto } from './dto/create-document.dto';
import type { UpdateDocumentDto } from './dto/update-document.dto';
import type { UpdateCoverDto } from './dto/update-cover.dto';
import { DocumentResponseDto } from './dto/document-response.dto';
import { GetDocumentsResponseDto } from './dto/get-documents-response.dto';
import { DOC_CONSTANTS } from '../common/constants/doc.constants';
import {
    effectiveDocumentPermission,
    PERMISSION_LEVELS,
    PERMISSION_MESSAGES,
} from '../common/constants/permission.constants';
import { CollabGateway } from '../collab/collab.gateway';
import { CloudinaryService, CloudinaryUploadResult } from '../cloudinary/cloudinary.service';
import 'multer';

type CoverFields = {
    coverImageUrl?: string | null;
    coverPublicId?: string | null;
    coverType?: string | null;
};
const TEMPLATE_NAMES = new Set(
    [
        'minimal-zenith',
        'minimal-monochrome',
        'business-azure',
        'business-slate',
        'creative-prism',
        'creative-bauhaus',
        'nature-aurora',
        'nature-sahara',
        'tech-quantum',
        'tech-hologram',
        'dark-obsidian-gold',
        'dark-carbon-noir',
    ].map((name) => `/covers/templates/${name}.svg`),
);

@Injectable()
export class DocsService {
    constructor(
        private readonly prisma: PrismaService,
        private readonly collabGateway: CollabGateway,
        private readonly cloudinaryService: CloudinaryService,
    ) {}

    async createDocument(userId: string, dto: CreateDocumentDto): Promise<DocumentResponseDto> {
        const title = dto.title?.trim() || DOC_CONSTANTS.DEFAULT_TITLE;

        return this.prisma.$transaction(async (tx) => {
            await this.cloudinaryService.lockAssets(tx, [dto.coverPublicId]);
            const cover = await this.resolveCover(tx, userId, dto);
            return tx.document.create({ data: { title, ownerId: userId, ...cover } });
        });
    }

    async getDocuments(userId: string): Promise<GetDocumentsResponseDto> {
        const [myDocuments, sharedPermissions] = await Promise.all([
            this.prisma.document.findMany({
                where: { ownerId: userId },
                include: {
                    _count: { select: { permissions: true } },
                },
                orderBy: { updatedAt: 'desc' },
            }),
            this.prisma.docPermission.findMany({
                where: { userId },
                include: {
                    document: {
                        include: {
                            owner: { select: { id: true, displayName: true } },
                        },
                    },
                },
                orderBy: { updatedAt: 'desc' },
            }),
        ]);

        const sharedWithMe = sharedPermissions.map(({ document, permission }) => ({
            ...document,
            permission,
        }));

        return {
            myDocuments: {
                count: myDocuments.length,
                documents: myDocuments,
            },
            sharedWithMe: {
                count: sharedWithMe.length,
                documents: sharedWithMe,
            },
        };
    }

    async getDocumentById(userId: string, docId: string): Promise<DocumentResponseDto> {
        const document = await this.findDocument(docId);
        await this.verifyPermission(userId, document, Permission.VIEWER);

        return document;
    }

    async updateDocument(
        userId: string,
        docId: string,
        dto: UpdateDocumentDto,
    ): Promise<DocumentResponseDto> {
        const changesCover = ['coverImageUrl', 'coverPublicId', 'coverType'].some(
            (field) =>
                Object.prototype.hasOwnProperty.call(dto, field) &&
                dto[field as keyof UpdateDocumentDto] !== undefined,
        );
        const result = await this.prisma.$transaction(async (tx) => {
            const document = await this.lockDocument(tx, docId);
            await this.verifyPermission(userId, document, Permission.EDITOR, tx);
            const data: Prisma.DocumentUpdateInput = {};
            if (dto.title !== undefined) data.title = dto.title.trim();
            if (changesCover) {
                await this.cloudinaryService.lockAssets(tx, [
                    document.coverPublicId,
                    dto.coverPublicId,
                ]);
                Object.assign(data, await this.resolveCover(tx, userId, dto, document));
            }
            const updated = await tx.document.update({ where: { id: docId }, data });
            const retired =
                changesCover && document.coverPublicId !== updated.coverPublicId
                    ? await this.cloudinaryService.retireUnused(tx, document.coverPublicId)
                    : null;
            return { updated, retired };
        });
        await this.cloudinaryService.deleteRetiredCover(result.retired);
        return result.updated;
    }

    async setCover(
        userId: string,
        docId: string,
        dto: UpdateCoverDto,
    ): Promise<DocumentResponseDto> {
        return this.updateDocument(userId, docId, dto);
    }

    async removeCover(userId: string, docId: string): Promise<DocumentResponseDto> {
        return this.updateDocument(userId, docId, {
            coverImageUrl: null,
            coverPublicId: null,
            coverType: null,
        });
    }

    async uploadCoverImage(
        userId: string,
        file: Express.Multer.File,
    ): Promise<CloudinaryUploadResult> {
        return this.cloudinaryService.uploadCover(userId, file);
    }

    async deleteDocument(userId: string, docId: string): Promise<void> {
        const document = await this.findDocument(docId);
        await this.verifyPermission(userId, document, Permission.OWNER);
        await this.collabGateway.handleDocumentDeleted(docId);
        const retired = await this.prisma.$transaction(async (tx) => {
            const fresh = await this.lockDocument(tx, docId);
            await this.verifyPermission(userId, fresh, Permission.OWNER, tx);
            await this.cloudinaryService.lockAssets(tx, [fresh.coverPublicId]);
            await tx.document.delete({ where: { id: docId } });
            return this.cloudinaryService.retireUnused(tx, fresh.coverPublicId);
        });
        await this.cloudinaryService.deleteRetiredCover(retired);
    }

    async copyDocument(userId: string, docId: string): Promise<DocumentResponseDto> {
        return this.prisma.$transaction(async (tx) => {
            const document = await this.lockDocument(tx, docId);
            await this.verifyPermission(userId, document, Permission.VIEWER, tx);
            await this.cloudinaryService.lockAssets(tx, [document.coverPublicId]);
            // The reference is server-derived from an authorized document, not client input.
            return tx.document.create({
                data: {
                    title: `${document.title} - ${DOC_CONSTANTS.COPY_SUFFIX}`,
                    ownerId: userId,
                    isAnonymous: false,
                    coverImageUrl: document.coverImageUrl,
                    coverPublicId: document.coverPublicId,
                    coverType: document.coverType,
                    yjsSnapshot: document.yjsSnapshot,
                    snapshotUpdatedAt: new Date(),
                },
            });
        });
    }

    private async lockDocument(tx: Prisma.TransactionClient, docId: string): Promise<Document> {
        await tx.$queryRaw`SELECT id FROM documents WHERE id = ${docId} FOR UPDATE`;
        const document = await tx.document.findUnique({ where: { id: docId } });
        if (!document) throw new NotFoundException('Document not found');
        return document;
    }

    private async resolveCover(
        tx: Prisma.TransactionClient,
        userId: string,
        fields: CoverFields,
        existing?: Document,
    ): Promise<{
        coverImageUrl: string | null;
        coverPublicId: string | null;
        coverType: string | null;
    }> {
        const { coverImageUrl, coverPublicId, coverType } = fields;
        if (coverPublicId) {
            if (coverType && coverType !== 'CUSTOM')
                throw new BadRequestException('Invalid custom cover type');
            const asset = await tx.coverAsset.findUnique({ where: { publicId: coverPublicId } });
            if (!asset) {
                // Preserve legacy references only if the exact existing metadata is being reapplied.
                if (
                    existing?.coverPublicId === coverPublicId &&
                    coverImageUrl === existing.coverImageUrl
                ) {
                    return {
                        coverImageUrl: existing.coverImageUrl,
                        coverPublicId,
                        coverType: existing.coverType,
                    };
                }
                throw new BadRequestException('Unknown cover asset');
            }
            if (
                asset.retiredAt ||
                (asset.ownerId !== userId && existing?.coverPublicId !== coverPublicId)
            ) {
                throw new ForbiddenException('Cover asset is not available to this user');
            }
            if (coverImageUrl !== undefined && coverImageUrl !== asset.secureUrl)
                throw new BadRequestException('Cover URL does not match uploaded asset');
            return { coverImageUrl: asset.secureUrl, coverPublicId, coverType: 'CUSTOM' };
        }
        if (coverImageUrl) {
            if ((coverType && coverType !== 'TEMPLATE') || !TEMPLATE_NAMES.has(coverImageUrl)) {
                throw new BadRequestException('Invalid cover template');
            }
            return { coverImageUrl, coverPublicId: null, coverType: 'TEMPLATE' };
        }
        if (coverType) throw new BadRequestException('A cover image is required');
        return { coverImageUrl: null, coverPublicId: null, coverType: null };
    }

    private async findDocument(docId: string): Promise<Document> {
        const document = await this.prisma.document.findUnique({
            where: { id: docId },
        });

        if (!document) {
            throw new NotFoundException('Document not found');
        }

        return document;
    }

    private async verifyPermission(
        userId: string,
        document: { id: string; ownerId: string; publicAccess: Permission | null },
        requiredPermission: Permission,
        tx: Prisma.TransactionClient = this.prisma,
    ): Promise<void> {
        if (document.ownerId === userId) {
            return;
        }

        if (requiredPermission === Permission.OWNER) {
            throw new ForbiddenException(PERMISSION_MESSAGES[requiredPermission]);
        }

        const permission = await tx.docPermission.findFirst({
            where: {
                docId: document.id,
                userId,
            },
            select: {
                permission: true,
            },
        });

        const role = effectiveDocumentPermission(
            userId,
            document.ownerId,
            permission?.permission,
            document.publicAccess,
        );
        if (!role || PERMISSION_LEVELS[role] < PERMISSION_LEVELS[requiredPermission]) {
            throw new ForbiddenException(PERMISSION_MESSAGES[requiredPermission]);
        }
    }
}
