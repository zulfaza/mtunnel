ALTER TABLE previews ADD COLUMN version_hash TEXT;

UPDATE previews SET version_hash = substr(json_extract(manifest, '$[0].sha256'), 1, 12);

-- The stable URL serves only versions whose file upload finished. Rows that exist now
-- were served by their own URLs before, so treat them as uploaded.
ALTER TABLE previews ADD COLUMN uploaded_at INTEGER;

UPDATE previews SET uploaded_at = created_at;

CREATE INDEX previews_document_version_hash ON previews(document_id, version_hash);
