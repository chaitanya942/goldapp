// lib/walkinOutcomes.js — what happened to every CRM walk-in in a date range,
// on the CRM dashboard's own definitions so the numbers match it exactly:
//
//   • Walk-ins  — Transactions created in the range (IST) of type PHYSICAL_GOLD
//                 or RELEASED_GOLD. The two "invalid" types (takeover without
//                 pledge, enquiry without gold) are counted separately. No
//                 duplicate removal — same as the CRM.
//   • Bills     — final payments (FINAL_PAYMENT, COMPLETED/CONFIRMED) made in
//                 the range = walk-ins of the range paid within it + earlier
//                 walk-ins that came back and paid in it (re-walk-in bills).
//   • Each walk-in lands in exactly one outcome: billed, walkout (CRM status
//     WALKOUT), or pending — split physical / release and by current stage. A
//     walk-in paid only after the range counts as pending ("Paid after").
//
// Walkout → re-walk-in: a walkout in the range is a same-day re-walk-in when
// the customer came back that day — either the CRM re-walk-in flow
// (Walkout.is_rewalkin, walkin_at same day) or the branch opening a new
// transaction for the same customer later that day. Re-walk-ins on a later
// day are listed separately. Walkout reasons = Walkout.maker_status.
//
// State: the CRM branch name prefix (KA-/AP-/TS-/KL-), else the CRM State row.

import postgres from 'postgres'
import { newCrmOptsForPostgresPkg } from './newCrmPg'

const IST_TS = (col) => `((${col} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')`
// Prefix first (reliable), then the CRM State table via Branch.state_id — the
// unprefixed Bangalore branches (RT NAGAR, JP NAGAR phase…) have a NULL
// Branch.state but a state_id — then the legacy Branch.state text.
const STATE_SQL = `COALESCE(substring(b.name from '^([A-Z]{2})-'), s.code, b.state, 'Unknown')`
const BRANCH_JOIN = (tid) => `LEFT JOIN "Branch" b ON b.id = ${tid}.branch_id LEFT JOIN "State" s ON s.id = b.state_id`
const FINAL_PAID = (tid) => `(SELECT MIN(${IST_TS('p.created_at')}) FROM "Payment" p
   WHERE p.transaction_id = ${tid} AND p.type = 'FINAL_PAYMENT' AND p.status IN ('COMPLETED','CONFIRMED'))`

export const INVALID_TYPES = ['TAKEOVER_ENQUIRY_WITHOUT_PLEDGE', 'ENQUIRY_WITHOUT_GOLD']

const day  = (ts) => (ts ? String(ts instanceof Date ? ts.toISOString() : ts).slice(0, 10) : null)
const hhmm = (ts) => (ts ? String(ts instanceof Date ? ts.toISOString() : ts).slice(11, 16) : null)
const STATUS_LABEL = { WALKIN: 'Still at walk-in', PENDING: 'Reason pending', RNR: 'RNR' }
const label = (s) => STATUS_LABEL[s] || String(s || '').toLowerCase().replace(/_/g, ' ')
  .replace(/^\w/, c => c.toUpperCase()).replace(/\bkyc\b/g, 'KYC')

async function crmRows(from, to) {
  const sql = postgres({
    host: process.env.NEW_CRM_DB_HOSTNAME || process.env.NEW_CRM_DB_HOST,
    port: parseInt(process.env.NEW_CRM_DB_PORT || '5432', 10),
    database: process.env.NEW_CRM_DB_NAME,
    username: process.env.NEW_CRM_DB_USER,
    password: process.env.NEW_CRM_DB_PASSWORD,
    ...newCrmOptsForPostgresPkg(), connect_timeout: 10, max: 1,
  })
  // Pre-filter on raw UTC timestamps (index-friendly), then the exact IST day.
  const win = (col) => `${col} >= $1::date - interval '1 day' AND ${col} < $2::date + interval '1 day' AND ${IST_TS(col)}::date BETWEEN $1::date AND $2::date`
  try {
    // IST timestamps come back as naive 'YYYY-MM-DD HH:MI:SS' text so the JS side never re-zones them.
    const asText = (col) => `to_char(${col}, 'YYYY-MM-DD"T"HH24:MI:SS')`
    const [walkins, rewalkinBills, walkouts] = await Promise.all([
      sql.unsafe(`
        SELECT t.id, t.code, t.customer_id, b.name AS branch, ${STATE_SQL} AS state,
               t.transaction_type::text AS type, t.status::text AS status,
               ${asText(IST_TS('t.created_at'))} AS created, ${asText(FINAL_PAID('t.id'))} AS paid
        FROM "Transaction" t ${BRANCH_JOIN('t')}
        WHERE ${win('t.created_at')}`, [from, to]),
      sql.unsafe(`
        SELECT t.code, b.name AS branch, ${STATE_SQL} AS state,
               ${asText(IST_TS('t.created_at'))} AS created, ${asText('MIN(' + IST_TS('p.created_at') + ')')} AS paid
        FROM "Payment" p JOIN "Transaction" t ON t.id = p.transaction_id ${BRANCH_JOIN('t')}
        WHERE p.type = 'FINAL_PAYMENT' AND p.status IN ('COMPLETED','CONFIRMED') AND ${win('p.created_at')}
          AND ${IST_TS('t.created_at')}::date < $1::date
        GROUP BY t.id, t.code, b.name, b.state, s.code, t.created_at`, [from, to]),
      sql.unsafe(`
        SELECT w.transaction_id, w.is_rewalkin, w.maker_status::text AS reason,
               ${asText(IST_TS('w.walkout_at'))} AS walked_out, ${asText(IST_TS('w.walkin_at'))} AS came_back,
               t.code, t.status::text AS status, b.name AS branch, ${STATE_SQL} AS state,
               ${asText(IST_TS('t.created_at'))} AS created, ${asText(FINAL_PAID('t.id'))} AS paid
        FROM "Walkout" w JOIN "Transaction" t ON t.id = w.transaction_id ${BRANCH_JOIN('t')}
        WHERE (${win('w.walkout_at')})
           OR (w.is_rewalkin AND w.walkin_at IS NOT NULL AND ${win('w.walkin_at')})`, [from, to]),
    ])
    return { walkins, rewalkinBills, walkouts }
  } finally {
    await sql.end({ timeout: 2 }).catch(() => {})
  }
}

