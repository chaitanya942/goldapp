// lib/financePerformance.js — Finance performance: how long each payment
// request waits in an employee's queue before it is actioned, from CRM data.
//
// FINAL PAYMENT ONLY. The clock starts when the bill lands in the CRM's
// FINAL_PAYMENT_PENDING bucket and stops when finance pays it. Bucket entry =
// the CRM's "Final Payment Pending" Notification (sent to every finance user
// the moment the bill enters the bucket — one burst, same timestamp); the
// latest one before the payment is used. Fallback when none exists: the
// penny-drop row's CREATED time (not updated_at — skipped penny drops were
// bulk-edited on 9 Dec 2026, after their payments). Release payments are NOT a
// start point: on takeovers they often come before estimation / quotation.
// Bank confirmation is shown apart (RazorpayX only). Both payout modes count:
// RazorpayX, and manual bank transfers (processor OFFLINE) — from Dec 2026
// finance pays almost every bill manually (Dec 1–9: 1,215 manual vs 2
// RazorpayX). The CRM records no employee on manual transfers, so those bills
// are timed but not attributed. Penny drop and release payments are not measured.
//
// `view_bill_min` / `first_click_min` come from the CRM's AuditTrails log
// (null until the CRM logs those events). Data from 15 Jun 2026 (New CRM go-live).

import postgres from 'postgres'
import { createClient } from '@supabase/supabase-js'
import { newCrmOptsForPostgresPkg } from './newCrmPg'
import { buildBranchResolver } from './branchNameResolver'

export const FINANCE_DATA_START = '2026-06-15'
export const REQUEST_TYPES = {
  FINAL_PAYMENT: 'Final payment',
}

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder',
)


