// Who can see the Walk-in Outcomes panel (dashboard → Walk-in Analysis) and
// /api/walkin-outcomes. A named allowlist, not a role: the panel was built for
// these people specifically. Plain module (no 'use client') so both the client
// component and the API route can import it — see lib/jarvisAccess.js.

export const WALKIN_OUTCOME_EMAILS = [
  'chaitanya@whitegold.money',
  'sreenidhi@whitegold.money',
  'shankar@whitegold.money',
  'saleshead@whitegold.money',        // Mithun Shetty
  'director.sales@whitegold.money',   // Mithun Shetty
]

export function canSeeWalkinOutcomes(email) {
  return WALKIN_OUTCOME_EMAILS.includes(String(email || '').trim().toLowerCase())
}
