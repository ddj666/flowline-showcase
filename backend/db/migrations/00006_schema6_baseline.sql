-- +goose NO TRANSACTION
-- +goose Up
-- Schema 6 baseline for a fresh database.

-- MySQL 8.4 / InnoDB / utf8mb4. Run as a dedicated migration principal.
-- This migration intentionally contains no application seed credentials.
CREATE TABLE environment_meta (
  singleton_id TINYINT UNSIGNED NOT NULL,
  generation CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  seed_version VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  initialized_at DATETIME(6) NOT NULL,
  PRIMARY KEY (singleton_id),
  CONSTRAINT chk_environment_singleton CHECK (singleton_id = 1)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE users (
  id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  account VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(100) NOT NULL,
  department VARCHAR(100) NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  is_applicant BOOLEAN NOT NULL DEFAULT FALSE,
  is_approver BOOLEAN NOT NULL DEFAULT FALSE,
  is_flow_admin BOOLEAN NOT NULL DEFAULT FALSE,
  manager_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  manager_relation_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  profile_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  auth_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_account (account),
  KEY ix_users_manager (manager_id),
  CONSTRAINT fk_users_manager FOREIGN KEY (manager_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_users_active CHECK (active IN (0,1)),
  CONSTRAINT chk_users_qualification CHECK (is_applicant IN (0,1) AND is_approver IN (0,1) AND is_flow_admin IN (0,1)),
  CONSTRAINT chk_users_revisions CHECK (manager_relation_revision <= 9007199254740991 AND profile_revision <= 9007199254740991 AND auth_revision <= 9007199254740991)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE sessions (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  token_hash BINARY(32) NOT NULL,
  user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  generation CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(6) NOT NULL,
  expires_at DATETIME(6) NOT NULL,
  revoked_at DATETIME(6) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_sessions_token_hash (token_hash),
  KEY ix_sessions_user_expiry (user_id, expires_at),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_sessions_expiry CHECK (expires_at > created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE flows (
  id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  business_type VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  name VARCHAR(100) NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  draft_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  config_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  latest_version_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  KEY ix_flows_business_name (business_type, name),
  UNIQUE KEY uq_flows_id_latest (id, latest_version_id),
  CONSTRAINT chk_flows_enabled CHECK (enabled IN (0,1)),
  CONSTRAINT chk_flows_business CHECK (business_type = 'procurement'),
  CONSTRAINT chk_flows_revisions CHECK (draft_revision <= 9007199254740991 AND config_revision <= 9007199254740991)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE flow_versions (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  flow_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  version_no INT UNSIGNED NOT NULL,
  name_snapshot VARCHAR(100) NOT NULL,
  graph_snapshot JSON NOT NULL,
  assignee_rule VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  published_by VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  published_at DATETIME(6) NOT NULL,
  definition_schema_version SMALLINT UNSIGNED NOT NULL DEFAULT 2,
  description_snapshot VARCHAR(1000) NULL,
  content_hash BINARY(32) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_flow_versions_flow_id (flow_id, id),
  UNIQUE KEY uq_flow_versions_number (flow_id, version_no),
  CONSTRAINT fk_flow_versions_flow FOREIGN KEY (flow_id) REFERENCES flows(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_flow_versions_publisher FOREIGN KEY (published_by) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_flow_versions_number CHECK (version_no >= 1),
  CONSTRAINT chk_flow_versions_assignee CHECK (
    (definition_schema_version = 2 AND assignee_rule = 'sequential' AND content_hash IS NOT NULL AND description_snapshot IS NOT NULL)
  ),
  CONSTRAINT chk_flow_versions_definition CHECK (
    definition_schema_version = 2 AND (
      JSON_TYPE(graph_snapshot) = 'OBJECT' AND
      JSON_CONTAINS_PATH(graph_snapshot, 'all', '$.schemaVersion', '$.steps') = 1 AND
      JSON_TYPE(JSON_EXTRACT(graph_snapshot, '$.schemaVersion')) = 'INTEGER' AND
      JSON_UNQUOTE(JSON_EXTRACT(graph_snapshot, '$.schemaVersion')) = '2' AND
      JSON_TYPE(JSON_EXTRACT(graph_snapshot, '$.steps')) = 'ARRAY' AND
      JSON_LENGTH(graph_snapshot, '$.steps') BETWEEN 1 AND 5
    )
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE flows ADD CONSTRAINT fk_flows_latest_version
  FOREIGN KEY (id, latest_version_id) REFERENCES flow_versions(flow_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT;

CREATE TABLE applications (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  number_seq BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  application_no VARCHAR(64) NULL,
  applicant_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'draft',
  revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  title VARCHAR(100) NULL,
  purpose VARCHAR(500) NULL,
  need_date DATE NULL,
  remarks VARCHAR(1000) NULL,
  amount_cents BIGINT UNSIGNED NULL,
  source_application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  submitted_at DATETIME(6) NULL,
  completed_at DATETIME(6) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_applications_number_seq (number_seq),
  UNIQUE KEY uq_applications_number (application_no),
  KEY ix_applications_owner_status_updated (applicant_id, status, updated_at, id),
  KEY ix_applications_org_status_updated (status, updated_at, id),
  KEY ix_applications_source (source_application_id),
  CONSTRAINT fk_applications_applicant FOREIGN KEY (applicant_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_applications_source FOREIGN KEY (source_application_id) REFERENCES applications(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_applications_status CHECK (status IN ('draft','pending','approved','rejected')),
  CONSTRAINT chk_applications_amount CHECK (amount_cents IS NULL OR amount_cents <= 9999999999),
  CONSTRAINT chk_applications_revision CHECK (revision <= 9007199254740991),
  CONSTRAINT chk_applications_terminal_times CHECK ((status = 'draft' AND submitted_at IS NULL AND completed_at IS NULL) OR (status = 'pending' AND submitted_at IS NOT NULL AND completed_at IS NULL AND amount_cents IS NOT NULL) OR (status IN ('approved','rejected') AND submitted_at IS NOT NULL AND completed_at IS NOT NULL AND amount_cents IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE application_lines (
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  line_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sort_order INT UNSIGNED NOT NULL,
  name VARCHAR(100) NULL,
  spec VARCHAR(100) NULL,
  unit VARCHAR(10) NULL,
  quantity INT UNSIGNED NULL,
  unit_price_cents BIGINT UNSIGNED NULL,
  PRIMARY KEY (application_id, line_id),
  UNIQUE KEY uq_application_lines_order (application_id, sort_order),
  CONSTRAINT fk_application_lines_application FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_application_lines_quantity CHECK (quantity IS NULL OR quantity BETWEEN 1 AND 9999),
  CONSTRAINT chk_application_lines_price CHECK (unit_price_cents IS NULL OR unit_price_cents <= 99999999)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE submission_snapshots (
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  schema_version SMALLINT UNSIGNED NOT NULL,
  submitted_at DATETIME(6) NOT NULL,
  flow_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  version_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  approver_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  amount_cents BIGINT UNSIGNED NOT NULL,
  payload JSON NOT NULL,
  PRIMARY KEY (application_id),
  KEY ix_snapshots_version (flow_id, version_id),
  KEY ix_snapshots_approver (approver_id),
  CONSTRAINT fk_snapshots_application FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_snapshots_version FOREIGN KEY (flow_id, version_id) REFERENCES flow_versions(flow_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_snapshots_approver FOREIGN KEY (approver_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_snapshots_schema CHECK (schema_version = 2 AND approver_id IS NULL),
  CONSTRAINT chk_snapshots_amount CHECK (amount_cents <= 9999999999)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE approval_tasks (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  node_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  approver_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'todo',
  result VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NULL,
  opinion VARCHAR(500) NULL,
  created_at DATETIME(6) NOT NULL,
  completed_at DATETIME(6) NULL,
  actor_name_snapshot VARCHAR(100) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tasks_application_step (application_id, node_id),
  KEY ix_tasks_approver_status_created (approver_id, status, created_at, id),
  KEY ix_tasks_approver_completed (approver_id, completed_at, id),
  CONSTRAINT fk_tasks_application FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_tasks_approver FOREIGN KEY (approver_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_tasks_state CHECK ((status = 'todo' AND result IS NULL AND completed_at IS NULL AND opinion IS NULL AND actor_name_snapshot IS NULL) OR (status = 'done' AND result IS NOT NULL AND result IN ('approved','rejected') AND completed_at IS NOT NULL AND actor_name_snapshot IS NOT NULL)),
  CONSTRAINT chk_tasks_rejection_opinion CHECK (result IS NULL OR result <> 'rejected' OR opinion IS NOT NULL AND CHAR_LENGTH(TRIM(opinion)) > 0),
  CONSTRAINT chk_tasks_result CHECK (result IS NULL OR result IN ('approved','rejected'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE operations (
  generation CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  action VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  target_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  input_hash BINARY(32) NOT NULL,
  status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  http_status SMALLINT UNSIGNED NULL,
  result JSON NULL,
  error JSON NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (generation, user_id, operation_id),
  KEY ix_operations_user_updated (user_id, updated_at),
  CONSTRAINT fk_operations_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_operations_status CHECK (status IN ('pending','succeeded','rejected','finalized')),
  CONSTRAINT chk_operations_http CHECK (http_status IS NULL OR http_status BETWEEN 100 AND 599),
  CONSTRAINT chk_operations_final_fields CHECK ((status = 'pending' AND http_status IS NULL AND result IS NULL AND error IS NULL) OR (status = 'succeeded' AND http_status IS NOT NULL AND http_status BETWEEN 200 AND 299 AND result IS NOT NULL AND error IS NULL) OR (status = 'rejected' AND http_status IS NOT NULL AND http_status BETWEEN 400 AND 499 AND result IS NULL AND error IS NOT NULL) OR (status = 'finalized' AND http_status = 200 AND result IS NULL AND error IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE application_events (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sequence BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  actor_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  actor_name_snapshot VARCHAR(100) NOT NULL,
  task_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  source_application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  operation_generation CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  operation_user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  operation_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  opinion VARCHAR(500) NULL,
  occurred_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_events_application_sequence (application_id, sequence),
  KEY ix_events_task (task_id),
  KEY ix_events_source (source_application_id),
  KEY ix_events_operation (operation_generation, operation_user_id, operation_id),
  CONSTRAINT fk_events_application FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_events_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_events_task FOREIGN KEY (task_id) REFERENCES approval_tasks(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_events_source FOREIGN KEY (source_application_id) REFERENCES applications(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_events_operation FOREIGN KEY (operation_generation, operation_user_id, operation_id) REFERENCES operations(generation, user_id, operation_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_events_sequence CHECK (sequence BETWEEN 1 AND 9007199254740991),
  CONSTRAINT chk_events_kind CHECK (kind IN ('created','copied','submitted','approved','rejected','taskActivated'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- BE-B11 notification contract tables. This migration does not backfill history.

-- Make the source event's generation part of the referenced key so an outbox
-- row cannot attach a valid event ID to a different environment generation.
ALTER TABLE application_events
  ADD UNIQUE KEY uq_events_generation_id (operation_generation, id);

CREATE TABLE outbox_events (
  event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  generation CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  schema_version SMALLINT UNSIGNED NOT NULL,
  event_type VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  task_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  recipient_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  source_application_event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  occurred_at DATETIME(6) NOT NULL,
  payload JSON NOT NULL,
  status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'pending',
  attempt_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
  available_at DATETIME(6) NOT NULL,
  lease_token CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
  lease_until DATETIME(6) NULL,
  published_at DATETIME(6) NULL,
  last_error_code VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NULL,
  replay_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  replayed_at DATETIME(6) NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (event_id),
  UNIQUE KEY uq_outbox_source_recipient (generation, source_application_event_id, recipient_id),
  UNIQUE KEY uq_outbox_event_generation_recipient (generation, event_id, recipient_id),
  KEY ix_outbox_claim (status, available_at, lease_until, created_at),
  KEY ix_outbox_generation_status (generation, status, created_at),
  CONSTRAINT fk_outbox_source_event FOREIGN KEY (generation, source_application_event_id) REFERENCES application_events(operation_generation, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_outbox_application FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_outbox_task FOREIGN KEY (task_id) REFERENCES approval_tasks(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_outbox_recipient FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_outbox_schema_version CHECK (schema_version = 2),
  CONSTRAINT chk_outbox_event_type CHECK (event_type IN ('task.activated','application.approved','application.rejected')),
  CONSTRAINT chk_outbox_payload_shape CHECK (
    JSON_TYPE(payload) = 'OBJECT' AND JSON_LENGTH(payload) = 9 AND
    JSON_CONTAINS_PATH(payload, 'all', '$.schemaVersion', '$.eventId', '$.generation', '$.eventType', '$.applicationId', '$.taskId', '$.recipientId', '$.occurredAt', '$.sourceApplicationEventId') = 1 AND
    JSON_TYPE(JSON_EXTRACT(payload, '$.schemaVersion')) = 'INTEGER' AND
    JSON_TYPE(JSON_EXTRACT(payload, '$.eventId')) = 'STRING' AND
    JSON_TYPE(JSON_EXTRACT(payload, '$.generation')) = 'STRING' AND
    JSON_TYPE(JSON_EXTRACT(payload, '$.eventType')) = 'STRING' AND
    JSON_TYPE(JSON_EXTRACT(payload, '$.applicationId')) = 'STRING' AND
    JSON_TYPE(JSON_EXTRACT(payload, '$.taskId')) = 'STRING' AND
    JSON_TYPE(JSON_EXTRACT(payload, '$.recipientId')) = 'STRING' AND
    JSON_TYPE(JSON_EXTRACT(payload, '$.occurredAt')) = 'STRING' AND
    JSON_TYPE(JSON_EXTRACT(payload, '$.sourceApplicationEventId')) = 'STRING' AND
    JSON_UNQUOTE(JSON_EXTRACT(payload, '$.occurredAt')) REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?Z$' AND
    JSON_UNQUOTE(JSON_EXTRACT(payload, '$.schemaVersion')) = CAST(schema_version AS CHAR) AND
    JSON_UNQUOTE(JSON_EXTRACT(payload, '$.eventId')) = event_id AND
    JSON_UNQUOTE(JSON_EXTRACT(payload, '$.generation')) = generation AND
    JSON_UNQUOTE(JSON_EXTRACT(payload, '$.eventType')) = event_type AND
    JSON_UNQUOTE(JSON_EXTRACT(payload, '$.applicationId')) = application_id AND
    JSON_UNQUOTE(JSON_EXTRACT(payload, '$.taskId')) = task_id AND
    JSON_UNQUOTE(JSON_EXTRACT(payload, '$.recipientId')) = recipient_id AND
    JSON_UNQUOTE(JSON_EXTRACT(payload, '$.sourceApplicationEventId')) = source_application_event_id
  ),
  CONSTRAINT chk_outbox_status CHECK (status IN ('pending','publishing','published','failed')),
  CONSTRAINT chk_outbox_attempt_count CHECK (attempt_count <= 5),
  CONSTRAINT chk_outbox_replay_count CHECK (replay_count <= 9007199254740991),
  CONSTRAINT chk_outbox_error_code CHECK (last_error_code IS NULL OR last_error_code IN ('CONNECTION_ERROR','CONFIRM_TIMEOUT','PUBLISH_NACK','UNROUTABLE','INTERNAL_ERROR','UNKNOWN')),
  CONSTRAINT chk_outbox_replay_fields CHECK ((replay_count = 0 AND replayed_at IS NULL) OR (replay_count > 0 AND replayed_at IS NOT NULL)),
  CONSTRAINT chk_outbox_state_fields CHECK (
    (status = 'pending' AND attempt_count < 5 AND lease_token IS NULL AND lease_until IS NULL AND published_at IS NULL) OR
    (status = 'publishing' AND attempt_count BETWEEN 1 AND 5 AND lease_token IS NOT NULL AND lease_until IS NOT NULL AND published_at IS NULL) OR
    (status = 'published' AND attempt_count BETWEEN 1 AND 5 AND lease_token IS NULL AND lease_until IS NULL AND published_at IS NOT NULL AND last_error_code IS NULL) OR
    (status = 'failed' AND attempt_count = 5 AND lease_token IS NULL AND lease_until IS NULL AND published_at IS NULL AND last_error_code IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE notification_consumptions (
  generation CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  recipient_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  status VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'pending',
  attempt_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
  available_at DATETIME(6) NOT NULL,
  consumed_at DATETIME(6) NULL,
  last_error_code VARCHAR(48) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (generation, event_id, recipient_id),
  KEY ix_consumptions_retry (status, available_at, updated_at),
  KEY ix_consumptions_recipient (generation, recipient_id, status, updated_at),
  CONSTRAINT fk_consumptions_outbox FOREIGN KEY (generation, event_id, recipient_id) REFERENCES outbox_events(generation, event_id, recipient_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_consumptions_status CHECK (status IN ('pending','consumed','failed','discarded')),
  CONSTRAINT chk_consumptions_attempt_count CHECK (attempt_count <= 5),
  CONSTRAINT chk_consumptions_error_code CHECK (last_error_code IS NULL OR last_error_code IN ('INVALID_SCHEMA','UNSUPPORTED_EVENT','RECIPIENT_UNAVAILABLE','STORAGE_ERROR','INTERNAL_ERROR','UNKNOWN')),
  CONSTRAINT chk_consumptions_state_fields CHECK (
    (status = 'pending' AND attempt_count < 5 AND consumed_at IS NULL) OR
    (status = 'consumed' AND attempt_count BETWEEN 1 AND 5 AND consumed_at IS NOT NULL AND last_error_code IS NULL) OR
    (status = 'failed' AND attempt_count = 5 AND consumed_at IS NULL AND last_error_code IS NOT NULL) OR
    (status = 'discarded' AND attempt_count BETWEEN 1 AND 5 AND consumed_at IS NULL AND last_error_code IS NOT NULL)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE notifications (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  generation CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  event_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  recipient_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  event_type VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  task_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  occurred_at DATETIME(6) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  read_at DATETIME(6) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_notifications_event_recipient (generation, event_id, recipient_id),
  KEY ix_notifications_recipient_unread (generation, recipient_id, read_at, created_at, id),
  KEY ix_notifications_application (application_id),
  CONSTRAINT fk_notifications_consumption FOREIGN KEY (generation, event_id, recipient_id) REFERENCES notification_consumptions(generation, event_id, recipient_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_notifications_recipient FOREIGN KEY (recipient_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_notifications_application FOREIGN KEY (application_id) REFERENCES applications(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_notifications_task FOREIGN KEY (task_id) REFERENCES approval_tasks(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_notifications_event_type CHECK (event_type IN ('task.activated','application.approved','application.rejected')),
  CONSTRAINT chk_notifications_read_time CHECK (read_at IS NULL OR read_at >= created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE flow_drafts (
  flow_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  revision BIGINT UNSIGNED NOT NULL,
  name VARCHAR(100) NOT NULL,
  description VARCHAR(1000) NOT NULL,
  definition JSON NOT NULL,
  content_hash BINARY(32) NOT NULL,
  updated_by VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (flow_id),
  CONSTRAINT fk_flow_drafts_flow FOREIGN KEY (flow_id) REFERENCES flows(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_flow_drafts_editor FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_flow_drafts_revision CHECK (revision <= 9007199254740991),
  CONSTRAINT chk_flow_drafts_name CHECK (CHAR_LENGTH(TRIM(name)) BETWEEN 1 AND 100),
  CONSTRAINT chk_flow_drafts_definition CHECK (
    JSON_TYPE(definition) = 'OBJECT' AND
    JSON_CONTAINS_PATH(definition, 'all', '$.schemaVersion', '$.steps') = 1 AND
    JSON_TYPE(JSON_EXTRACT(definition, '$.schemaVersion')) = 'INTEGER' AND
    JSON_UNQUOTE(JSON_EXTRACT(definition, '$.schemaVersion')) = '2' AND
    JSON_TYPE(JSON_EXTRACT(definition, '$.steps')) = 'ARRAY' AND
    JSON_LENGTH(definition, '$.steps') BETWEEN 1 AND 5
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE flow_publish_receipts (
  flow_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  draft_revision BIGINT UNSIGNED NOT NULL,
  version_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  content_hash BINARY(32) NOT NULL,
  outcome VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  confirmed_by VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  confirmed_at DATETIME(6) NOT NULL,
  PRIMARY KEY (flow_id, draft_revision),
  KEY ix_flow_receipts_version (flow_id, version_id),
  CONSTRAINT fk_flow_receipts_version FOREIGN KEY (flow_id, version_id) REFERENCES flow_versions(flow_id, id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_flow_receipts_actor FOREIGN KEY (confirmed_by) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_flow_receipts_revision CHECK (draft_revision <= 9007199254740991),
  CONSTRAINT chk_flow_receipts_outcome CHECK (outcome IN ('published','unchanged'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE application_step_snapshots (
  application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  step_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  step_order TINYINT UNSIGNED NOT NULL,
  step_name_snapshot VARCHAR(100) NULL,
  step_description_snapshot VARCHAR(1000) NULL,
  assignee_rule VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  configured_user_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  approver_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  approver_name_snapshot VARCHAR(100) NOT NULL,
  approver_department_snapshot VARCHAR(100) NOT NULL,
  origin VARCHAR(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (application_id, step_id),
  UNIQUE KEY uq_step_snapshots_order (application_id, step_order),
  UNIQUE KEY uq_step_snapshots_assignee (application_id, step_id, approver_id),
  KEY ix_step_snapshots_approver (approver_id),
  CONSTRAINT fk_step_snapshots_submission FOREIGN KEY (application_id) REFERENCES submission_snapshots(application_id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_step_snapshots_approver FOREIGN KEY (approver_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT fk_step_snapshots_configured FOREIGN KEY (configured_user_id) REFERENCES users(id) ON DELETE RESTRICT ON UPDATE RESTRICT,
  CONSTRAINT chk_step_snapshots_order CHECK (step_order BETWEEN 1 AND 5),
  CONSTRAINT chk_step_snapshots_assignee CHECK (
    (assignee_rule = 'applicantDirectManager' AND configured_user_id IS NULL) OR
    (assignee_rule = 'specifiedUser' AND configured_user_id IS NOT NULL AND configured_user_id = approver_id)
  ),
  CONSTRAINT chk_step_snapshots_origin CHECK (
    (origin = 'native' AND step_name_snapshot IS NOT NULL AND CHAR_LENGTH(TRIM(step_name_snapshot)) BETWEEN 1 AND 100)
  )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE approval_tasks
  ADD COLUMN active_application_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin
    GENERATED ALWAYS AS (CASE WHEN status='todo' THEN application_id ELSE NULL END) STORED,
  ADD UNIQUE KEY uq_tasks_active_application (active_application_id),
  ADD CONSTRAINT fk_tasks_step_assignee FOREIGN KEY (application_id, node_id, approver_id)
    REFERENCES application_step_snapshots(application_id, step_id, approver_id) ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Sequential execution stores activation facts and v2 outbox envelopes atomically.
ALTER TABLE applications
  ADD COLUMN selected_flow_id VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD INDEX ix_applications_selected_flow (selected_flow_id),
  ADD CONSTRAINT fk_applications_selected_flow FOREIGN KEY (selected_flow_id)
    REFERENCES flows(id) ON DELETE RESTRICT ON UPDATE RESTRICT;
ALTER TABLE operations
  ADD COLUMN write_contract VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NULL;

-- +goose Down
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The schema 6 baseline cannot be rolled back.';
