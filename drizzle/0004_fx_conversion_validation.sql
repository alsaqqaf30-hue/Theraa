-- THARAA migration 0004: validate that a foreign-currency line's functional
-- amount actually matches its referenced historical FX snapshot.
--
-- Gap closed: migration 0001's journal_entry_lines_validate trigger checked
-- that a snapshot exists, is tenant-scoped correctly, and covers the right
-- currency pair (forward or inverse) -- but never checked that
-- functional_amount_minor is the *correct* conversion of amount_minor at
-- that snapshot's rate. A line could cite a perfectly valid snapshot and
-- still carry an arbitrary, wrong functional amount.
--
-- Fix: recompute the expected functional amount with exact NUMERIC
-- arithmetic (never float8) using the snapshot's rate and both currencies'
-- minor-unit exponents, rounding with the same HALF_EVEN (banker's)
-- rounding used by src/lib/money/decimal.ts#divideRounded, and reject the
-- insert if it does not match exactly. Snapshots themselves are untouched:
-- no UPDATE is issued against exchange_rate_snapshots, no deletion
-- semantics change (still ON DELETE no action, so a referenced snapshot can
-- never be removed), and tenant/shared rate-scope rules are unchanged.
--
-- A second gap closed in the same migration: the rate/identity/currency/
-- scope/effective-date/provenance fields of exchange_rate_snapshots were not
-- database-enforced immutable, so a snapshot already cited by a posted line
-- could be edited in place after the fact (rewriting history without
-- touching journal_entry_lines at all). A BEFORE UPDATE guard, mirroring the
-- journal_entries guard in migration 0003, now rejects any change to those
-- fields; the only allowed UPDATE is clearing created_by_user_id to NULL
-- (the existing user-deletion anonymization path, already expressed as
-- ON DELETE SET NULL on that foreign key).

-- tharaa_round_half_even takes an exact numerator/denominator pair (both
-- already-exact NUMERICs built only from integer minor units and the
-- snapshot's fixed-scale rate -- never from a prior "/" division) and
-- performs the floor-division and tie check itself via div()/mod(), which
-- are exact for finite-precision NUMERIC operands. This avoids relying on
-- the NUMERIC "/" operator's result scale (rscale) for the division that
-- feeds the HALF_EVEN tie check, matching the integer quotient/remainder
-- approach of src/lib/money/decimal.ts#divideRounded exactly.
CREATE OR REPLACE FUNCTION tharaa_round_half_even(p_numerator numeric, p_denominator numeric)
RETURNS bigint LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
  v_num numeric := p_numerator;
  v_den numeric := p_denominator;
  v_q numeric;
  v_r2 numeric;
BEGIN
  IF v_den = 0 THEN
    RAISE EXCEPTION 'tharaa_round_half_even: denominator must not be zero';
  END IF;
  IF v_den < 0 THEN
    v_den := -v_den;
    v_num := -v_num;
  END IF;
  IF v_num < 0 THEN
    RAISE EXCEPTION 'tharaa_round_half_even only supports non-negative amounts';
  END IF;

  v_q := div(v_num, v_den);          -- exact truncating quotient; num,den >= 0 so trunc = floor
  v_r2 := (v_num - v_q * v_den) * 2; -- exact remainder * 2, compared against the (also exact) denominator

  IF v_r2 < v_den THEN
    RETURN v_q::bigint;
  ELSIF v_r2 > v_den THEN
    RETURN (v_q + 1)::bigint;
  ELSIF mod(v_q::bigint, 2) = 0 THEN
    RETURN v_q::bigint; -- exactly .5, round to even
  ELSE
    RETURN (v_q + 1)::bigint;
  END IF;
END;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION tharaa_trg_journal_line_validate()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  v_base char(3);
  v_archived timestamptz;
  v_snap record;
  v_mu_line smallint;
  v_mu_base smallint;
  v_numerator numeric;
  v_denominator numeric;
  v_expected bigint;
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
    SELECT base_currency, quote_currency, tenant_id, rate INTO v_snap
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

    SELECT minor_unit INTO v_mu_line FROM currencies WHERE code = NEW.currency;
    SELECT minor_unit INTO v_mu_base FROM currencies WHERE code = v_base;

    -- 10^n via exact numeric exponentiation (numeric ^ numeric with an
    -- integer-valued exponent is computed exactly by Postgres, unlike the
    -- double-precision power() function -- no floating point is used).
    IF v_snap.base_currency = NEW.currency THEN
      -- rate = units of v_snap.quote_currency (= v_base) per 1 unit of NEW.currency: multiply.
      v_numerator := NEW.amount_minor::numeric * v_snap.rate * (10::numeric ^ v_mu_base::numeric);
      v_denominator := (10::numeric ^ v_mu_line::numeric);
    ELSE
      -- rate = units of v_snap.quote_currency (= NEW.currency) per 1 unit of v_base: divide.
      v_numerator := NEW.amount_minor::numeric * (10::numeric ^ v_mu_base::numeric);
      v_denominator := v_snap.rate * (10::numeric ^ v_mu_line::numeric);
    END IF;
    v_expected := tharaa_round_half_even(v_numerator, v_denominator);

    IF v_expected <> NEW.functional_amount_minor THEN
      RAISE EXCEPTION 'functional amount % does not match the % -> % conversion at the referenced rate (expected %)',
        NEW.functional_amount_minor, NEW.currency, v_base, v_expected
        USING ERRCODE = '23514', CONSTRAINT = 'journal_line_fx_amount_exact';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- Historical snapshots are immutable: a snapshot's identity, currency pair,
-- scope (tenant_id: shared vs. tenant-owned), rate, effective date and
-- provenance (source/source_reference/created_at) can never be edited in
-- place once written. The single allowed mutation is clearing
-- created_by_user_id to NULL -- the existing anonymization transition that
-- already happens via ON DELETE SET NULL when the creating user is removed
-- -- and a true no-op update (all columns unchanged) is allowed too. This
-- mirrors the same before/after-column-comparison invariant used by
-- tharaa_trg_journal_entries_guard (migration 0003). Deletion is untouched:
-- a snapshot referenced by a posted line is still protected only by the
-- ordinary ON DELETE no action foreign key from journal_entry_lines, and an
-- unreferenced snapshot can still be deleted normally.
CREATE OR REPLACE FUNCTION tharaa_trg_exchange_rate_snapshots_guard()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.base_currency IS DISTINCT FROM OLD.base_currency
     OR NEW.quote_currency IS DISTINCT FROM OLD.quote_currency
     OR NEW.rate IS DISTINCT FROM OLD.rate
     OR NEW.effective_at IS DISTINCT FROM OLD.effective_at
     OR NEW.source IS DISTINCT FROM OLD.source
     OR NEW.source_reference IS DISTINCT FROM OLD.source_reference
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'exchange-rate snapshots are immutable once written; post a new snapshot instead'
      USING ERRCODE = '23514', CONSTRAINT = 'exchange_rate_snapshots_immutable';
  END IF;

  IF NEW.created_by_user_id IS DISTINCT FROM OLD.created_by_user_id AND NEW.created_by_user_id IS NOT NULL THEN
    RAISE EXCEPTION 'exchange_rate_snapshots.created_by_user_id may only be cleared (anonymized), not reassigned'
      USING ERRCODE = '23514', CONSTRAINT = 'exchange_rate_snapshots_immutable';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER exchange_rate_snapshots_guard
  BEFORE UPDATE ON exchange_rate_snapshots
  FOR EACH ROW EXECUTE FUNCTION tharaa_trg_exchange_rate_snapshots_guard();