export async function buildWalkinOutcomes({ from, to }) {
  const { walkins, rewalkinBills, walkouts } = await crmRows(from, to)
  const inRange = (d) => d && d >= from && d <= to

  const states = new Map()
  const S = (st) => states.get(st) || states.set(st, {
    state: st, walkins: 0, bills: 0, billed_from_walkins: 0, rewalkin_bills: 0,
    walkout: 0, pending_physical: 0, pending_release: 0, takeover_without_pledge: 0, enquiry_without_gold: 0,
    walkouts_logged: 0, same_day_rewalkins: 0, same_day_billed: 0, same_day_walked_out_again: 0, same_day_pending: 0,
    later_rewalkins: 0, later_billed: 0,
  }).get(st)
  const stages = { physical: new Map(), release: new Map() }
  const bump = (m, stage, st) => { const r = m.get(stage) || m.set(stage, { stage, counts: {} }).get(stage); r.counts[st] = (r.counts[st] || 0) + 1 }

  for (const w of walkins) {
    const s = S(w.state)
    if (w.type === 'TAKEOVER_ENQUIRY_WITHOUT_PLEDGE') { s.takeover_without_pledge++; continue }
    if (w.type === 'ENQUIRY_WITHOUT_GOLD') { s.enquiry_without_gold++; continue }
    s.walkins++
    if (inRange(day(w.paid))) { s.billed_from_walkins++; continue }
    if (w.status === 'WALKOUT') { s.walkout++; continue }
    const kind = w.type === 'RELEASED_GOLD' ? 'release' : 'physical'
    kind === 'release' ? s.pending_release++ : s.pending_physical++
    bump(stages[kind], w.paid ? 'Paid after period' : label(w.status), w.state)
  }
  for (const r of rewalkinBills) S(r.state).rewalkin_bills++
  for (const s of states.values()) s.bills = s.billed_from_walkins + s.rewalkin_bills

  // ── Walkout → re-walk-in ────────────────────────────────────────────────
  const outcome = (status, paid) => paid ? (inRange(day(paid)) ? 'Billed' : 'Billed later')
    : status === 'WALKOUT' ? 'Walked out again' : 'Pending'
  const rewalkins = []
  const reasons = new Map()
  for (const w of walkouts) {
    if (inRange(day(w.walked_out))) {
      S(w.state).walkouts_logged++
      bump(reasons, label(w.reason || 'PENDING'), w.state)
    }
    if (!w.is_rewalkin || !w.came_back || !inRange(day(w.came_back))) continue
    rewalkins.push({
      state: w.state, branch: w.branch, code: w.code, new_code: null,
      date: day(w.came_back), walked_in: hhmm(w.created), walked_out: day(w.walked_out) === day(w.came_back) ? hhmm(w.walked_out) : `${day(w.walked_out)} ${hhmm(w.walked_out)}`,
      came_back: hhmm(w.came_back), same_day: day(w.walked_out) === day(w.came_back),
      outcome: outcome(w.status, w.paid), recorded: 'Re-walk-in',
    })
  }
  // Branch opened a NEW transaction for a customer who walked out earlier the same day.
  const byCustomerDay = new Map()
  for (const w of walkins) {
    const k = `${w.customer_id}|${day(w.created)}`
    ;(byCustomerDay.get(k) || byCustomerDay.set(k, []).get(k)).push(w)
  }
  for (const list of byCustomerDay.values()) {
    if (list.length < 2) continue
    list.sort((a, b) => a.created.localeCompare(b.created))
    for (let i = 0; i < list.length - 1; i++) {
      const out = list[i], back = list[i + 1]
      if (out.status !== 'WALKOUT') continue
      rewalkins.push({
        state: back.state, branch: back.branch, code: out.code, new_code: back.code,
        date: day(back.created), walked_in: hhmm(out.created), walked_out: null, came_back: hhmm(back.created), same_day: true,
        outcome: outcome(back.status, back.paid), recorded: 'New transaction',
      })
    }
  }
  for (const r of rewalkins) {
    const s = S(r.state)
    if (r.same_day) {
      s.same_day_rewalkins++
      if (r.outcome === 'Billed' || r.outcome === 'Billed later') s.same_day_billed++
      else if (r.outcome === 'Walked out again') s.same_day_walked_out_again++
      else s.same_day_pending++
    } else {
      s.later_rewalkins++
      if (r.outcome === 'Billed' || r.outcome === 'Billed later') s.later_billed++
    }
  }
  rewalkins.sort((a, b) => (a.date + a.came_back).localeCompare(b.date + b.came_back))

  const rows = [...states.values()].filter(s => s.walkins || s.bills || s.takeover_without_pledge || s.enquiry_without_gold)
    .sort((a, b) => b.walkins - a.walkins)
  const stageList = (m) => [...m.values()].sort((a, b) =>
    Object.values(b.counts).reduce((x, y) => x + y, 0) - Object.values(a.counts).reduce((x, y) => x + y, 0))

  return {
    from, to, states: rows,
    pending_stages: { physical: stageList(stages.physical), release: stageList(stages.release) },
    rewalkins,
    walkout_reasons: stageList(reasons),
  }
}
