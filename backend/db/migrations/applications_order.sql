ALTER TABLE applications
  ADD INDEX ix_applications_owner_updated (applicant_id, updated_at, id),
  ADD INDEX ix_applications_updated (updated_at, id, status),
  ALGORITHM=INPLACE, LOCK=NONE;
