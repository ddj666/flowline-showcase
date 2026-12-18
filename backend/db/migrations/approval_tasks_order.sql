ALTER TABLE approval_tasks
  ADD INDEX ix_tasks_done_order (approver_id, status, completed_at DESC, id ASC),
  ALGORITHM=INPLACE, LOCK=NONE;
