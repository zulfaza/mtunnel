ALTER TABLE previews ADD COLUMN version_hash TEXT;

UPDATE previews SET version_hash = substr(json_extract(manifest, '$[0].sha256'), 1, 12);

CREATE INDEX previews_document_version_hash ON previews(document_id, version_hash);
