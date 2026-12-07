-- Tag provenance: the Jira custom field id (`customfield_xxxxx` — user data
-- written at tag creation) that created the tag, or NULL for a manual tag.
-- Non-null means rule-created, and the value is immutable: written once at
-- creation, never updated. Pure ADD COLUMN (0006/0007 pattern): no index,
-- no constraint — the provenance is shown, never searched or filtered.
ALTER TABLE tags ADD COLUMN source_field TEXT;