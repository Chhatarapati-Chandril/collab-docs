-- Run with psql -X -qAt -F $'\t' -v ON_ERROR_STOP=1. Emits aggregates only.
-- Identical source/target schema and PostgreSQL major version are prerequisites.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL TIME ZONE 'UTC';
SET LOCAL DateStyle = 'ISO, YMD';
SET LOCAL bytea_output = 'hex';
SET LOCAL extra_float_digits = 3;

-- Refuse an unreviewed addition/removal in the application schema.
DO $$
DECLARE
    actual text[];
BEGIN
    SELECT array_agg(c.relname::text ORDER BY c.relname COLLATE "C") INTO actual
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p');
    IF actual IS DISTINCT FROM ARRAY['_prisma_migrations', 'doc_permissions', 'documents', 'notifications', 'refresh_tokens', 'users']::text[] THEN
        RAISE EXCEPTION 'Unexpected public table inventory; stop and review the migration scope';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
               WHERE n.nspname='public' AND c.relkind IN ('v','m','S','f'))
       OR EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public')
       OR EXISTS (SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace WHERE n.nspname='public')
       OR EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
                  WHERE n.nspname='public' AND NOT t.tgisinternal)
       OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public')
       OR EXISTS (SELECT 1 FROM pg_constraint co JOIN pg_class cl ON cl.oid=co.conrelid
                  JOIN pg_namespace n ON n.oid=cl.relnamespace JOIN pg_class ref ON ref.oid=co.confrelid
                  JOIN pg_namespace rn ON rn.oid=ref.relnamespace WHERE n.nspname='public' AND co.contype='f' AND rn.nspname<>'public') THEN
        RAISE EXCEPTION 'Unexpected public object or cross-schema foreign key; stop and review the migration scope';
    END IF;
END $$;

-- Each row is serialized canonically, hashed, then the fixed-width hashes are
-- concatenated in bytewise ID order and hashed again. No row values are emitted.
SELECT format(
    $sql$SELECT %L, count(*), encode(sha256(convert_to(coalesce(string_agg(
        encode(sha256(convert_to(to_jsonb(t)::text, 'UTF8')), 'hex'), '' ORDER BY id COLLATE "C"
    ), ''), 'UTF8')), 'hex') FROM public.%I t;$sql$,
    name, name
) FROM unnest(ARRAY['_prisma_migrations','doc_permissions','documents','notifications','refresh_tokens','users']) AS t(name)
ORDER BY name COLLATE "C" \gexec

-- Independent proof of snapshot byte preservation, including null/empty distinction.
SELECT 'snapshot_bytes', count("yjsSnapshot"), coalesce(sum(octet_length("yjsSnapshot")), 0),
    encode(sha256(convert_to(coalesce(string_agg(
        CASE WHEN "yjsSnapshot" IS NULL THEN 'N' ELSE 'B' || encode(sha256("yjsSnapshot"), 'hex') END,
        '' ORDER BY id COLLATE "C"), ''), 'UTF8')), 'hex')
FROM public.documents;

-- Structural evidence. Deliberately exclude provider-specific owner/ACL/OID values.
-- Definitions and names are metadata, never application row data.
SELECT 'column', table_name, ordinal_position, column_name, data_type, udt_name,
       is_nullable, coalesce(column_default, ''), is_identity, is_generated, coalesce(collation_name, '')
FROM information_schema.columns WHERE table_schema = 'public'
ORDER BY table_name COLLATE "C", ordinal_position;
SELECT 'enum', t.typname, e.enumsortorder, e.enumlabel
FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_enum e ON e.enumtypid=t.oid
WHERE n.nspname='public' ORDER BY t.typname COLLATE "C", e.enumsortorder;
SELECT 'constraint', cl.relname, co.conname, pg_get_constraintdef(co.oid), co.convalidated
FROM pg_constraint co JOIN pg_class cl ON cl.oid=co.conrelid JOIN pg_namespace n ON n.oid=cl.relnamespace
WHERE n.nspname='public' ORDER BY cl.relname COLLATE "C", co.conname COLLATE "C";
SELECT 'index', tablename, indexname, indexdef FROM pg_indexes WHERE schemaname='public'
ORDER BY tablename COLLATE "C", indexname COLLATE "C";
SELECT 'rls', cl.relname, cl.relrowsecurity, cl.relforcerowsecurity FROM pg_class cl
JOIN pg_namespace n ON n.oid=cl.relnamespace WHERE n.nspname='public' AND cl.relkind IN ('r','p')
ORDER BY cl.relname COLLATE "C";
SELECT 'migration_count', count(*), count(*) FILTER (WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL)
FROM public._prisma_migrations;
COMMIT;
