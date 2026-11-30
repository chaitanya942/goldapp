// GET /api/walkin-outcomes?from=YYYY-MM-DD&to=YYYY-MM-DD
//
// Walk-in outcomes on the CRM's own definitions (walk-ins, bills, walkout,
// pending physical / release by stage, invalid walk-ins) plus walkout →
// re-walk-in insights. See lib/walkinOutcomes.js. Restricted to the named
// accounts in lib/walkinOutcomesAccess.js — role alone (even super_admin) is
// not enough.

import { requireAuth } from '../../../lib/apiAuth'
import { canSeeWalkinOutcomes } from '../../../lib/walkinOutcomesAccess'
import { buildWalkinOutcomes } from '../../../lib/walkinOutcomes'
import { OTP_DATA_START } from '../../../lib/otpChannels'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '')
const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10)
const MAX_DAYS = 92

const cache = new Map()
const CACHE_MS = 60_000

export async function GET(req) {
  const auth = await requireAuth(req, { requiredRoles: null })
  if (!auth.ok) return auth.response
  if (!canSeeWalkinOutcomes(auth.profile?.email || auth.user?.email)) {
    return Response.json({ error: 'Not authorized.' }, { status: 403 })
  }

  const { searchParams } = new URL(req.url)
  const today = istToday()
  let from = isDate(searchParams.get('from')) ? searchParams.get('from') : today
  let to   = isDate(searchParams.get('to'))   ? searchParams.get('to')   : from
  if (from < OTP_DATA_START) from = OTP_DATA_START
  if (to > today) to = today
  if (to < from) return Response.json({ error: 'Pick a valid date range.' }, { status: 400 })
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > MAX_DAYS) {
    return Response.json({ error: `Pick a range of ${MAX_DAYS} days or less.` }, { status: 400 })
  }

  const key = `${from}|${to}`
  const hit = cache.get(key)
  if (hit && Date.now() - hit.ts < CACHE_MS) return Response.json({ ...hit.data, cached: true })

  try {
    const data = await buildWalkinOutcomes({ from, to })
    cache.set(key, { data, ts: Date.now() })
    if (cache.size > 40) cache.delete(cache.keys().next().value)
    return Response.json(data)
  } catch (e) {
    return Response.json({ error: `Walk-in outcomes unavailable: ${e.message}` }, { status: 502 })
  }
}
