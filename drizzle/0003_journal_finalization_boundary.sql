-- THARAA migration 0003: explicit, atomic journal finalization boundary.
--
-- Gap closed: migration 0001 made posted lines immutable to UPDATE/DELETE,
-- but never stopped a *new* line being INSERTed into an already-committed
-- journal entry in a later, separate transaction. That left a silent
-- history-rewrite hole (append a line after the fact; if the new total still
-- balanced, nothing noticed).
--
-- Fix: a new `finalized_at` column records the single atomic moment a
-- journal entry's line set is sealed. It is set by the existing deferred
-- balance-check trigger (AFTER INSERT ... DEFERRABLE INITIALLY DEFERRED),
-- so it fires once, inside the same COMMIT that already validates the
-- entry is balanced -- the same transaction boundary the financial rules
-- call "all-or-nothing". From that moment on, a new BEFORE INSERT trigger
-- on journal_entry_lines locks the parent row (SELECT ... FOR UPDATE) and
-- rejects any further line insert for that entry, so concurrent
-- transactions racing to append lines after finalization are serialized by
-- the row lock and all rejected deterministically (not just the first).
--
-- Existing audit history, the deferred-balance check, reversal workflow and
-- the 0001 UPDATE/DELETE immutability triggers are unchanged.

-- 1. New column -------------------------------------------------------------
ALTER TABLE "journal_entries" ADD COLUMN "finalized_at" timestamp with time zone;
--> statement-breakpoint

-- 2. Allow the system to set finalized_at exactly once ----------------------
-- (Must be replaced before the backfill UPDATE below, and before the
-- balance trigger starts setting it, or the pre-existing guard would reject
-- both as an unrecognised mutation.)
CREATE OR REPLACE FUNCTION tharaa_trg_journal_entries_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'posted journal entries cannot be deleted; post a reversing entry instead'
      USING ERRCODE = '42501';
  END IF;

  -- System finalization: finalized_at goes NULL -> set, nothing else changes.
  IF OLD.finalized_at IS NULL AND NEW.finalized_at IS NOT NULL
     AND NEW.id = OLD.id
     AND NEW.tenant_id = OLD.tenant_id
     AND NEW.transaction_id IS NOT DISTINCT FROM OLD.transaction_id
     AND NEW.source_id = OLD.source_id
     AND NEW.entry_date = OLD.entry_date
     AND NEW.status = OLD.status
     AND NEW.description IS NOT DISTINCT FROM OLD.description
     AND NEW.reversal_of_entry_id IS NOT DISTINCT FROM OLD.reversal_of_entry_id
     AND NEW.posted_by_user_id = OLD.posted_by_user_id
     AND NEW.posted_at = OLD.posted_at THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'posted' AND NEW.status = 'reversed'
     AND NEW.id = OLD.id
     AND NEW.tenant_id = OLD.tenant_id
     AND NEW.transaction_id IS NOT DISTINCT FROM OLD.transaction_id
     AND NEW.source_id = OLD.source_id
     AND NEW.entry_date = OLD.entry_date
     AND NEW.description IS NOT DISTINCT FROM OLD.description
     AND NEW.reversal_of_entry_id IS NOT DISTINCT FROM OLD.reversal_of_entry_id
     AND NEW.posted_by_user_id = OLD.posted_by_user_id
     AND NEW.posted_at = OLD.posted_at
     AND NEW.finalized_at IS NOT DISTINCT FROM OLD.finalized_at THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'journal entries are immutable except marking a posted entry as reversed'
    USING ERRCODE = '42501';
END;
$$;
--> statement-breakpoint

-- 3. The balance check now also finalizes --------------------------------
CREATE OR REPLACE FUNCTION tharaa_assert_journal_entry_balanced(p_entry_id uuid)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_lines integer;
  v_debit numeric;
  v_credit numeric;
BEGIN
  -- Entry may have been removed by a cascading tenant delete in the same transaction.
  IF NOT EXISTS (SELECT 1 FROM journal_entries WHERE id = p_entry_id) THEN
    RETURN;
  END IF;

  SELECT count(*),
         coalesce(sum(functional_amount_minor) FILTER (WHERE direction = 'debit'), 0),
         coalesce(sum(functional_amount_minor) FILTER (WHERE direction = 'credit'), 0)
    INTO v_lines, v_debit, v_credit
    FROM journal_entry_lines
   WHERE journal_entry_id = p_entry_id;

  IF v_lines < 2 THEN
    RAISE EXCEPTION 'journal entry % must have at least two lines (has %)', p_entry_id, v_lines
      USING ERRCODE = '23514', CONSTRAINT = 'journal_entry_min_lines';
  END IF;

  IF v_debit <> v_credit THEN
    RAISE EXCEPTION 'journal entry % is unbalanced: debit % <> credit %', p_entry_id, v_debit, v_credit
      USING ERRCODE = '23514', CONSTRAINT = 'journal_entry_balanced';
  END IF;

  -- Atomic finalization boundary: once the balance holds at COMMIT, the
  -- entry's line set is sealed. Idempotent (no-op once already set), since
  -- this function runs once per line insert plus once for the header insert.
  UPDATE journal_entries SET finalized_at = now() WHERE id = p_entry_id AND finalized_at IS NULL;
END;
$$;
--> statement-breakpoint

-- 4. Backfill: entries committed before this migration already passed the
-- same balance check at their own commit, so they are legitimately
-- finalized as of when they were posted. This is a one-time, forward-only
-- backfill of a new attribute from an already-true fact, not a rewrite of
-- any amount or line.
UPDATE "journal_entries" SET "finalized_at" = "posted_at" WHERE "finalized_at" IS NULL;
--> statement-breakpoint

-- 5. Seal the line set: no new line may be inserted once finalized --------
CREATE OR REPLACE FUNCTION tharaa_trg_journal_line_seal_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_finalized timestamptz;
BEGIN
  -- Lock the parent header row so concurrent transactions racing to append
  -- a line to the same (already finalized) entry are serialized and all
  -- rejected, instead of only the first to commit.
  SELECT finalized_at INTO v_finalized
    FROM journal_entries
   WHERE id = NEW.journal_entry_id AND tenant_id = NEW.tenant_id
   FOR UPDATE;

  IF v_finalized IS NOT NULL THEN
    RAISE EXCEPTION 'journal entry % is already finalized; its line set is immutable -- post a reversing entry instead', NEW.journal_entry_id
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entry_lines_seal_guard
  BEFORE INSERT ON journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION tharaa_trg_journal_line_seal_guard();
