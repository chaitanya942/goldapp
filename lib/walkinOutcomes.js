// lib/walkinOutcomes.js — what happened to every CRM walk-in in a date range,
// per branch, on the CRM dashboard's own definitions so the numbers match it:
//
//   • Jarvis    — camera walk-ins (group count) for the branch, Sundays
//                 excluded — same source and rules as Walk-in Analysis.
//   • Walk-ins  — Transactions created in the range (IST) of type PHYSICAL_GOLD
//                 or RELEASED_GOLD. The two "invalid" types (takeover without
//                 pledge, enquiry without gold) are counted separately. No
//                 duplicate removal — same as the CRM.
//   • Bills     — final payments (FINAL_PAYMENT, COMPLETED/CONFIRMED) made in
//                 the range = walk-ins of the range paid within it + earlier
//                 walk-ins that came back and paid in it (re-walk-in bills).
//   • Each walk-in lands in exactly one outcome: billed, walkout (CRM status
//     WALKOUT), or pending — split physical / release and by current stage. A
//     walk-in paid only after the range counts as pending ("Paid after period").
//
// Walkout → re-walk-in: a walkout in the range is a same-day re-walk-in when
// the customer came back that day — either the CRM re-walk-in flow
// (Walkout.is_rewalkin, walkin_at same day) or the branch opening a new
// transaction for the same customer later that day. Re-walk-ins on a later
// day are listed separately. Walkout reasons = Walkout.maker_status.
//
// Branch: CRM branch names resolved onto the branches master (same canonical
// UPPERCASE, state-prefixed names as Jarvis / Walk-in Analysis). State: the
// CRM branch name prefix (KA-/AP-/TS-/KL-), else the CRM State row.

import postgres from 'postgres'
import { createClient } from '@supabase/supabase-js'
import { newCrmOptsForPostgresPkg } from './newCrmPg'
import { buildBranchResolver } from './branchNameResolver'
import { mergeFootfallRows } from './jarvisFootfallData'
import { selectAllRows } from './supabaseAll'

const supabase = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL || 'https://placeholder.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY || 'placeholder',
)

const IST_TS = (col) => `((${col} AT TIME ZONE 'UTC') AT TIME ZONE 'Asia/Kolkata')`
// Prefix first (reliable), then the CRM State table via Branch.state_id — the
// unprefixed Bangalore branches (RT NAGAR, JP NAGAR phase…) have a NULL
// Branch.state but a state_id — then the legacy Branch.state text.
const STATE_SQL = `COALESCE(substring(b.name from '^([A-Z]{2})-'), s.code, b.state, 'Unknown')`
const BRANCH_JOIN = (tid) => `LEFT JOIN "Branch" b ON b.id = ${tid}.branch_id LEFT JOIN "State" s ON s.id = b.state_id`
const FINAL_PAID = (tid) => `(SELECT MIN(${IST_TS('p.created_at')}) FROM "Payment" p
   WHERE p.transaction_id = ${tid} AND p.type = 'FINAL_PAYMENT' AND p.status IN ('COMPLETED','CONFIRMED'))`

export const INVALID_TYPES = ['TAKEOVER_ENQUIRY_WITHOUT_PLEDGE', 'ENQUIRY_WITHOUT_GOLD']

const day  = (ts) => (ts ? String(ts).slice(0, 10) : null)
const hhmm = (ts) => (ts ? String(ts).slice(11, 16) : null)
const STATUS_LABEL = { WALKIN: 'Still at walk-in', PENDING: 'Reason pending', RNR: 'RNR' }
const label = (s) => STATUS_LABEL[s] || String(s || '').toLowerCase().replace(/_/g, ' ')
  .replace(/^\w/, c => c.toUpperCase()).replace(/\bkyc\b/g, 'KYC')