async function crmCases(from, to) {
  const sql = postgres({
    host: process.env.NEW_CRM_DB_HOSTNAME || process.env.NEW_CRM_DB_HOST,
    port: parseInt(process.env.NEW_CRM_DB_PORT || '5432', 10),
    database: process.env.NEW_CRM_DB_NAME,
    username: process.env.NEW_CRM_DB_USER,
    password: process.env.NEW_CRM_DB_PASSWORD,
    ...newCrmOptsForPostgresPkg(), connect_timeout: 10, max: 1,
  })
  // Window on the ACTION time, by IST day. Timestamps are UTC (no tz).
  const inWin = (col) => `${col} >= $1::date - interval '1 day' AND ${col} < $2::date + interval '1 day'
    AND ((${col} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date`
  try {
    return await sql.unsafe(`
      WITH x AS (
        -- Entered FINAL_PAYMENT_PENDING = the "Final Payment Pending" notification.
        SELECT 'FINAL_PAYMENT' AS req, p.id AS pay_id, p.transaction_id, p.employee_id AS emp,
               COALESCE(fpn.at, pd.at) AS landed, p.created_at AS actioned,
               CASE WHEN p.processor = 'RAZORPAY' AND p.status IN ('COMPLETED','CONFIRMED') THEN p.updated_at END AS bank_done,
               p.status::text AS status, p.utr, p.processor::text AS processor,
               CASE WHEN fpn.at IS NOT NULL THEN 'Final Payment Pending notification → paid'
                    ELSE 'Penny drop raised → paid (no Final Payment Pending notification)' END AS basis
        FROM "Payment" p
        LEFT JOIN LATERAL (SELECT MAX(n.created_at) AS at FROM "Notification" n
                           WHERE n.transaction_id = p.transaction_id AND n.title = 'Final Payment Pending' AND n.created_at <= p.created_at) fpn ON true
        LEFT JOIN LATERAL (SELECT MAX(q.created_at) AS at FROM "Payment" q
                           WHERE q.transaction_id = p.transaction_id AND q.type = 'PENNY_DROP' AND q.created_at <= p.created_at) pd ON true
        WHERE p.type = 'FINAL_PAYMENT' AND p.processor IN ('RAZORPAY','OFFLINE') AND p.action = 'DEBITED' AND ${inWin('p.created_at')}
      )
      , y AS (
        -- CRM activity log (AuditTrails, see docs/crm/finance-activity-logging-request.md).
        -- Empty today; once the CRM logs these events they override the
        -- inferred queue time and fill the view-bill / first-click columns.
        SELECT x.*,
               COALESCE(au.queued, x.landed) AS landed2, au.viewed, au.clicked,
               CASE WHEN au.queued IS NOT NULL THEN 'Logged: request queued → actioned' ELSE x.basis END AS basis2
        FROM x
        LEFT JOIN LATERAL (
          SELECT MIN(a.created_at) FILTER (WHERE a.action = 'PAYMENT_REQUEST_QUEUED') AS queued,
                 MIN(a.created_at) FILTER (WHERE a.action = 'PAYMENT_BILL_VIEWED')   AS viewed,
                 MIN(a.created_at) FILTER (WHERE a.action = 'PAYMENT_ACTION_CLICKED') AS clicked
          FROM "AuditTrails" a
          WHERE a.payload->>'transaction_id' = x.transaction_id AND a.payload->>'request_type' = x.req
            AND a.created_at <= x.actioned + interval '1 minute'
        ) au ON true
      )
      SELECT x.req, x.status, x.utr, x.processor, x.basis2 AS basis,
             to_char((x.landed2  AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS landed_ist,
             to_char((x.actioned AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS') AS actioned_ist,
             ((x.actioned AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')::date::text AS day,
             ROUND((EXTRACT(EPOCH FROM x.actioned - x.landed2) / 60.0)::numeric, 2)::float AS wait_min,
             ROUND((EXTRACT(EPOCH FROM x.viewed  - x.landed2) / 60.0)::numeric, 2)::float AS view_bill_min,
             ROUND((EXTRACT(EPOCH FROM x.clicked - x.landed2) / 60.0)::numeric, 2)::float AS first_click_min,
             ROUND((EXTRACT(EPOCH FROM x.bank_done - x.actioned) / 60.0)::numeric, 2)::float AS bank_min,
             (SELECT COUNT(*) FROM "File" f WHERE f.payment_id = x.pay_id)::int AS screenshots,
             t.code, t.transaction_type::text AS txn_type, b.name AS branch,
             x.emp AS emp_code, TRIM(COALESCE(e.first_name,'') || ' ' || COALESCE(e.last_name,'')) AS emp_name,
             e.designation, e.role::text AS emp_role
      FROM y x
      JOIN "Transaction" t ON t.id = x.transaction_id
      LEFT JOIN "Branch" b ON b.id = t.branch_id
      LEFT JOIN "Employee" e ON e.emp_id = x.emp`, [from, to])
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {})
  }
}

const cache = new Map()
const CACHE_MS = 2 * 60 * 1000

