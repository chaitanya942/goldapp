'use client'

// Dashboard section: Walk-in Outcomes — what happened to every CRM walk-in
// (billed / walkout / pending physical / pending release / invalid), with
// Jarvis footfall first, walkout → re-walk-in and walkout reasons. Own date,
// state and branch filters (same periods as Walk-in Analysis). Visible only to
// lib/walkinOutcomesAccess.js accounts. Data: /api/walkin-outcomes.

import { useState, useEffect, useMemo } from 'react'
import { authedFetch } from '../../lib/authedFetch'
import { istNow, istStr } from '../../lib/dateIst'
import { DATA_START, PERIODS, lastWorkingDay, rangeFor } from './WalkinAnalysisSection'

const fmtN = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN'))
const fmtP = (a, b) => (b > 0 ? `${(a / b * 100).toFixed(1)}%` : '—')
const KEYS = ['jarvis', 'walkins', 'bills', 'billed_from_walkins', 'rewalkin_bills', 'walkout', 'pending_physical', 'pending_release',
  'takeover_without_pledge', 'enquiry_without_gold', 'walkouts_logged', 'same_day_rewalkins', 'same_day_billed',
  'same_day_walked_out_again', 'same_day_pending', 'later_rewalkins', 'later_billed']
const sum = (list, name) => { const o = { name, ...Object.fromEntries(KEYS.map(k => [k, 0])) }; for (const x of list) for (const k of KEYS) o[k] += x[k] || 0; return o }

