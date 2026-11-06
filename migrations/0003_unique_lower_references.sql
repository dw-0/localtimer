-- Reference identity is case-insensitive (the UI dedupes with toLowerCase;
-- the plain UNIQUE above is case-sensitive, so CSV imports could create
-- "Work" and "work"). Enforce the rule at the DB boundary.
CREATE UNIQUE INDEX idx_tags_lower_label ON tags(lower(label));
CREATE UNIQUE INDEX idx_projects_lower_name ON projects(lower(name));