async function casesFor(from, to) {
  const key = `${from}|${to}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data
  const [rows, { data: branches }] = await Promise.all([crmCases(from, to), supabase.from('branches').select('name, region, state')])
  const resolve = buildBranchResolver(branches || [])
  const data = rows.map(r => {
    const b = r.branch ? resolve(r.branch) : { name: '—', region: null }
    const manual = r.processor === 'OFFLINE'
    const financeActor = isFinanceEmployee(r.emp_role, r.designation)
    return {
      ...r,
      branch: b.name, region: b.region || 'Unassigned',
      mode: manual ? 'Manual transfer' : 'RazorpayX',
      // Manual transfers carry no employee in the CRM — counted, not attributed.
      finance_actor: financeActor, manual,
      employee: r.emp_code ? `${r.emp_name || r.emp_code} (${r.emp_code})` : (manual ? 'Not recorded (manual transfer)' : 'Not recorded'),
      // Clock skew / out-of-order events → no valid queue time.
      wait_min: r.wait_min != null && r.wait_min >= 0 ? r.wait_min : null,
    }
  })
  cache.set(key, { at: Date.now(), data })
  if (cache.size > 20) cache.delete(cache.keys().next().value)
  return data
}

// Finance team = payments-processing staff, identified by DESIGNATION, not the
// `role` column (the same "Finance Executive" / "Executive Accounts Payable"
// appears under both role=ACCOUNTS and role=BRANCH in the CRM). Branch roles
// (Branch Manager, BDE, …) are excluded.
export function isFinanceEmployee(role, designation) {
  const d = String(designation || '')
  if (/finance|accounts\s*payable|accounts\s*executive|accounts\s*manager|\baccountant\b/i.test(d)) return true
  return String(role || '').toUpperCase() === 'ACCOUNTS'
}

const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const p90 = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(s.length * 0.9))] }
const round = (v) => (v == null ? null : Math.round(v * 10) / 10)

function summarize(list, keyFn) {
  const groups = new Map()
  for (const r of list) {
    const k = keyFn(r)
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(r)
  }
  return [...groups].map(([key, rs]) => {
    const w = rs.map(r => r.wait_min).filter(v => v != null)
    const vb = rs.map(r => r.view_bill_min).filter(v => v != null && v >= 0)
    const fc = rs.map(r => r.first_click_min).filter(v => v != null && v >= 0)
    return {
      key, count: rs.length, timed: w.length,
      avg_min: round(w.length ? w.reduce((s, v) => s + v, 0) / w.length : null),
      median_min: round(median(w)), p90_min: round(p90(w)), max_min: round(w.length ? Math.max(...w) : null),
      over10: w.filter(v => v > 10).length, over15: w.filter(v => v > 15).length, over20: w.filter(v => v > 20).length,
      view_bill_median_min: round(median(vb)), first_click_median_min: round(median(fc)),
      designation: rs[0].designation || null,
    }
  }).sort((a, b) => b.count - a.count)
}

// filters: { types:[], employee, branch, region, txnType, minMinutes }
export async function buildFinancePerformance({ from, to, filters = {}, allowedRegions = null, caseLimit = 500 }) {
  const raw = await casesFor(from, to)
  // Finance work only: RazorpayX payouts by a non-finance employee (e.g. a
  // stray Branch Manager) are dropped; manual transfers (no employee recorded,
  // always finance's own bank transfer) are kept.
  const all = raw.filter(r => r.finance_actor || r.manual)
  const allowed = allowedRegions ? new Set(allowedRegions) : null
  const f = filters
  const list = all.filter(r =>
    (!allowed || allowed.has(r.region)) &&
    (!f.types?.length || f.types.includes(r.req)) &&
    (!f.employee || r.employee === f.employee) &&
    (!f.branch || r.branch === f.branch) &&
    (!f.region || r.region === f.region) &&
    (!f.txnType || r.txn_type === f.txnType) &&
    (!f.minMinutes || (r.wait_min != null && r.wait_min > f.minMinutes)))
  const scope = all.filter(r => !allowed || allowed.has(r.region))
  const uniq = (fn) => [...new Set(scope.map(fn).filter(Boolean))].sort()
  return {
    from, to, request_types: REQUEST_TYPES,
    totals: summarize(list, () => 'All')[0] || { count: 0 },
    by_type: summarize(list, r => r.req),
    by_mode: summarize(list, r => r.mode),
    by_employee: summarize(list.filter(r => r.finance_actor), r => r.employee),
    cases: list.sort((a, b) => (b.wait_min ?? -1) - (a.wait_min ?? -1)).slice(0, caseLimit),
    case_count: list.length,
    options: { employees: uniq(r => r.finance_actor ? r.employee : null), branches: uniq(r => r.branch), regions: uniq(r => r.region), txnTypes: uniq(r => r.txn_type) },
    _all: list,   // for CSV export (stripped by the route for JSON responses)
  }
}
