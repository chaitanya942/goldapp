-- ─────────────────────────────────────────────────────────────────────────────
-- process_pipeline_attachments v4 — Monday arrivals take Saturday purchases
-- ─────────────────────────────────────────────────────────────────────────────
-- v3 matched bills on purchase_date = pipeline_arrival_date - 1 day. Bangalore
-- gold arrives the next WORKING day (Sunday skipped), so a Monday-arrival
-- booking looked for SUNDAY purchases, found none, and never attached
-- Saturday's bills (28 Nov 2026: Augmont 1800 g arriving 30 Nov sat at
-- 109.39 g owed while Bommanahalli 56.80 g / Kaikondrahalli / Sunkadakatte
-- stayed unbooked all evening).
--
-- v4 changes ONLY the purchase-date window: purchase_date in
--   [previous working day before arrival, arrival - 1]
-- i.e. arrival Mon → Sat + Sun purchases; any other day → the day before.
-- Everything else is v3 verbatim: live gap recompute, NO OVERSHOOT, FIFO,
-- pipeline_remaining_g > 0 lock, Bangalore-only, FOR UPDATE SKIP LOCKED.
--
-- Idempotent. Safe to re-run. The next CRM sync tick (≤ 60 s) applies it.
-- ─────────────────────────────────────────────────────────────────────────────

BEGIN;

DROP FUNCTION IF EXISTS process_pipeline_attachments();
CREATE OR REPLACE FUNCTION process_pipeline_attachments()
RETURNS TABLE (
  booking_id      UUID,
  bills_attached  INT,
  weight_attached NUMERIC,
  overshoot_g     NUMERIC
) AS $$
DECLARE
  booking          RECORD;
  bill             RECORD;
  attached_net     NUMERIC;
  remaining_eff    NUMERIC;
  attached_count   INT;
  attached_weight  NUMERIC;
  pdate_from       DATE;
  pdate_to         DATE;
  gain_factor      NUMERIC;
BEGIN
  FOR booking IN
    SELECT q.id, q.weight, COALESCE(q.gain_rate, 0) AS gain_rate,
           q.pipeline_region, q.pipeline_arrival_date
    FROM cal_quotas q
    WHERE q.pipeline_remaining_g > 0
      AND q.status = 'booked'
      AND q.pipeline_arrival_date IS NOT NULL
      AND q.pipeline_region = 'Bangalore'
    ORDER BY q.pipeline_arrival_date ASC, q.created_at ASC
  LOOP
    gain_factor := 1 + booking.gain_rate;

    -- Live gap recompute from real attached weight.
    SELECT COALESCE(SUM(p.net_weight), 0) INTO attached_net
      FROM purchases p
     WHERE p.booking_id = booking.id
       AND p.is_deleted = false;

    remaining_eff := GREATEST(0, booking.weight - attached_net * gain_factor);

    -- Already fully sourced (or over-sourced via a manual attach): sync the
    -- counter and skip — never attach more.
    IF remaining_eff <= 0 THEN
      UPDATE cal_quotas
         SET pipeline_remaining_g = 0, pipeline_attached_at = now()
       WHERE id = booking.id;
      CONTINUE;
    END IF;

    attached_count  := 0;
    attached_weight := 0;
    -- Purchases that arrive on this date: the day before, or for a Monday
    -- arrival (Sunday skipped) Saturday + Sunday.
    pdate_to   := booking.pipeline_arrival_date - 1;
    pdate_from := booking.pipeline_arrival_date
                  - CASE WHEN EXTRACT(DOW FROM booking.pipeline_arrival_date) = 1 THEN 2 ELSE 1 END;

    FOR bill IN
      SELECT p.id, p.net_weight
      FROM purchases p
      JOIN branches b ON b.name = p.branch_name
      WHERE p.booking_id IS NULL
        AND p.is_deleted = false
        AND p.crm_status = 'approved'
        AND b.region    = booking.pipeline_region
        AND p.purchase_date BETWEEN pdate_from AND pdate_to
      ORDER BY p.purchase_date ASC, p.created_at ASC, p.id ASC
      FOR UPDATE SKIP LOCKED
    LOOP
      EXIT WHEN remaining_eff <= 0.0001;
      -- NO OVERSHOOT: skip any bill whose effective weight exceeds the gap.
      CONTINUE WHEN bill.net_weight * gain_factor > remaining_eff + 0.0001;

      UPDATE purchases
         SET booking_id = booking.id, booked_at = now()
       WHERE id = bill.id;

      attached_count  := attached_count + 1;
      attached_weight := attached_weight + bill.net_weight;
      remaining_eff   := remaining_eff - bill.net_weight * gain_factor;

      INSERT INTO cal_quota_pipeline_attachments
        (booking_id, purchase_id, bill_net_wt_g, pipeline_remaining_before, pipeline_remaining_after, overshoot_g, reason)
      VALUES (booking.id, bill.id, bill.net_weight,
              remaining_eff + bill.net_weight * gain_factor, GREATEST(0, remaining_eff), 0, 'auto_attach');
    END LOOP;

    -- Always sync the cached counter; gain_realized_g is left untouched.
    UPDATE cal_quotas
       SET pipeline_remaining_g = GREATEST(0, remaining_eff), pipeline_attached_at = now()
     WHERE id = booking.id;

    IF attached_count > 0 THEN
      booking_id      := booking.id;
      bills_attached  := attached_count;
      weight_attached := attached_weight;
      overshoot_g     := 0;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

GRANT EXECUTE ON FUNCTION process_pipeline_attachments() TO authenticated;
GRANT EXECUTE ON FUNCTION process_pipeline_attachments() TO service_role;

COMMIT;
