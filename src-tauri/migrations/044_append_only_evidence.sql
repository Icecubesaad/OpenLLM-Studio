-- Append-only audit evidence (PROVE pillar / hardening).
--
-- This file is NOT applied automatically by `feature_migrations` at startup:
-- normal operations (including legacy dedup in 040_audit_receipts.sql) perform
-- UPDATEs on audit_events. It is included by `evidence.rs` and applied only when
-- an administrator calls `audit_set_readonly(true)` (or the Rust helper
-- `evidence::set_audit_readonly`). `audit_set_readonly(false)` drops the same
-- triggers so maintenance can continue.
--
-- Legacy rows can be migrated first: normalize/backfill `chain_index`,
-- `integrity_hash` and `receipt_sig` with the 040 migration and
-- `audit_logger::verify_chain` BEFORE enabling these triggers. Once enabled,
-- existing rows are readable but can no longer be updated or deleted through
-- SQLite. The ledger remains fully append-only (INSERT is unrestricted).
--
-- Idempotent: DROP TRIGGER IF EXISTS makes re-running this file safe.

DROP TRIGGER IF EXISTS trg_audit_events_no_update;
DROP TRIGGER IF EXISTS trg_audit_events_no_delete;

CREATE TRIGGER trg_audit_events_no_update
BEFORE UPDATE ON audit_events
BEGIN
    SELECT RAISE(ABORT, 'audit_events is append-only: UPDATE is not permitted');
END;

CREATE TRIGGER trg_audit_events_no_delete
BEFORE DELETE ON audit_events
BEGIN
    SELECT RAISE(ABORT, 'audit_events is append-only: DELETE is not permitted');
END;
