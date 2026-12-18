ALTER TABLE notifications
  ADD INDEX ix_notifications_recipient_occurred (generation, recipient_id, occurred_at DESC, id DESC),
  ALGORITHM=INPLACE, LOCK=NONE;