export default function WalkinOutcomes({ t, isMobile }) {
  const [open, setOpen] = useState(true)
  const [period, setPeriod] = useState('yesterday')
  const [custom, setCustom] = useState(() => { const w = lastWorkingDay(); return { from: w, to: w } })
  const [state, setState] = useState({ loading: true, data: null, error: null })
  const [stateSel, setStateSel] = useState(null)
  const [branchSel, setBranchSel] = useState(null)
  const { from, to, none } = rangeFor(period, custom)
  const yday = istStr(new Date(istNow() - 86400000))

  useEffect(() => {
    if (!open) return
    if (!from) { setState({ loading: false, data: null, error: null }); return }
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
  }, [open, from, to])

  const d = state.data
  const all = d?.branches || []
  const states = useMemo(() => [...new Set(all.map(b => b.state))].sort(), [all])
  const branchOptions = useMemo(() => all.filter(b => !stateSel || b.state === stateSel).map(b => b.branch).sort(), [all, stateSel])
  const stateOf = useMemo(() => Object.fromEntries(all.map(b => [b.branch, b.state])), [all])

  // Rows: one per state; per branch once a state is picked; the one branch once a branch is picked.
  const visible = all.filter(b => (!stateSel || b.state === stateSel) && (!branchSel || b.branch === branchSel))
  const rows = branchSel ? visible.map(b => ({ ...b, name: b.branch }))
    : stateSel ? visible.map(b => ({ ...b, name: b.branch }))
    : states.map(st => sum(all.filter(b => b.state === st), st))
  const total = sum(visible, branchSel ? branchSel : stateSel ? `${stateSel} total` : 'Total')
  const tableRows = rows.length > 1 ? [...rows, { ...total, _total: true }] : rows

  // Stage / reason tables: one column per state, or the picked state / branch.
  const cols = branchSel ? [branchSel] : stateSel ? [stateSel] : states
  const colOf = (branch) => (branchSel ? branch : stateOf[branch])
  const inView = (branch) => (!stateSel || stateOf[branch] === stateSel) && (!branchSel || branch === branchSel)
  const colCounts = (counts) => {
    const o = {}
    for (const [br, n] of Object.entries(counts)) if (inView(br)) o[colOf(br)] = (o[colOf(br)] || 0) + n
    return o
  }
  const rewalkins = (d?.rewalkins || []).filter(r => inView(r.branch))

  const pill = (active) => ({
    padding: '5px 12px', borderRadius: 20, border: `1px solid ${active ? t.gold + '80' : t.border}`,
    background: active ? `${t.gold}20` : 'transparent', color: active ? t.gold : t.text3,
    fontSize: 11.5, fontWeight: active ? 700 : 500, cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0,
  })
  const th = { padding: isMobile ? '6px 6px' : '8px 10px', textAlign: 'right', fontSize: isMobile ? 9.5 : 10.5, color: t.text3, textTransform: 'uppercase', letterSpacing: '.04em', fontWeight: 700, borderBottom: `1px solid ${t.border}`, whiteSpace: 'nowrap', background: t.card }
  const td = { padding: isMobile ? '6px 6px' : '7px 10px', fontSize: isMobile ? 11.5 : 12.5, color: t.text2, borderBottom: `1px solid ${t.border}`, textAlign: 'right', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }
  const tdL = { ...td, textAlign: 'left', color: t.text1, fontWeight: 600 }
  const totalBg = { background: `${t.gold}0c` }
  const card = { background: t.card, border: `1px solid ${t.border}`, borderRadius: 12, overflow: 'hidden', marginTop: 12 }
  const head = (text) => <div style={{ fontSize: 11, color: t.text3, letterSpacing: '.1em', textTransform: 'uppercase', fontWeight: 700, margin: '18px 0 0' }}>{text}</div>
  const table = (headers, body) => (
    <div style={card}>
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead><tr>{headers.map((c, i) => <th key={c + i} style={{ ...th, textAlign: i === 0 ? 'left' : 'right' }}>{c}</th>)}</tr></thead>
          <tbody>{body}</tbody>
        </table>
      </div>
    </div>
  )
  const nameCell = (r) => <td style={{ ...tdL, fontWeight: r._total ? 800 : 600 }}>{r.name}</td>
  const stageTable = (list, first) => {
    const lines = list.map(s => ({ stage: s.stage, c: colCounts(s.counts) })).filter(s => Object.keys(s.c).length)
    if (!lines.length) return null
    return table([first, ...cols, ...(cols.length > 1 ? ['Total'] : [])], lines.map(s => (
      <tr key={s.stage}>
        <td style={tdL}>{s.stage}</td>
        {cols.map(c => <td key={c} style={td}>{fmtN(s.c[c] || 0)}</td>)}
        {cols.length > 1 && <td style={{ ...td, fontWeight: 700 }}>{fmtN(Object.values(s.c).reduce((a, b) => a + b, 0))}</td>}
      </tr>
    )))
  }
  const OUT_COLOR = { 'Billed': t.green, 'Billed later': t.green, 'Walked out again': t.red, 'Pending': t.orange }
  const firstCol = stateSel || branchSel ? 'Branch' : 'State'

  return (
    <div style={{ marginTop: 14, border: `1px solid ${t.border2 || t.border}`, borderRadius: 20, background: `linear-gradient(160deg,${t.card2},${t.card3 || t.card2})`, boxShadow: t.shadow, overflow: 'hidden' }}>
      <div onClick={() => setOpen(o => !o)} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: isMobile ? '14px 16px' : '16px 24px', cursor: 'pointer', userSelect: 'none', borderBottom: open ? `1px solid ${t.border}` : 'none' }}>
        <div style={{ width: 3, height: 20, borderRadius: 2, background: `linear-gradient(180deg,${t.green},${t.gold})`, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0, fontSize: isMobile ? 12.5 : 14, color: t.text2, letterSpacing: isMobile ? '.08em' : '.12em', textTransform: 'uppercase', fontWeight: 700 }}>Walk-in Outcomes</div>
        <div style={{ flexShrink: 0, width: 28, height: 28, borderRadius: 8, background: `${t.gold}12`, border: `1px solid ${t.gold}28`, display: 'flex', alignItems: 'center', justifyContent: 'center', color: t.gold, fontSize: 11, transform: open ? 'rotate(0deg)' : 'rotate(-90deg)', transition: 'transform .3s' }}>▼</div>
      </div>

      {open && (
        <div style={{ padding: isMobile ? '14px' : '18px 24px 22px' }}>
          {/* Date filters — same periods as Walk-in Analysis */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10, alignItems: 'center' }}>
            {PERIODS.map(p => <button key={p.key} onClick={() => setPeriod(p.key)} style={pill(period === p.key)}>{p.label}</button>)}
            {period === 'custom' ? (
              <span style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginLeft: isMobile ? 0 : 6 }}>
                {['from', 'to'].map((k, i) => (
                  <span key={k} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    {i === 1 && <span style={{ fontSize: 11.5, color: t.text3 }}>→</span>}
                    <input type="date" value={custom[k] || ''} min={k === 'from' ? DATA_START : (custom.from || DATA_START)} max={k === 'to' ? yday : (custom.to || yday)}
                      onChange={e => e.target.value && setCustom(c => ({ ...c, [k]: e.target.value }))}
                      style={{ background: t.card, color: t.text1, border: `1px solid ${t.border}`, borderRadius: 8, padding: '4px 8px', fontSize: 12, colorScheme: 'light dark' }} />
                  </span>
                ))}
              </span>
            ) : (
              <span style={{ fontSize: 11.5, color: t.text3, marginLeft: isMobile ? 0 : 6, whiteSpace: 'nowrap' }}>{from ? (from === to ? from : `${from} → ${to}`) : none ? 'No completed day in this period yet' : 'No data before 1 Oct 2026'}</span>
            )}
          </div>

          {/* State + branch filters */}
          {d && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6, alignItems: 'center' }}>
              <button onClick={() => { setStateSel(null); setBranchSel(null) }} style={pill(!stateSel)}>All states</button>
              {states.map(st => <button key={st} onClick={() => { setStateSel(st); setBranchSel(null) }} style={pill(stateSel === st)}>{st}</button>)}
              <select value={branchSel || ''} onChange={e => setBranchSel(e.target.value || null)} style={{ marginLeft: isMobile ? 0 : 6, width: isMobile ? '100%' : 'auto', maxWidth: '100%', background: t.card, color: t.text2, border: `1px solid ${t.border}`, borderRadius: 8, padding: isMobile ? '8px 10px' : '5px 8px', fontSize: isMobile ? 13 : 12 }}>
                <option value="">All branches</option>
                {branchOptions.map(b => <option key={b} value={b}>{b}</option>)}
              </select>
            </div>
          )}

          {state.error && !d && <div style={{ fontSize: 13, color: t.red }}>Couldn&apos;t load: {state.error}</div>}
          {!d && state.loading && <div style={{ fontSize: 13, color: t.text3 }}>Loading…</div>}

          {d && (
            <div style={{ opacity: state.loading ? 0.6 : 1, transition: 'opacity .2s' }}>
              {table([firstCol, 'Jarvis', 'Walk-ins', 'Bills', 'From walk-ins', 'Re-walk-in bills', 'Walkout', 'Pending physical', 'Pending release', 'Takeover w/o pledge', 'Enquiry w/o gold'],
                tableRows.map(r => (
                  <tr key={r.name} style={r._total ? totalBg : undefined}>
                    {nameCell(r)}
                    <td style={{ ...td, color: t.blue }}>{fmtN(r.jarvis)}</td>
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
                )))}

              {table([firstCol, 'Conversion', 'Walkout', 'Pending physical', 'Pending release'],
                tableRows.map(r => (
                  <tr key={r.name} style={r._total ? totalBg : undefined}>
                    {nameCell(r)}
                    <td style={{ ...td, color: t.green, fontWeight: 700 }}>{fmtP(r.bills, r.walkins)}</td>
                    <td style={{ ...td, color: t.red }}>{fmtP(r.walkout, r.walkins)}</td>
                    <td style={{ ...td, color: t.orange }}>{fmtP(r.pending_physical, r.walkins)}</td>
                    <td style={{ ...td, color: t.orange }}>{fmtP(r.pending_release, r.walkins)}</td>
                  </tr>
                )))}

              {total.pending_physical > 0 && <>{head('Pending physical')}{stageTable(d.pending_stages.physical, 'Stage')}</>}
              {total.pending_release > 0 && <>{head('Pending release')}{stageTable(d.pending_stages.release, 'Stage')}</>}

              {head('Walkout → Re-walk-in')}
              {table([firstCol, 'Walkouts', 'Same-day re-walk-ins', 'Billed', 'Walked out again', 'Pending', 'Later re-walk-ins', 'Billed'],
                tableRows.map(r => (
                  <tr key={r.name} style={r._total ? totalBg : undefined}>
                    {nameCell(r)}
                    <td style={{ ...td, color: t.red }}>{fmtN(r.walkouts_logged)}</td>
                    <td style={{ ...td, color: t.text1, fontWeight: 700 }}>{fmtN(r.same_day_rewalkins)}</td>
                    <td style={{ ...td, color: t.green }}>{fmtN(r.same_day_billed)}</td>
                    <td style={{ ...td, color: t.red }}>{fmtN(r.same_day_walked_out_again)}</td>
                    <td style={{ ...td, color: t.orange }}>{fmtN(r.same_day_pending)}</td>
                    <td style={{ ...td, color: t.text1, fontWeight: 700 }}>{fmtN(r.later_rewalkins)}</td>
                    <td style={{ ...td, color: t.green }}>{fmtN(r.later_billed)}</td>
                  </tr>
                )))}

              {rewalkins.length > 0 && table(['Date', 'State', 'Branch', 'Transaction', 'Walked in', 'Walked out', 'Came back', 'Outcome', 'Recorded as'],
                rewalkins.map(r => (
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
                )))}

              {total.walkouts_logged > 0 && <>{head('Walkout reasons')}{stageTable(d.walkout_reasons, 'Reason')}</>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