const isSunday = (d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 0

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
  // IST timestamps come back as naive text so the JS side never re-zones them.
  const asText = (col) => `to_char(${col}, 'YYYY-MM-DD"T"HH24:MI:SS')`
  try {
    const [walkins, rewalkinBills, walkouts] = await Promise.all([
      sql.unsafe(`
        SELECT t.id, t.code, t.customer_id, b.name AS branch, ${STATE_SQL} AS state,
               t.transaction_type::text AS type, t.status::text AS status,
               ${asText(IST_TS('t.created_at'))} AS created, ${asText(FINAL_PAID('t.id'))} AS paid
        FROM "Transaction" t ${BRANCH_JOIN('t')}
        WHERE ${win('t.created_at')}`, [from, to]),
      sql.unsafe(`
        SELECT t.code, b.name AS branch, ${STATE_SQL} AS state
        FROM "Payment" p JOIN "Transaction" t ON t.id = p.transaction_id ${BRANCH_JOIN('t')}
        WHERE p.type = 'FINAL_PAYMENT' AND p.status IN ('COMPLETED','CONFIRMED') AND ${win('p.created_at')}
          AND ${IST_TS('t.created_at')}::date < $1::date
        GROUP BY t.id, t.code, b.name, b.state, s.code`, [from, to]),
      sql.unsafe(`
        SELECT w.is_rewalkin, w.maker_status::text AS reason,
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
  const [{ walkins, rewalkinBills, walkouts }, { data: branchMeta }, footfall] = await Promise.all([
    crmRows(from, to),
    supabase.from('branches').select('name, region, state'),
    selectAllRows(() => supabase.from('jarvis_footfall').select('*').gte('footfall_date', from).lte('footfall_date', to)
      .order('footfall_date').order('store_code')).catch(() => []),
  ])
  const resolve = buildBranchResolver(branchMeta || [])
  const canon = (raw) => (raw ? resolve(raw).name : 'Unassigned')
  const inRange = (d) => d && d >= from && d <= to

  const branches = new Map()
  const B = (name, state) => {
    let r = branches.get(name)
    if (!r) {
      r = {
        branch: name, state: state || name.match(/^([A-Z]{2})-/)?.[1] || 'Unknown',
        jarvis: 0, walkins: 0, bills: 0, billed_from_walkins: 0, rewalkin_bills: 0,
        walkout: 0, pending_physical: 0, pending_release: 0, takeover_without_pledge: 0, enquiry_without_gold: 0,
        walkouts_logged: 0, same_day_rewalkins: 0, same_day_billed: 0, same_day_walked_out_again: 0, same_day_pending: 0,
        later_rewalkins: 0, later_billed: 0,
      }
      branches.set(name, r)
    } else if (r.state === 'Unknown' && state && state !== 'Unknown') r.state = state
    return r
  }
  const stages = { physical: new Map(), release: new Map() }
  const reasons = new Map()
  // counts keyed by canonical branch; the client sums them for whatever is shown
  const bump = (m, stage, branch) => { const r = m.get(stage) || m.set(stage, { stage, counts: {} }).get(stage); r.counts[branch] = (r.counts[branch] || 0) + 1 }

  for (const w of walkins) {
    const name = canon(w.branch)
    const s = B(name, w.state)
    if (w.type === 'TAKEOVER_ENQUIRY_WITHOUT_PLEDGE') { s.takeover_without_pledge++; continue }
    if (w.type === 'ENQUIRY_WITHOUT_GOLD') { s.enquiry_without_gold++; continue }
    s.walkins++
    if (inRange(day(w.paid))) { s.billed_from_walkins++; continue }
    if (w.status === 'WALKOUT') { s.walkout++; continue }
    const kind = w.type === 'RELEASED_GOLD' ? 'release' : 'physical'
    kind === 'release' ? s.pending_release++ : s.pending_physical++
    bump(stages[kind], w.paid ? 'Paid after period' : label(w.status), name)
  }
  for (const r of rewalkinBills) B(canon(r.branch), r.state).rewalkin_bills++

  // Jarvis camera walk-ins (group count), Sundays excluded — as Walk-in Analysis.
  for (const r of mergeFootfallRows({ branches: branchMeta || [], footfall, newRows: null, from, to })) {
    if (r.footfall == null || isSunday(r.date)) continue
    B(r.branch).jarvis += Number(r.group) || 0
  }

  // ── Walkout → re-walk-in ────────────────────────────────────────────────
  const outcome = (status, paid) => paid ? (inRange(day(paid)) ? 'Billed' : 'Billed later')
    : status === 'WALKOUT' ? 'Walked out again' : 'Pending'
  const rewalkins = []
  for (const w of walkouts) {
    const name = canon(w.branch)
    if (inRange(day(w.walked_out))) {
      B(name, w.state).walkouts_logged++
      bump(reasons, label(w.reason || 'PENDING'), name)
    }
    if (!w.is_rewalkin || !w.came_back || !inRange(day(w.came_back))) continue
    const sameDay = day(w.walked_out) === day(w.came_back)
    rewalkins.push({
      state: B(name, w.state).state, branch: name, code: w.code, new_code: null,
      date: day(w.came_back), walked_in: hhmm(w.created),
      walked_out: sameDay ? hhmm(w.walked_out) : `${day(w.walked_out)} ${hhmm(w.walked_out)}`,
      came_back: hhmm(w.came_back), same_day: sameDay,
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
      const name = canon(back.branch)
      rewalkins.push({
        state: B(name, back.state).state, branch: name, code: out.code, new_code: back.code,
        date: day(back.created), walked_in: hhmm(out.created), walked_out: null, came_back: hhmm(back.created), same_day: true,
        outcome: outcome(back.status, back.paid), recorded: 'New transaction',
      })
    }
  }
  for (const r of rewalkins) {
    const s = branches.get(r.branch)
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

  for (const s of branches.values()) s.bills = s.billed_from_walkins + s.rewalkin_bills
  const rows = [...branches.values()]
    .filter(s => s.jarvis || s.walkins || s.bills || s.takeover_without_pledge || s.enquiry_without_gold || s.walkouts_logged)
    .sort((a, b) => a.state.localeCompare(b.state) || b.walkins - a.walkins || a.branch.localeCompare(b.branch))
  const listOf = (m) => [...m.values()].sort((a, b) =>
    Object.values(b.counts).reduce((x, y) => x + y, 0) - Object.values(a.counts).reduce((x, y) => x + y, 0))

  return {
    from, to, branches: rows,
    pending_stages: { physical: listOf(stages.physical), release: listOf(stages.release) },
    walkout_reasons: listOf(reasons),
    rewalkins,
  }
}
