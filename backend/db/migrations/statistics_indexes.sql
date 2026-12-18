ALTER TABLE applications
  ADD INDEX ix_applications_stats_submitted (submitted_at, status),
  ADD INDEX ix_applications_stats_completed (completed_at, status, submitted_at),
  ALGORITHM=INPLACE, LOCK=NONE;
