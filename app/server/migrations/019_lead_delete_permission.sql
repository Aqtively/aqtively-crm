-- Per-user permission for agents to delete one lead at a time.
-- Owners and admins can always delete. Bulk delete stays owner/admin only.
ALTER TABLE users ADD COLUMN can_delete_leads INTEGER NOT NULL DEFAULT 0;
