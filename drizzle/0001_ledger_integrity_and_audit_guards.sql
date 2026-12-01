-- THARAA migration 0001: database-level financial integrity and audit guards.
--
-- These triggers make the core financial rules hold even if application code
-- has a bug or someone writes SQL directly:
--   1. A journal entry must have >= 2 lines and balance (sum of debit
--      functional amounts = sum of credit functional amounts). Checked at
--      COMMIT (deferred), so a multi-statement posting is atomic.
--   2. Posted journal entries and their lines are immutable. Corrections are
--      new reversing entries. The only allowed header change is
--      status 'posted' -> 'reversed'.
--   3. A line whose currency differs from the tenant base currency must
--      reference a historical exchange-rate snapshot; a base-currency line
--      must have functional amount = amount.
--   4. New journal lines cannot use an archived ledger account (M03-F03).
--   5. audit_events is append-only (no UPDATE / DELETE / TRUNCATE).
--   6. The last active owner of a workspace cannot be removed or demoted
--      (M24-F02).

-- 1. Balance check ---------------------------------------------------------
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
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION tharaa_trg_journal_line_balance()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM tharaa_assert_journal_entry_balanced(NEW.journal_entry_id);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION tharaa_trg_journal_entry_balance()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM tharaa_assert_journal_entry_balanced(NEW.id);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entry_lines_balanced
  AFTER INSERT ON journal_entry_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION tharaa_trg_journal_line_balance();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_entries_have_balanced_lines
  AFTER INSERT ON journal_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION tharaa_trg_journal_entry_balance();
--> statement-breakpoint

-- 2. Immutability ----------------------------------------------------------
CREATE OR REPLACE FUNCTION tharaa_trg_journal_lines_immutable()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
    -- Allowed only as part of deleting the whole tenant (account deletion workflow).
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'journal entry lines are immutable; post a reversing entry instead'
    USING ERRCODE = '42501';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entry_lines_immutable
  BEFORE UPDATE OR DELETE ON journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION tharaa_trg_journal_lines_immutable();
--> statement-breakpoint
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

  IF OLD.status = 'posted' AND NEW.status = 'reversed'
     AND NEW.id = OLD.id
     AND NEW.tenant_id = OLD.tenant_id
     AND NEW.transaction_id IS NOT DISTINCT FROM OLD.transaction_id
     AND NEW.source_id = OLD.source_id
     AND NEW.entry_date = OLD.entry_date
     AND NEW.description IS NOT DISTINCT FROM OLD.description
     AND NEW.reversal_of_entry_id IS NOT DISTINCT FROM OLD.reversal_of_entry_id
     AND NEW.posted_by_user_id = OLD.posted_by_user_id
     AND NEW.posted_at = OLD.posted_at THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'journal entries are immutable except marking a posted entry as reversed'
    USING ERRCODE = '42501';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entries_guard
  BEFORE UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION tharaa_trg_journal_entries_guard();
--> statement-breakpoint

-- 3 & 4. Line currency / FX snapshot / archived account checks -------------
CREATE OR REPLACE FUNCTION tharaa_trg_journal_line_validate()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_base char(3);
  v_archived timestamptz;
  v_snap record;
BEGIN
  SELECT base_currency INTO v_base FROM tenants WHERE id = NEW.tenant_id;

  SELECT archived_at INTO v_archived FROM ledger_accounts
   WHERE id = NEW.ledger_account_id AND tenant_id = NEW.tenant_id;
  IF v_archived IS NOT NULL THEN
    RAISE EXCEPTION 'ledger account % is archived and cannot receive new activity', NEW.ledger_account_id
      USING ERRCODE = '23514', CONSTRAINT = 'journal_line_account_active';
  END IF;

  IF NEW.currency = v_base THEN
    IF NEW.exchange_rate_snapshot_id IS NOT NULL OR NEW.functional_amount_minor <> NEW.amount_minor THEN
      RAISE EXCEPTION 'base-currency line must have functional amount equal to amount and no FX snapshot'
        USING ERRCODE = '23514', CONSTRAINT = 'journal_line_base_currency';
    END IF;
  ELSE
    IF NEW.exchange_rate_snapshot_id IS NULL THEN
      RAISE EXCEPTION 'line in % differs from base currency % and requires an exchange-rate snapshot', NEW.currency, v_base
        USING ERRCODE = '23514', CONSTRAINT = 'journal_line_fx_snapshot_required';
    END IF;
    SELECT base_currency, quote_currency, tenant_id INTO v_snap
      FROM exchange_rate_snapshots WHERE id = NEW.exchange_rate_snapshot_id;
    IF v_snap.tenant_id IS NOT NULL AND v_snap.tenant_id <> NEW.tenant_id THEN
      RAISE EXCEPTION 'exchange-rate snapshot belongs to another workspace'
        USING ERRCODE = '42501';
    END IF;
    IF NOT ((v_snap.base_currency = NEW.currency AND v_snap.quote_currency = v_base)
         OR (v_snap.base_currency = v_base AND v_snap.quote_currency = NEW.currency)) THEN
      RAISE EXCEPTION 'exchange-rate snapshot %/% does not convert % to %',
        v_snap.base_currency, v_snap.quote_currency, NEW.currency, v_base
        USING ERRCODE = '23514', CONSTRAINT = 'journal_line_fx_pair';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER journal_entry_lines_validate
  BEFORE INSERT ON journal_entry_lines
  FOR EACH ROW EXECUTE FUNCTION tharaa_trg_journal_line_validate();
--> statement-breakpoint

-- 5. Append-only audit log -------------------------------------------------
CREATE OR REPLACE FUNCTION tharaa_trg_audit_append_only()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only' USING ERRCODE = '42501';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION tharaa_trg_audit_append_only();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION tharaa_trg_audit_append_only();
--> statement-breakpoint

-- 6. Protect the last owner ------------------------------------------------
CREATE OR REPLACE FUNCTION tharaa_trg_memberships_protect_last_owner()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_remaining integer;
BEGIN
  IF OLD.role <> 'owner' OR OLD.status <> 'active' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.role = 'owner' AND NEW.status = 'active' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM tenants WHERE id = OLD.tenant_id) THEN
    RETURN OLD; -- whole workspace is being deleted
  END IF;

  SELECT count(*) INTO v_remaining FROM memberships
   WHERE tenant_id = OLD.tenant_id AND role = 'owner' AND status = 'active' AND id <> OLD.id;
  IF v_remaining = 0 THEN
    RAISE EXCEPTION 'cannot remove or demote the last owner of workspace %; transfer ownership first', OLD.tenant_id
      USING ERRCODE = '23514', CONSTRAINT = 'memberships_last_owner';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;
--> statement-breakpoint
CREATE TRIGGER memberships_protect_last_owner
  BEFORE UPDATE OR DELETE ON memberships
  FOR EACH ROW EXECUTE FUNCTION tharaa_trg_memberships_protect_last_owner();
