'use client'

// Walk-in Outcomes — rendered inside the dashboard's Walk-in Analysis section
// for the named accounts in lib/walkinOutcomesAccess.js. Follows that section's
// date filter. Data: /api/walkin-outcomes (lib/walkinOutcomes.js), on the CRM
// dashboard's own definitions so the walk-in / bill counts match it.

import { useState, useEffect, useMemo } from 'react'
import { authedFetch } from '../../lib/authedFetch'

const fmtN = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN'))
const fmtP = (a, b) => (b > 0 ? `${(a / b * 100).toFixed(1)}%` : '—')
const COUNT_KEYS = ['walkins', 'bills', 'billed_from_walkins', 'rewalkin_bills', 'walkout', 'pending_physical', 'pending_release',
  'takeover_without_pledge', 'enquiry_without_gold', 'walkouts_logged', 'same_day_rewalkins', 'same_day_billed',
  'same_day_walked_out_again', 'same_day_pending', 'later_rewalkins', 'later_billed']

export default function WalkinOutcomes({ t, isMobile, from, to }) {
  const [state, setState] = useState({ loading: true, data: null, error: null })
  const [picked, setPicked] = useState(null)   // null = all states

  useEffect(() => {
    if (!from || !to) return
    let live = true
    setState(s => ({ ...s, loading: true }))
    ;(async () => {
      try {
        const res = await authedFetch(`/api/walkin-outcomes?from=${from}&to=${to}`)
        const json = await res.json().catch(() => null)
        if (!res.ok || !json) throw new Error(json?.error || `Server error (HTTP ${res.status})`)
        if (live) setState({ loading: false, data: json, error: null })
      } catch (e) { if (live) setState({ loading: false, data: null, error: e.message }) }
    })()
    return () => { live = false }
  }, [from, to])

  const d = state.data
  const allStates = useMemo(() => (d?.states || []).map(s => s.state), [d])
  const rows = useMemo(() => (d?.states || []).filter(s => !picked || picked.has(s.state)), [d, picked])
  const total = useMemo(() => {
    const o = Object.fromEntries(COUNT_KEYS.map(k => [k, 0]))
    for (const r of rows) for (const k of COUNT_KEYS) o[k] += r[k] || 0
    return o
  }, [rows])
  const shown = rows.map(r => r.state)
  const rewalkins = (d?.rewalkins || []).filter(r => !picked || picked.has(r.state))

  const toggle = (st) => setPicked(p => {
    const n = new Set(p || allStates)
    n.has(st) ? n.delete(st) : n.add(st)
    return n.size === allStates.length || n.size === 0 ? null : n
  })

  const pill = (active) => ({
    padding: '5px 12px', borderRadius: 20, border: `1px solid ${active ? t.gold + '80' : t.border}`,
    background: active ? `${t.gold}20` : 'transparent', color: active ? t.gold : t.text3,
    fontSize: 11.5, fontWeight: active ? 700 : 500, cursor: 'pointer', whiteSpace: 'nowrap',
  })
  const th = { padding: isMobile ? '6px 6px' : '8px 10px', textAlign: 'right', fontSize: isMobile ? 9.5 : 10.5, color: t.text3, textTransform: 'uppercase', letterSpacing: '.04em', fontWeight: 700, borderBottom: `1px solid ${t.border}`, whiteSpace: 'nowrap', background: t.card }
  const td = { padding: isMobile ? '6px 6px' : '7px 10px', fontSize: isMobile ? 11.5 : 12.5, color: t.text2, borderBottom: `1px solid ${t.border}`, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
  const tdL = { ...td, textAlign: 'left', color: t.text1, fontWeight: 600 }
  const totalRow = { background: `${t.gold}0c` }
  const card = { background: t.card, border: `1px solid ${t.border}`, borderRadius: 12, overflow: 'hidden', marginTop: 12 }
  const head = (text) => <div style={{ fontSize: 11, color: t.text3, letterSpacing: '.1em', textTransform: 'uppercase', fontWeight: 700, margin: '18px 0 0' }}>{text}</div>
  const Table = ({ cols, children }) => (
    <div style={card}>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{cols.map((c, i) => <th key={c} style={{ ...th, textAlign: i === 0 ? 'left' : 'right' }}>{c}</th>)}</tr></thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </div>
  )
  const stageTable = (list, first = 'Stage') => (
    <Table cols={[first, ...shown, 'Total']}>
      {list.filter(s => shown.some(st => s.counts[st])).map(s => {
        const sum = shown.reduce((a, st) => a + (s.counts[st] || 0), 0)
        return <tr key={s.stage}><td style={tdL}>{s.stage}</td>{shown.map(st => <td key={st} style={td}>{fmtN(s.counts[st] || 0)}</td>)}<td style={{ ...td, fontWeight: 700 }}>{fmtN(sum)}</td></tr>
      })}
    </Table>
  )
  const OUT_COLOR = { 'Billed': t.green, 'Billed later': t.green, 'Walked out again': t.red, 'Pending': t.orange }

  return (
    <div style={{ marginTop: 22, paddingTop: 16, borderTop: `1px dashed ${t.border}` }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <div style={{ fontSize: isMobile ? 12.5 : 13.5, color: t.text2, letterSpacing: '.1em', textTransform: 'uppercase', fontWeight: 700, marginRight: 8 }}>Walk-in Outcomes</div>
        {allStates.length > 1 && <>
          <button onClick={() => setPicked(null)} style={pill(!picked)}>All states</button>
          {allStates.map(st => <button key={st} onClick={() => toggle(st)} style={pill(!!picked && picked.has(st))}>{st}</button>)}
        </>}
      </div>

      {state.error && !d && <div style={{ fontSize: 13, color: t.red, marginTop: 10 }}>Couldn&apos;t load: {state.error}</div>}
      {!d && state.loading && <div style={{ fontSize: 13, color: t.text3, marginTop: 10 }}>Loading…</div>}

      {d && (
        <div style={{ opacity: state.loading ? 0.6 : 1, transition: 'opacity .2s' }}>
          <Table cols={['State', 'Walk-ins', 'Bills', 'From walk-ins', 'Re-walk-in bills', 'Walkout', 'Pending physical', 'Pending release', 'Takeover w/o pledge', 'Enquiry w/o gold']}>
            {[...rows, { state: 'Total', ...total, _total: true }].map(r => (
              <tr key={r.state} style={r._total ? totalRow : undefined}>
                <td style={{ ...tdL, fontWeight: r._total ? 800 : 600 }}>{r.state}</td>
                <td style={{ ...td, color: t.text1, fontWeight: 700 }}>{fmtN(r.walkins)}</td>
                <td style={{ ...td, color: t.green, fontWeight: 700 }}>{fmtN(r.bills)}</td>
                <td style={td}>{fmtN(r.billed_from_walkins)}</td>
                <td style={td}>{fmtN(r.rewalkin_bills)}</td>
                <td style={{ ...td, color: t.red }}>{fmtN(r.walkout)}</td>
                <td style={{ ...td, color: t.orange }}>{fmtN(r.pending_physical)}</td>
                <td style={{ ...td, color: t.orange }}>{fmtN(r.pending_release)}</td>
                <td style={td}>{fmtN(r.takeover_without_pledge)}</td>
                <td style={td}>{fmtN(r.enquiry_without_gold)}</td>
              </tr>
            ))}
          </Table>

          <Table cols={['State', 'Conversion', 'Walkout', 'Pending physical', 'Pending release']}>
            {[...rows, { state: 'Total', ...total, _total: true }].map(r => (
              <tr key={r.state} style={r._total ? totalRow : undefined}>
                <td style={{ ...tdL, fontWeight: r._total ? 800 : 600 }}>{r.state}</td>
                <td style={{ ...td, color: t.green, fontWeight: 700 }}>{fmtP(r.bills, r.walkins)}</td>
                <td style={{ ...td, color: t.red }}>{fmtP(r.walkout, r.walkins)}</td>
                <td style={{ ...td, color: t.orange }}>{fmtP(r.pending_physical, r.walkins)}</td>
                <td style={{ ...td, color: t.orange }}>{fmtP(r.pending_release, r.walkins)}</td>
              </tr>
            ))}
          </Table>

          {total.pending_physical > 0 && <>{head('Pending physical')}{stageTable(d.pending_stages.physical)}</>}
          {total.pending_release > 0 && <>{head('Pending release')}{stageTable(d.pending_stages.release)}</>}

          {head('Walkout → Re-walk-in')}
          <Table cols={['State', 'Walkouts', 'Same-day re-walk-ins', 'Billed', 'Walked out again', 'Pending', 'Later re-walk-ins', 'Billed']}>
            {[...rows, { state: 'Total', ...total, _total: true }].map(r => (
              <tr key={r.state} style={r._total ? totalRow : undefined}>
                <td style={{ ...tdL, fontWeight: r._total ? 800 : 600 }}>{r.state}</td>
                <td style={{ ...td, color: t.red }}>{fmtN(r.walkouts_logged)}</td>
                <td style={{ ...td, color: t.text1, fontWeight: 700 }}>{fmtN(r.same_day_rewalkins)}</td>
                <td style={{ ...td, color: t.green }}>{fmtN(r.same_day_billed)}</td>
                <td style={{ ...td, color: t.red }}>{fmtN(r.same_day_walked_out_again)}</td>
                <td style={{ ...td, color: t.orange }}>{fmtN(r.same_day_pending)}</td>
                <td style={{ ...td, color: t.text1, fontWeight: 700 }}>{fmtN(r.later_rewalkins)}</td>
                <td style={{ ...td, color: t.green }}>{fmtN(r.later_billed)}</td>
              </tr>
            ))}
          </Table>

          {rewalkins.length > 0 && (
            <Table cols={['Date', 'State', 'Branch', 'Transaction', 'Walked in', 'Walked out', 'Came back', 'Outcome', 'Recorded as']}>
              {rewalkins.map(r => (
                <tr key={`${r.code}|${r.new_code || ''}|${r.date}`}>
                  <td style={{ ...td, textAlign: 'left' }}>{r.date}</td>
                  <td style={{ ...td, textAlign: 'left' }}>{r.state}</td>
                  <td style={tdL}>{r.branch}</td>
                  <td style={{ ...td, textAlign: 'left', fontFamily: 'monospace' }}>{r.new_code ? `${r.code} → ${r.new_code}` : r.code}</td>
                  <td style={td}>{r.walked_in || '—'}</td>
                  <td style={td}>{r.walked_out || '—'}</td>
                  <td style={td}>{r.came_back || '—'}</td>
                  <td style={{ ...td, textAlign: 'left', color: OUT_COLOR[r.outcome] || t.text2, fontWeight: 700 }}>{r.outcome}</td>
                  <td style={{ ...td, textAlign: 'left' }}>{r.recorded}</td>
                </tr>
              ))}
            </Table>
          )}

          {total.walkouts_logged > 0 && <>{head('Walkout reasons')}{stageTable(d.walkout_reasons, 'Reason')}</>}
        </div>
      )}
    </div>
  )
}
