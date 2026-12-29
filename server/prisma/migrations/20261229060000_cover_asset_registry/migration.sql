-- Additive: do not infer ownership from historically client-supplied cover IDs.
CREATE TABLE "cover_assets" (
    "publicId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "secureUrl" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "retiredAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    CONSTRAINT "cover_assets_pkey" PRIMARY KEY ("publicId")
);
CREATE INDEX "cover_assets_retiredAt_deletedAt_idx" ON "cover_assets"("retiredAt", "deletedAt");
CREATE INDEX "documents_coverPublicId_idx" ON "documents"("coverPublicId");
