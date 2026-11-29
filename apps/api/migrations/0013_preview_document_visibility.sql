-- Only the uploader controls a document now, but older uploads grouped versions from
-- different users into one document. Codes and grants of such a document can come from
-- another user, so revoke them, then give each uploader their own document.
UPDATE preview_access_codes
SET revoked_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE revoked_at IS NULL
  AND document_id IN (
    SELECT document_id FROM previews
    WHERE document_id IS NOT NULL
    GROUP BY document_id
    HAVING COUNT(DISTINCT user_id) > 1
  );

DELETE FROM preview_access_grants
WHERE document_id IN (
  SELECT document_id FROM previews
  WHERE document_id IS NOT NULL
  GROUP BY document_id
  HAVING COUNT(DISTINCT user_id) > 1
);

-- One uploader keeps the old id, so the stable URL /<document id> keeps working: the
-- uploader of the row with that id, or else (when that row expired) the uploader of the
-- newest uploaded version, which the stable URL serves now. Every other uploader gets
-- the id of their earliest row. Compute the ids first: an UPDATE that reads its own table
-- sees rows it already changed.
CREATE TABLE preview_document_keeper AS
SELECT shared.document_id, COALESCE(
  (SELECT first_row.user_id FROM previews AS first_row WHERE first_row.id = shared.document_id),
  (
    SELECT newest.user_id
    FROM previews AS newest
    WHERE newest.document_id = shared.document_id
    ORDER BY newest.uploaded_at IS NOT NULL DESC, newest.version DESC, newest.created_at DESC
    LIMIT 1
  )
) AS user_id
FROM (
  SELECT document_id FROM previews
  WHERE document_id IS NOT NULL
  GROUP BY document_id
  HAVING COUNT(DISTINCT user_id) > 1
) AS shared;

CREATE TABLE preview_document_split AS
SELECT target.id AS preview_id, CASE
  WHEN target.user_id = keeper.user_id THEN target.document_id
  ELSE (
    SELECT source.id
    FROM previews AS source
    WHERE source.document_id = target.document_id
      AND source.user_id = target.user_id
    ORDER BY source.created_at, source.id
    LIMIT 1
  )
END AS document_id
FROM previews AS target
JOIN preview_document_keeper AS keeper ON keeper.document_id = target.document_id;

UPDATE previews
SET document_id = (
  SELECT split.document_id FROM preview_document_split AS split WHERE split.preview_id = previews.id
)
WHERE id IN (SELECT preview_id FROM preview_document_split);

DROP TABLE preview_document_split;
DROP TABLE preview_document_keeper;

-- Visibility now belongs to the document. Older dashboard changes set it on one version only,
-- so give every version the most restrictive visibility of its document.
UPDATE previews
SET visibility = (
  SELECT CASE MAX(CASE version_row.visibility WHEN 'private' THEN 2 WHEN 'code' THEN 1 ELSE 0 END)
    WHEN 2 THEN 'private'
    WHEN 1 THEN 'code'
    ELSE 'public'
  END
  FROM previews AS version_row
  WHERE version_row.document_id = previews.document_id
)
WHERE document_id IS NOT NULL;

-- A change away from code now revokes codes and grants. Apply that to documents that
-- left code before this rule, so a code grant can not open a private document.
UPDATE preview_access_codes
SET revoked_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000
WHERE revoked_at IS NULL
  AND document_id NOT IN (SELECT document_id FROM previews WHERE visibility = 'code' AND document_id IS NOT NULL);

DELETE FROM preview_access_grants
WHERE document_id NOT IN (SELECT document_id FROM previews WHERE visibility = 'code' AND document_id IS NOT NULL);
