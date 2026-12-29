BEGIN;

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

-- Fail closed by default. The existing Neon production app role is explicitly
-- trusted only through application authorization and these scoped table grants.
-- Developer/test databases without that role retain owner-only registry access.
ALTER TABLE "cover_assets" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "cover_assets" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'collabdocs_app') THEN
        IF EXISTS (
            SELECT 1 FROM pg_roles
            WHERE rolname = 'collabdocs_app'
              AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication
                   OR rolinherit OR NOT rolcanlogin)
        ) OR EXISTS (
            SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
            WHERE r.rolname='collabdocs_app'
        ) THEN
            RAISE EXCEPTION 'Refusing cover grant to elevated or inherited collabdocs_app role';
        END IF;
        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "cover_assets" TO collabdocs_app;
        CREATE POLICY collabdocs_app_access ON "cover_assets"
            AS PERMISSIVE FOR ALL TO collabdocs_app USING (true) WITH CHECK (true);
    END IF;
END $$;

COMMIT;
