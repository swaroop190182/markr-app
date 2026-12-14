// 🎯 Goal plan — a day-by-day plan toward a growth goal, one week at a time (Pro / guest Pro).
// Feasibility is deterministic arithmetic (api/_lib/goalCore.ts); tasks come from one AI call per
// week, grounded in Markr's own data for this app (src/lib/goal.ts filterGroundedTasks).
// Copy never promises an outcome: it's "a plan toward your goal".
import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../lib/store'
import { Card, CardHeader, CopyButton } from '../components/ui'
import { toast } from '../components/Toast'
import { callClaude, extractJSON, getAiUsage, AiLimitError } from '../lib/claude'
import {
  weekBounds, readGoalColumn, createPlan, feasibility, buildGoalSources, hasGroundingSources, weekPrompt, repairPrompt, parseWeek,
  addWeek, setTaskStatus, applyCheckin, finishPlan, maybeFinish, planStatus, behindMessage, todaysTasks, todayIn,
  nextWeekDue, nextWeekEarly, unplannedWeeks, weekCount, chartSeries, latestValue, readGtmBudget,
  stripSourceIds, tagsForTask, confirmedPlaces, TASK_TAG_TEXT,
  goalChannels, defaultGoalChannels, contentTopics, contentPillars, weekPosting, addPostingToWeek, postingFitText, POSTING,
  topicLabel, taskDetail, findingLine, findingForTask, setTaskDraft, markPosted, setPaceInputs,
  MISSING_INFO, METRIC_LABELS, FEASIBILITY_TEXT, DURATIONS, GOAL_SYSTEM, GOAL_FEATURE, GOAL_WEEK_CALLS, GOAL_WEEK_MAX_CALLS,
  GOAL_WEEK_MAX_TOKENS, budgetLabel,
} from '../lib/goal'
import { generateChannelPost, fetchTrending, postHistoryEntry, appendPostHistory, CHANNEL_POST_CALLS } from '../lib/channelPost'
import { CHANNEL_IDS, CHANNEL_LABEL, setStudioIntent, isChannelId, type ChannelId } from '../lib/channels'
import type { AppData, Feasibility, GoalFinding, GoalPlan, GoalPlanColumn, GoalTask, GoalTaskTag, GoalSetup, MissingInput, ViewType } from '../types'

// ── Small style helpers (same look as FirstHundred) ──────────────────────────
const btn = (primary = true): React.CSSProperties => ({
  padding: '8px 16px', borderRadius: 8, fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: "'DM Sans',sans-serif",
  background: primary ? 'var(--accent)' : 'transparent', color: primary ? '#fff' : 'var(--text2)',
  border: primary ? 'none' : '1px solid var(--border)',
})
const small = (primary = true): React.CSSProperties => ({ ...btn(primary), padding: '5px 12px', fontSize: 11 })
const input: React.CSSProperties = { width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: 13 }
const label: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: 'var(--text2)', marginBottom: 4, display: 'block' }
const hint: React.CSSProperties = { fontSize: 11, color: 'var(--text3)', marginTop: 4, lineHeight: 1.5 }
const chip: React.CSSProperties = { fontSize: 10, padding: '2px 7px', borderRadius: 10, background: 'rgba(124,111,247,.08)', color: 'var(--text3)', textTransform: 'capitalize' }

const LABEL_TONE: Record<Feasibility['label'], { color: string; bg: string; icon: string }> = {
  realistic: { color: 'var(--green)', bg: 'rgba(22,168,112,.08)', icon: '✓' },
  ambitious: { color: 'var(--amber)', bg: 'rgba(212,138,10,.08)', icon: '↗' },
  unlikely:  { color: 'var(--red)',   bg: 'rgba(220,38,38,.06)',  icon: '!' },
  unknown:   { color: 'var(--text2)', bg: 'rgba(124,111,247,.05)', icon: '?' },
}
const TYPE_ICON: Record<GoalTask['type'], string> = { fix: '🔧', post: '📣', outreach: '✉️', content: '✍️', measure: '📊' }
const BUDGET_OPTIONS = [0, 5000, 10000, 25000, 50000]
const MINUTES = [15, 30, 45, 60, 90, 120]

const localTz = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' } }
const fmtDate = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const numOrNull = (s: string) => { const t = s.trim(); if (!t) return null; const n = Number(t); return Number.isFinite(n) && n >= 0 ? n : null }

// ── Feasibility card ─────────────────────────────────────────────────────────
function FeasibilityBox({ f, title, onUseSuggested }: { f: Feasibility; title?: string; onUseSuggested?: (n: number) => void }) {
  const tone = LABEL_TONE[f.label]
  return (
    <div style={{ padding: '10px 12px', borderRadius: 8, background: tone.bg, border: `1px solid ${tone.color}33`, fontSize: 12, lineHeight: 1.6 }}>
      <div style={{ fontWeight: 700, color: tone.color }}>{tone.icon} {title ? `${title}: ` : ''}{FEASIBILITY_TEXT[f.label]}</div>
      <div style={{ color: 'var(--text2)' }}>{f.text}</div>
      {f.suggested_target !== null && (
        <div style={{ color: 'var(--text2)', marginTop: 4 }}>
          A realistic target at this pace: <strong>{f.suggested_target}</strong>
          {onUseSuggested && <button style={{ ...small(false), marginLeft: 8 }} onClick={() => onUseSuggested(f.suggested_target!)}>Use {f.suggested_target}</button>}
        </div>
      )}
    </div>
  )
}

// ── Target vs actual chart (inline SVG) ──────────────────────────────────────
function ProgressChart({ plan }: { plan: GoalPlan }) {
  const data = chartSeries(plan)
  const [hover, setHover] = useState<number | null>(null)
  const [table, setTable] = useState(false)
  const W = 600, H = 200, L = 36, R = 12, T = 12, B = 24
  const max = Math.max(plan.goal.target, ...data.map(d => d.actual ?? 0))
  const min = Math.min(plan.goal.start_value, ...data.map(d => d.actual ?? Infinity))
  const span = Math.max(1, max - min)
  const x = (day: number) => L + (day / plan.goal.duration_days) * (W - L - R)
  const y = (v: number) => T + (1 - (v - min) / span) * (H - T - B)
  const actual = data.filter(d => d.actual !== null)
  const metric = plan.goal.metric_label
  const h = hover !== null ? data[hover] : null

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 11, color: 'var(--text2)', marginBottom: 6, flexWrap: 'wrap' }}>
        <span><svg width="22" height="8" aria-hidden><line x1="0" y1="4" x2="22" y2="4" stroke="var(--text3)" strokeWidth="2" strokeDasharray="4 3" /></svg> Straight-line path to {plan.goal.target}</span>
        <span><svg width="22" height="8" aria-hidden><line x1="0" y1="4" x2="22" y2="4" stroke="var(--accent)" strokeWidth="2" /><circle cx="11" cy="4" r="3" fill="var(--accent)" /></svg> Your check-ins</span>
        <button style={{ ...small(false), marginLeft: 'auto' }} onClick={() => setTable(t => !t)}>{table ? 'Show chart' : 'Show as table'}</button>
      </div>
      {table ? (
        <div style={{ maxHeight: 220, overflow: 'auto', fontSize: 12 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Day', 'Date', 'Path', 'Check-in'].map(c => <th key={c} style={{ textAlign: 'left', padding: '4px 6px', color: 'var(--text3)', borderBottom: '1px solid var(--border)' }}>{c}</th>)}</tr></thead>
            <tbody>{data.slice(1).map(d => (
              <tr key={d.day}><td style={{ padding: '3px 6px' }}>{d.day}</td><td style={{ padding: '3px 6px' }}>{fmtDate(d.date)}</td><td style={{ padding: '3px 6px' }}>{Math.round(d.target)}</td><td style={{ padding: '3px 6px' }}>{d.actual ?? '—'}</td></tr>
            ))}</tbody>
          </table>
        </div>
      ) : (
        <div style={{ position: 'relative' }}>
          <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img"
            aria-label={`Target path from ${plan.goal.start_value} to ${plan.goal.target} ${metric} versus ${actual.length} check-ins`}
            onMouseLeave={() => setHover(null)}
            onMouseMove={e => {
              const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect()
              const px = ((e.clientX - r.left) / r.width) * W
              const day = Math.round(((px - L) / (W - L - R)) * plan.goal.duration_days)
              setHover(Math.min(Math.max(day, 0), plan.goal.duration_days))
            }}>
            {[min, Math.round(min + span / 2), max].map(v => (
              <g key={v}>
                <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
                <text x={L - 6} y={y(v) + 3} textAnchor="end" fontSize="10" fill="var(--text3)">{v}</text>
              </g>
            ))}
            <text x={L} y={H - 6} fontSize="10" fill="var(--text3)">Day 1</text>
            <text x={W - R} y={H - 6} fontSize="10" fill="var(--text3)" textAnchor="end">Day {plan.goal.duration_days}</text>
            <line x1={x(0)} y1={y(plan.goal.start_value)} x2={x(plan.goal.duration_days)} y2={y(plan.goal.target)} stroke="var(--text3)" strokeWidth="2" strokeDasharray="5 4" />
            {actual.length > 1 && <polyline fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinejoin="round" points={actual.map(d => `${x(d.day)},${y(d.actual!)}`).join(' ')} />}
            {actual.map(d => <circle key={d.day} cx={x(d.day)} cy={y(d.actual!)} r="4" fill="var(--accent)" stroke="var(--surface)" strokeWidth="2" />)}
            {h && <line x1={x(h.day)} x2={x(h.day)} y1={T} y2={H - B} stroke="var(--text3)" strokeWidth="1" opacity=".5" />}
          </svg>
          {h && (
            <div style={{ position: 'absolute', top: 4, left: `${Math.min(70, (x(h.day) / W) * 100)}%`, pointerEvents: 'none', fontSize: 11, padding: '6px 8px', borderRadius: 6, background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', whiteSpace: 'nowrap' }}>
              {h.day === 0 ? 'Start' : `Day ${h.day} · ${fmtDate(h.date)}`}<br />
              Path: {Math.round(h.target)} · Check-in: {h.actual ?? '—'}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Confirm panel (AI cost) ──────────────────────────────────────────────────
function ConfirmPanel({ title, action, busy, onRun, onCancel }: { title: string; action: string; busy: boolean; onRun: () => void; onCancel?: () => void }) {
  const [remaining, setRemaining] = useState<number | null>(null)
  useEffect(() => { getAiUsage().then(u => setRemaining(u?.remaining ?? null)) }, [])
  const short = remaining !== null && remaining < GOAL_WEEK_CALLS
  return (
    <div style={{ padding: '12px 14px', borderRadius: 8, border: '1px solid var(--border)', fontSize: 12, lineHeight: 1.6 }}>
      <div style={{ fontWeight: 700, color: 'var(--text)' }}>{title}</div>
      Uses {GOAL_WEEK_CALLS} AI call (up to {GOAL_WEEK_MAX_CALLS} if the response needs a retry), counted against your daily limit.{' '}
      {remaining === null ? 'Checking your remaining calls…' : `You have ${remaining} AI call${remaining === 1 ? '' : 's'} left today.`}
      <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
        <button style={btn()} disabled={busy || short} onClick={onRun}>{busy ? 'Planning…' : action}</button>
        {onCancel && <button style={btn(false)} disabled={busy} onClick={onCancel}>Cancel</button>}
      </div>
      {short && <div style={{ color: 'var(--text3)', marginTop: 6 }}>Daily AI limit reached — try again tomorrow or upgrade your plan.</div>}
    </div>
  )
}

// ── Missing inputs ───────────────────────────────────────────────────────────
function MissingInputs({ missing, onGo, blocking }: { missing: MissingInput[]; onGo: (m: MissingInput) => void; blocking: boolean }) {
  if (!missing.length) return null
  return (
    <div style={{ fontSize: 12, lineHeight: 1.6, padding: '10px 12px', borderRadius: 8, background: 'rgba(245,166,35,.08)', border: '1px solid rgba(245,166,35,.3)' }}>
      <div style={{ fontWeight: 700, marginBottom: 4 }}>
        {blocking ? '⚠️ Markr has nothing yet to build this plan from. Run at least one of these first:' : '⚠️ Some inputs are missing — the plan will only use what Markr has, and won\'t fill these gaps with generic advice:'}
      </div>
      {missing.map(m => (
        <div key={m} style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4, flexWrap: 'wrap' }}>
          <span style={{ flex: 1, minWidth: 200, color: 'var(--text2)' }}>{MISSING_INFO[m].label}</span>
          <button style={small(false)} onClick={() => onGo(m)}>{MISSING_INFO[m].action} →</button>
        </div>
      ))}
    </div>
  )
}

// ── Channels you post on ─────────────────────────────────────────────────────
function ChannelPicker({ value, onChange, minutes }: { value: ChannelId[]; onChange: (v: ChannelId[]) => void; minutes: number }) {
  return (
    <div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }} role="group" aria-label="Channels you post on">
        {CHANNEL_IDS.map(id => {
          const on = value.includes(id)
          return (
            <button key={id} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter(v => v !== id) : CHANNEL_IDS.filter(c => c === id || value.includes(c)))}
              style={{ ...small(on), borderRadius: 20 }}>
              {on ? '✓ ' : ''}{CHANNEL_LABEL[id]} <span style={{ fontWeight: 400, opacity: .8 }}>· {POSTING[id].min === POSTING[id].max ? POSTING[id].min : `${POSTING[id].min}–${POSTING[id].max}`}×/wk</span>
            </button>
          )
        })}
      </div>
      <div style={hint}>
        Each week gets regular posting tasks for these (generate in Content Studio → review → post), spread across days and fitted to your {minutes} min/day — fewer posts if they don't fit. No AI call per post when the plan is made.
      </div>
    </div>
  )
}

// ── Task row ─────────────────────────────────────────────────────────────────
// Compact rows (week view, future days included) expand to the full description when clicked.
// Titles and descriptions never show source ids — older saved plans are cleaned at display time.
// Posting tasks generate their post inline (one AI call each); fix tasks quote the analysis finding.
interface PostActions { generate: () => Promise<void>; saveDraft: (text: string) => void; posted?: () => void }

function TaskRow({ t, tags, finding, post, onStatus, onSource, compact = false }: {
  t: GoalTask; tags: GoalTaskTag[]; finding?: GoalFinding | null; post?: PostActions
  onStatus?: (s: GoalTask['status']) => void; onSource: () => void; compact?: boolean
}) {
  const done = t.status === 'done', skipped = t.status === 'skipped'
  const [open, setOpen] = useState(!compact)
  const title = stripSourceIds(t.title), detail = taskDetail(t)
  const posting = isChannelId(t.channel)
  const titleStyle: React.CSSProperties = { fontSize: 13, fontWeight: 700, color: 'var(--text)', textDecoration: done ? 'line-through' : 'none' }
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 8, padding: compact ? '8px 10px' : '10px 12px', opacity: skipped ? 0.6 : 1 }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
        <span aria-hidden style={{ fontSize: 14 }}>{done ? '✅' : skipped ? '⏭️' : TYPE_ICON[t.type]}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          {compact && (detail || posting || finding)
            ? <button onClick={() => setOpen(o => !o)} aria-expanded={open}
                style={{ ...titleStyle, background: 'none', border: 'none', padding: 0, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit' }}>
                {title} <span aria-hidden style={{ fontSize: 10, color: 'var(--text3)', fontWeight: 400 }}>{open ? '▴' : '▾'}</span>
              </button>
            : <div style={titleStyle}>{title}</div>}
          {open && detail && <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 3, lineHeight: 1.55 }}>{detail}</div>}
          {open && finding && (
            <div style={{ fontSize: 12, color: 'var(--text2)', marginTop: 6, lineHeight: 1.55, borderLeft: '2px solid var(--accent)', paddingLeft: 8 }}>
              {finding.source}{finding.analyzed_at ? ` (${fmtDate(finding.analyzed_at)})` : ''} found: “{finding.text}”
              {finding.stale && (
                <div style={{ color: 'var(--amber)', fontWeight: 700, marginTop: 3 }}>
                  ⚠️ Re-run your landing page audit first — this finding is more than 14 days older than this week of the plan.{' '}
                  <button style={{ ...small(false), marginLeft: 4 }} onClick={onSource}>Open audit →</button>
                </div>
              )}
            </div>
          )}
          {open && posting && post && <PostDraft t={t} post={post} done={done} />}
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 5, flexWrap: 'wrap' }}>
            <span style={chip}>{t.type}</span>
            {tags.map(g => <span key={g} style={{ ...chip, textTransform: 'none', color: 'var(--amber)', background: 'rgba(212,138,10,.08)' }}>{TASK_TAG_TEXT[g]}</span>)}
            {posting && <span style={{ ...chip, textTransform: 'none' }}>{topicLabel(t.topic)}</span>}
            <span style={{ fontSize: 11, color: 'var(--text3)' }}>~{t.minutes} min</span>
            <button onClick={onSource} style={{ fontSize: 11, color: 'var(--accent2)', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}>
              {posting ? `Open in Content Studio (${CHANNEL_LABEL[t.channel as ChannelId]}) →` : `From: ${t.source.label} →`}
            </button>
          </div>
        </div>
        {onStatus && (
          <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
            <button style={small(!done)} onClick={() => onStatus(done ? 'todo' : 'done')}>{done ? 'Undo' : 'Done'}</button>
            {!done && <button style={small(false)} onClick={() => onStatus(skipped ? 'todo' : 'skipped')}>{skipped ? 'Undo' : 'Skip'}</button>}
          </div>
        )}
      </div>
    </div>
  )
}

// Inline post for a posting task: Generate (1 AI call) → Copy / Edit / Regenerate → Mark as posted
function PostDraft({ t, post, done }: { t: GoalTask; post: PostActions; done: boolean }) {
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(t.draft?.text ?? '')
  useEffect(() => { if (!editing) setText(t.draft?.text ?? '') }, [t.draft?.text, editing])
  const cost = `${CHANNEL_POST_CALLS} AI call`
  const run = async () => { setBusy(true); try { await post.generate() } finally { setBusy(false) } }
  const label = CHANNEL_LABEL[t.channel as ChannelId]
  if (!t.draft) {
    return (
      <div style={{ marginTop: 8 }}>
        <button style={small()} disabled={busy} onClick={run}>{busy ? `Writing your ${label} post…` : `Generate ${label} post · ${cost}`}</button>
      </div>
    )
  }
  return (
    <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 8, background: 'var(--surface2, rgba(124,111,247,.04))', border: '1px solid var(--border)' }}>
      {editing
        ? <textarea value={text} onChange={e => setText(e.target.value)} rows={Math.min(16, Math.max(5, text.split('\n').length + 1))} aria-label={`Edit your ${label} post`}
            style={{ ...input, fontFamily: 'inherit', lineHeight: 1.55, resize: 'vertical' }} />
        : <div style={{ fontSize: 12, color: 'var(--text)', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{t.draft.text}</div>}
      <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        {editing ? (
          <>
            <button style={small()} disabled={!text.trim()} onClick={() => { post.saveDraft(text.trim()); setEditing(false) }}>Save</button>
            <button style={small(false)} onClick={() => { setText(t.draft?.text ?? ''); setEditing(false) }}>Cancel</button>
          </>
        ) : (
          <>
            <CopyButton text={t.draft.text} />
            <button style={small(false)} disabled={busy} onClick={() => setEditing(true)}>Edit</button>
            <button style={small(false)} disabled={busy} onClick={run}>{busy ? 'Regenerating…' : `Regenerate · ${cost}`}</button>
            {post.posted && !done && <button style={small()} disabled={busy} onClick={post.posted}>Mark as posted</button>}
            {done && t.posted_at && <span style={{ fontSize: 11, color: 'var(--green)' }}>Posted {fmtDate(t.posted_at.slice(0, 10))}</span>}
          </>
        )}
      </div>
    </div>
  )
}

// ── Main view ────────────────────────────────────────────────────────────────
export default function GoalPlanView({ onUpgrade, onEditApp }: { onUpgrade?: () => void; onEditApp?: (id: number) => void } = {}) {
  const { currentApp: app, plan: userPlan, updateApp, setView } = useStore()
  const allowed = userPlan === 'pro' || userPlan === 'guest_pro'
  const col = readGoalColumn(app.goal_plan)
  const active = col.active
  const today = todayIn(active?.tz ?? localTz())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = (next: GoalPlanColumn) => updateApp(app.id, { goal_plan: next })

  // A plan whose end date has passed (or whose target was reached) moves to history on open
  useEffect(() => {
    const fin = maybeFinish(col, today)
    if (fin) save(fin)
  }, [app.id, active?.id, today])   // eslint-disable-line react-hooks/exhaustive-deps

  const goMissing = (m: MissingInput) => {
    if (m === 'founder_brief' && onEditApp) onEditApp(app.id)
    else setView(MISSING_INFO[m].view)
  }

  // One week: 1 AI call, plus 1 repair call only if the JSON came back cut off / invalid
  async function generateWeek(base: GoalPlan, index: number): Promise<GoalPlan | null> {
    const { sources, missing, places } = buildGoalSources(app, base.goal.budget, goalChannels(base.goal), weekBounds(base, index).start_date)
    if (!hasGroundingSources(sources)) { setError('Markr has nothing yet to build tasks from — run one of the missing inputs first.'); return null }
    const posting = weekPosting(base, index, app)   // regular posting: placed in code, no AI call per post
    const prompt = weekPrompt({ app, plan: base, index, sources, missing, scheduled: posting.byDate })
    const started = performance.now()
    let calls = 0
    const ask = (p: string) => { calls++; return callClaude(p, GOAL_SYSTEM, GOAL_WEEK_MAX_TOKENS, undefined, 'haiku', GOAL_FEATURE) }
    try {
      let json: any
      try { json = JSON.parse(extractJSON(await ask(prompt))) }
      catch (e) {
        if (e instanceof AiLimitError) throw e
        console.warn('[goal] invalid JSON, retrying once:', e)
        json = JSON.parse(extractJSON(await ask(repairPrompt(prompt))))
      }
      const week = parseWeek(json, base, index, sources, places, missing, { posting })
      const kept = week.days.reduce((n, d) => n + d.tasks.length, 0)
      console.log(`[goal] week=${index + 1} ms=${Math.round(performance.now() - started)} calls=${calls} kept=${kept} dropped=${week.dropped.count}`)
      if (week.dropped.count) console.log('[goal] dropped by grounding check:', week.dropped.reasons)
      return addWeek(base, week)
    } catch (e: any) {
      console.warn(`[goal] week=${index + 1} failed after ${calls} call(s) ms=${Math.round(performance.now() - started)}:`, e)
      setError(e instanceof AiLimitError ? e.message : `Couldn't plan week ${index + 1}: ${e?.message ?? 'unknown error'}. Please try again.`)
      return null
    }
  }

  async function planWeek(index: number) {
    if (!active) return
    setBusy(true); setError(null)
    const next = await generateWeek(active, index)
    if (next && await save({ ...col, active: next })) toast(`Week ${index + 1} planned`)
    setBusy(false)
  }

  if (!allowed) {
    return (
      <div style={{ maxWidth: 760, margin: '0 auto' }}>
        <Card>
          <CardHeader title="🎯 Goal plan" />
          <div style={{ fontSize: 13, color: 'var(--text2)', lineHeight: 1.6 }}>
            A day-by-day plan toward a growth goal (e.g. 100 subscribers in 21 days), built only from Markr's own analysis of your app — landing-page fixes, your confirmed communities and drafts, and your Content Studio channels. Available on Pro.
          </div>
          {onUpgrade && <button style={{ ...btn(), marginTop: 12 }} onClick={onUpgrade}>Upgrade to Pro</button>}
        </Card>
      </div>
    )
  }

  return (
    <div style={{ maxWidth: 860, margin: '0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
      {error && (
        <div role="status" style={{ fontSize: 12, padding: '10px 12px', borderRadius: 8, background: 'rgba(220,38,38,.06)', border: '1px solid rgba(220,38,38,.25)' }}>
          ⚠️ {error} <button style={{ ...small(false), marginLeft: 8 }} onClick={() => setError(null)}>Dismiss</button>
        </div>
      )}
      {active
        ? <ActivePlan app={app} col={col} plan={active} today={today} busy={busy} save={save} planWeek={planWeek} goMissing={goMissing} setView={setView} onEditApp={onEditApp} />
        : <SetupForm app={app} busy={busy} goMissing={goMissing} onCreate={async setup => {
            setBusy(true); setError(null)
            const tz = localTz()
            const base = createPlan(setup, todayIn(tz), tz, crypto.randomUUID())
            const withWeek = await generateWeek(base, 0)
            if (withWeek && await save({ active: withWeek, last_finished: col.last_finished })) toast('Your goal plan is ready')
            setBusy(false)
          }} />}
      {col.last_finished && <FinishedPlan plan={col.last_finished} current={!active} />}
    </div>
  )
}

// ── Setup ────────────────────────────────────────────────────────────────────
function SetupForm({ app, busy, goMissing, onCreate }: {
  app: AppData; busy: boolean; goMissing: (m: MissingInput) => void
  onCreate: (s: Omit<GoalSetup, 'original_target'> & { original_target?: number }) => void
}) {
  const [metric, setMetric] = useState<GoalSetup['metric']>('signups')
  const [custom, setCustom] = useState('')
  const [target, setTarget] = useState('')
  const [originalTarget, setOriginalTarget] = useState<number | null>(null)
  const [duration, setDuration] = useState<GoalSetup['duration_days']>(21)
  const [current, setCurrent] = useState('')
  const [gained, setGained] = useState('')
  const [visitors, setVisitors] = useState('')
  const [minutes, setMinutes] = useState(30)
  const plannerBudget = readGtmBudget(app.gtm_analysis)
  const [budget, setBudget] = useState(plannerBudget ?? 0)
  const [confirming, setConfirming] = useState(false)
  const [channels, setChannels] = useState<ChannelId[]>(() => defaultGoalChannels(app))

  const t = numOrNull(target), c = numOrNull(current) ?? 0
  const metricLabel = metric === 'custom' ? custom.trim() : METRIC_LABELS[metric]
  const valid = t !== null && t > c && !!metricLabel
  const f = useMemo(() => valid ? feasibility({ target: t!, start_value: c, duration_days: duration, gained_last_7: numOrNull(gained), weekly_visitors: numOrNull(visitors), metric_label: metricLabel }) : null,
    [valid, t, c, duration, gained, visitors, metricLabel])
  const { sources, missing, excluded } = useMemo(() => buildGoalSources(app, budget, channels), [app, budget, channels])
  const blocking = !hasGroundingSources(sources)

  const field = (l: string, el: React.ReactNode, h?: string) => <div><span style={label}>{l}</span>{el}{h && <div style={hint}>{h}</div>}</div>

  return (
    <Card>
      <CardHeader title="🎯 Goal plan — set a goal" />
      <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 12, lineHeight: 1.6 }}>
        Markr writes a plan toward your goal one week at a time, using only what it already knows about {app.name}. It can't promise the result — it checks how realistic the goal is first, from your own numbers.
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
        {field('Metric', <select style={input} value={metric} onChange={e => setMetric(e.target.value as GoalSetup['metric'])}>
          {(['signups', 'subscribers', 'downloads', 'paid_users', 'waitlist', 'custom'] as const).map(m => <option key={m} value={m}>{m === 'custom' ? 'Custom…' : METRIC_LABELS[m]}</option>)}
        </select>)}
        {metric === 'custom' && field('Custom metric name', <input style={input} maxLength={40} value={custom} onChange={e => setCustom(e.target.value)} placeholder="e.g. demo calls" />)}
        {field('Target', <input style={input} inputMode="numeric" value={target} onChange={e => { setTarget(e.target.value); setOriginalTarget(null) }} placeholder="e.g. 100" />)}
        {field('In', <select style={input} value={duration} onChange={e => setDuration(Number(e.target.value) as GoalSetup['duration_days'])}>
          {DURATIONS.map(d => <option key={d} value={d}>{d} days</option>)}
        </select>)}
        {field('Current value', <input style={input} inputMode="numeric" value={current} onChange={e => setCurrent(e.target.value)} placeholder="0" />)}
        {field('Gained in the last 7 days', <input style={input} inputMode="numeric" value={gained} onChange={e => setGained(e.target.value)} placeholder="optional" />, 'Your current pace. Leave blank if you don\'t know.')}
        {field('Approx. weekly visitors', <input style={input} inputMode="numeric" value={visitors} onChange={e => setVisitors(e.target.value)} placeholder="optional" />)}
        {field('Minutes per day', <select style={input} value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
          {MINUTES.map(m => <option key={m} value={m}>{m} min</option>)}
        </select>)}
        {field('Monthly budget', <select style={input} value={budget} onChange={e => setBudget(Number(e.target.value))}>
          {BUDGET_OPTIONS.map(b => <option key={b} value={b}>{budgetLabel(b)}</option>)}
        </select>, plannerBudget !== null ? `From your Budget Planner (${budgetLabel(plannerBudget)}).` : 'No Budget Planner setting yet — ₹0 means free tactics only.')}
      </div>

      <div style={{ marginTop: 12 }}>
        <span style={label}>Channels you post on</span>
        <ChannelPicker value={channels} onChange={setChannels} minutes={minutes} />
        {budget <= 0 && channels.length > 0 && <div style={hint}>₹0 budget: organic posts only — paid ads are left out, even on channels your Marketing plan suggested as paid.</div>}
      </div>
      {excluded.length > 0 && <div style={hint}>Left out at ₹0 (paid / members-only): {excluded.join(', ')}.</div>}

      {t !== null && t <= c && <div style={{ ...hint, color: 'var(--red)' }}>The target must be above the current value.</div>}

      {f && (
        <div style={{ marginTop: 14 }}>
          <FeasibilityBox f={f} title="Feasibility" onUseSuggested={n => { setOriginalTarget(originalTarget ?? t); setTarget(String(n)) }} />
        </div>
      )}

      <div style={{ marginTop: 12 }}><MissingInputs missing={missing} onGo={goMissing} blocking={blocking} /></div>

      <div style={{ marginTop: 14 }}>
        {confirming
          ? <ConfirmPanel title="Plan week 1" action="Create plan" busy={busy} onCancel={() => setConfirming(false)}
              onRun={() => onCreate({
                metric, metric_label: metricLabel, target: t!, original_target: originalTarget ?? t!, start_value: c,
                gained_last_7: numOrNull(gained), weekly_visitors: numOrNull(visitors), duration_days: duration, minutes_per_day: minutes, budget, channels,
              })} />
          : <button style={btn()} disabled={!valid || blocking || busy} onClick={() => setConfirming(true)}>Plan week 1</button>}
      </div>
    </Card>
  )
}

// ── Active plan ──────────────────────────────────────────────────────────────
function ActivePlan({ app, col, plan, today, busy, save, planWeek, goMissing, setView, onEditApp }: {
  app: AppData; col: GoalPlanColumn; plan: GoalPlan; today: string; busy: boolean
  save: (c: GoalPlanColumn) => Promise<boolean>; planWeek: (i: number) => void
  goMissing: (m: MissingInput) => void; setView: (v: ViewType) => void; onEditApp?: (id: number) => void
}) {
  const { updateApp } = useStore()
  const g = plan.goal
  const st = planStatus(plan, today)
  const behind = behindMessage(plan, today)
  const tasks = todaysTasks(plan, today)
  const due = nextWeekDue(plan, today)
  const early = due === null ? nextWeekEarly(plan, today) : null
  const [confirmWeek, setConfirmWeek] = useState<number | null>(null)
  const [openWeek, setOpenWeek] = useState<number | null>(null)
  const [confirmEnd, setConfirmEnd] = useState(false)
  const checkin = plan.checkins?.[today]
  const [value, setValue] = useState(checkin?.value != null ? String(checkin.value) : '')
  const [note, setNote] = useState(checkin?.note ?? '')
  const { missing } = useMemo(() => buildGoalSources(app, g.budget), [app, g.budget])
  const missed = unplannedWeeks(plan)
  const places = useMemo(() => confirmedPlaces(app), [app])

  const update = (p: GoalPlan) => {
    const next = { ...col, active: p }
    return save(maybeFinish(next, today) ?? next)
  }
  // Latest values for async work (a generation can take a while; ticks made meanwhile must survive)
  const latest = useRef({ app, col, plan })
  latest.current = { app, col, plan }

  // ── Inline posts: Content Studio's own generation (src/lib/channelPost.ts), 1 AI call each ──
  const trending = useRef<Promise<string[]> | null>(null)
  const generatePost = async (t: GoalTask) => {
    const ch = t.channel as ChannelId
    const started = performance.now()
    try {
      trending.current ??= fetchTrending(app.category)
      const raw = (await generateChannelPost(app, ch, {
        style: app.post_style || 'conversational', trendingTopics: await trending.current, topic: t.topic ?? null,
      })).trim()
      if (!raw) throw new Error('the response was empty')
      const cur = latest.current
      const next = setTaskDraft(cur.plan, t.id, raw, false)
      // Same post history Content Studio uses
      const ok = await updateApp(cur.app.id, { goal_plan: { ...cur.col, active: next }, post_history: appendPostHistory(cur.app.post_history, postHistoryEntry(ch, raw)) })
      console.log(`[goal] post channel=${ch} task=${t.id} ms=${Math.round(performance.now() - started)} saved=${ok}`)
      if (ok) toast(`${CHANNEL_LABEL[ch]} post ready — review it, then post it yourself`)
    } catch (e: any) {
      console.warn(`[goal] post channel=${ch} failed ms=${Math.round(performance.now() - started)}:`, e)
      toast(e instanceof AiLimitError ? e.message : `Couldn't generate the post: ${e?.message ?? 'unknown error'}`)
    }
  }
  const postActions = (t: GoalTask, canTick: boolean): PostActions | undefined => isChannelId(t.channel) ? {
    generate: () => generatePost(t),
    saveDraft: text => { update(setTaskDraft(latest.current.plan, t.id, text, true)) },
    posted: canTick ? () => { update(markPosted(latest.current.plan, t.id)).then(ok => ok && toast('Marked as posted')) } : undefined,
  } : undefined
  // Older saved fix tasks: judged against the start of the week they're in
  const findingOf = (t: GoalTask, weekStart: string) => t.type === 'fix' ? findingForTask(t, app, weekStart) : null

  // Pace inputs (setup's "gained in the last 7 days" / "weekly visitors"), editable without restarting
  const [editingPace, setEditingPace] = useState(false)
  const [gainedIn, setGainedIn] = useState(g.gained_last_7 != null ? String(g.gained_last_7) : '')
  const [visitorsIn, setVisitorsIn] = useState(g.weekly_visitors != null ? String(g.weekly_visitors) : '')
  const currentWeek = plan.weeks.find(w => today >= w.start_date && today <= w.end_date)
  const shownWeek = openWeek ?? currentWeek?.index ?? plan.weeks[plan.weeks.length - 1]?.index

  // Posting tasks (and content tasks for a channel) open Content Studio with that channel preselected
  const openTask = (t: GoalTask) => {
    const ch = isChannelId(t.channel) ? t.channel : t.source.id.startsWith('channel:') ? t.source.id.slice(8) : null
    if (isChannelId(ch)) setStudioIntent({ appId: app.id, channel: ch, ...(t.topic?.pillar ? { pillar: t.topic.pillar } : {}), ...(t.topic?.idea ? { idea: t.topic.idea } : {}), ...(t.topic?.text ? { text: t.topic.text } : {}) })
    setView(t.source.view as ViewType)
  }

  // Channels you post on — older plans have none saved; Markr suggests them from the same data as setup
  const chosen = goalChannels(g)
  const [editingCh, setEditingCh] = useState(false)
  const [draftCh, setDraftCh] = useState<ChannelId[]>(() => g.channels ? chosen : defaultGoalChannels(app))
  const restHasPosting = !!currentWeek?.days.some(d => d.date >= today && d.tasks.some(t => isChannelId(t.channel)))
  const canAddPosting = !!currentWeek && !restHasPosting
  const addPosting = async (p: GoalPlan) => {
    const r = addPostingToWeek(p, currentWeek!.index, today, contentTopics(app))
    if (await update(r.plan)) toast(r.added ? `Added ${r.added} posting task${r.added === 1 ? '' : 's'} to this week` : 'No room left this week for posting tasks')
  }

  return (
    <>
      <Card>
        <CardHeader title={`🎯 A plan toward ${g.target} ${g.metric_label}`} action={
          <span style={{ fontSize: 11, color: 'var(--text3)' }}>Day {st.day} of {g.duration_days} · ends {fmtDate(plan.end_date)}</span>
        } />
        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', fontSize: 12, color: 'var(--text2)', marginBottom: 10 }}>
          <span>Now: <strong style={{ color: 'var(--text)' }}>{st.latest}</strong></span>
          <span>Started at {g.start_value}</span>
          <span>Path by today: ~{Math.round(st.expected)}</span>
          {g.target !== g.original_target && <span>Target lowered from {g.original_target}</span>}
        </div>
        {plan.feasibility_measured?.changed
          ? <FeasibilityBox f={plan.feasibility_measured} title={`From your check-ins (was ${FEASIBILITY_TEXT[plan.feasibility.label]})`} />
          : <FeasibilityBox f={plan.feasibility_measured ?? plan.feasibility} title={plan.feasibility_measured ? 'From your check-ins' : 'Feasibility'} />}
        {editingPace ? (
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 10 }}>
            <div><span style={label}>Gained in the 7 days before the plan</span><input style={{ ...input, width: 170 }} inputMode="numeric" value={gainedIn} onChange={e => setGainedIn(e.target.value)} placeholder="optional" /></div>
            <div><span style={label}>Approx. weekly visitors</span><input style={{ ...input, width: 170 }} inputMode="numeric" value={visitorsIn} onChange={e => setVisitorsIn(e.target.value)} placeholder="optional" /></div>
            <button style={small()} onClick={async () => {
              if (await update(setPaceInputs(plan, numOrNull(gainedIn), numOrNull(visitorsIn)))) { setEditingPace(false); toast('Feasibility updated') }
            }}>Save</button>
            <button style={small(false)} onClick={() => setEditingPace(false)}>Cancel</button>
          </div>
        ) : (
          <div style={{ marginTop: 8 }}>
            <button style={small(false)} onClick={() => { setGainedIn(g.gained_last_7 != null ? String(g.gained_last_7) : ''); setVisitorsIn(g.weekly_visitors != null ? String(g.weekly_visitors) : ''); setEditingPace(true) }}>
              {plan.feasibility.label === 'unknown' ? 'Add your pace' : 'Edit pace inputs'}
            </button>
          </div>
        )}
        {behind && (
          <div style={{ marginTop: 10, fontSize: 12, lineHeight: 1.6, padding: '10px 12px', borderRadius: 8, background: 'rgba(212,138,10,.08)', border: '1px solid rgba(212,138,10,.3)' }}>
            <strong>Behind the straight-line path.</strong> {behind.text}<br />{behind.suggestion}
            {st.projected !== null && st.projected > g.start_value && st.projected < g.target && (
              <div style={{ marginTop: 6 }}><button style={small(false)} onClick={() => update({ ...plan, goal: { ...g, target: st.projected! } })}>Lower target to {st.projected}</button></div>
            )}
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title={`Today · ${fmtDate(today)}`} />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {tasks.length
            ? tasks.map(t => <TaskRow key={t.id} t={t} tags={tagsForTask(t, places)} finding={findingOf(t, currentWeek?.start_date ?? plan.start_date)} post={postActions(t, true)} onSource={() => openTask(t)} onStatus={s => update(setTaskStatus(plan, t.id, s))} />)
            : <div style={{ fontSize: 12, color: 'var(--text3)' }}>{currentWeek ? 'Nothing planned for today — a catch-up day.' : 'This week isn\'t planned yet — plan it below.'}</div>}
        </div>
        <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border)' }}>
          <span style={label}>Daily check-in</span>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input style={{ ...input, width: 130 }} inputMode="numeric" value={value} onChange={e => setValue(e.target.value)} placeholder={`${g.metric_label} now`} aria-label={`Current ${g.metric_label}`} />
            <input style={{ ...input, flex: 1, minWidth: 200 }} maxLength={140} value={note} onChange={e => setNote(e.target.value)} placeholder='Optional note, e.g. "post in IH Help got 3 replies"' aria-label="Check-in note" />
            <button style={btn()} disabled={numOrNull(value) === null && !note.trim()} onClick={async () => {
              if (await update(applyCheckin(plan, today, numOrNull(value), note.trim() || null))) toast('Check-in saved')
            }}>{checkin ? 'Update' : 'Check in'}</button>
          </div>
          <div style={hint}>Next week's plan leans toward what your notes say worked.</div>
        </div>
      </Card>

      <Card>
        <CardHeader title="Regular posting" action={!editingCh && <button style={small(false)} onClick={() => { setDraftCh(g.channels ? chosen : defaultGoalChannels(app)); setEditingCh(true) }}>{g.channels ? 'Edit channels' : 'Choose channels'}</button>} />
        {editingCh ? (
          <>
            <ChannelPicker value={draftCh} onChange={setDraftCh} minutes={g.minutes_per_day} />
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
              <button style={small()} onClick={async () => {
                const p = { ...plan, goal: { ...g, channels: draftCh } }
                setEditingCh(false)
                if (canAddPosting && draftCh.length) await addPosting(p)
                else if (await update(p)) toast('Channels saved — used from the next planned week')
              }}>{canAddPosting && draftCh.length ? 'Save and add posting to the rest of this week' : 'Save'}</button>
              <button style={small(false)} onClick={() => setEditingCh(false)}>Cancel</button>
            </div>
            {canAddPosting && draftCh.length > 0 && <div style={hint}>Adding to this week uses no AI call — posts are fitted around the tasks already planned.</div>}
          </>
        ) : (
          <div style={{ fontSize: 12, color: 'var(--text2)', lineHeight: 1.6 }}>
            {chosen.length
              ? <>Posting on {chosen.map(c => CHANNEL_LABEL[c]).join(', ')} — scheduled into each week you plan.</>
              : g.channels ? 'No posting channels chosen.' : 'This plan was made before posting channels existed — choose them to get regular posting tasks.'}
            {contentPillars(app).length === 0 && (
              <div style={hint}>
                {app.name} has no content pillars yet, so posting topics come from {contentTopics(app).length ? 'your founder brief or app description' : 'your choice'}.{' '}
                {onEditApp && <button style={{ ...small(false), marginLeft: 4 }} onClick={() => onEditApp(app.id)}>Generate content pillars (Edit app) →</button>}
              </div>
            )}
            {canAddPosting && chosen.length > 0 && (
              <div style={{ marginTop: 8 }}><button style={small()} onClick={() => addPosting(plan)}>Add posting to the rest of this week · no AI call</button></div>
            )}
          </div>
        )}
      </Card>

      {(due !== null || confirmWeek !== null) ? (
        <ConfirmPanel
          title={`Week ${(confirmWeek ?? due)! + 1} is ready to plan${plan.weeks.length ? ' — it uses last week\'s ticks and check-ins' : ''}`}
          action={`Plan week ${(confirmWeek ?? due)! + 1}`} busy={busy}
          onCancel={confirmWeek !== null ? () => setConfirmWeek(null) : undefined}
          onRun={async () => { await planWeek((confirmWeek ?? due)!); setConfirmWeek(null) }} />
      ) : early !== null && (
        <div><button style={btn(false)} onClick={() => setConfirmWeek(early)}>Plan next week (week {early + 1})</button></div>
      )}
      {(due !== null || confirmWeek !== null) && <MissingInputs missing={missing} onGo={goMissing} blocking={false} />}

      <Card>
        <CardHeader title="Weeks" />
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
          {Array.from({ length: weekCount(plan) }, (_, i) => {
            const has = plan.weeks.some(w => w.index === i)
            return <button key={i} style={{ ...small(i === shownWeek), opacity: has ? 1 : 0.5 }} disabled={!has} onClick={() => setOpenWeek(i)}
              title={has ? undefined : missed.includes(i) ? 'Not planned (missed)' : 'Not planned yet'}>Week {i + 1}{missed.includes(i) ? ' · not planned' : ''}</button>
          })}
        </div>
        {plan.weeks.filter(w => w.index === shownWeek).map(w => (
          <div key={w.index} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {w.days.map(d => (
              <div key={d.date}>
                <div style={{ fontSize: 11, fontWeight: 700, color: d.date === today ? 'var(--accent2)' : 'var(--text3)', marginBottom: 4 }}>
                  {fmtDate(d.date)}{d.date === today ? ' · today' : ''}{plan.checkins?.[d.date]?.value != null ? ` · checked in: ${plan.checkins[d.date].value}` : ''}
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {d.tasks.length
                    ? d.tasks.map(t => <TaskRow key={t.id} t={t} tags={tagsForTask(t, places)} finding={findingOf(t, w.start_date)} post={postActions(t, d.date <= today)} compact onSource={() => openTask(t)} onStatus={d.date <= today ? s => update(setTaskStatus(plan, t.id, s)) : undefined} />)
                    : <div style={{ fontSize: 11, color: 'var(--text3)' }}>Catch-up day</div>}
                </div>
              </div>
            ))}
            {w.dropped.count > 0 && (
              <details style={{ fontSize: 11, color: 'var(--text3)' }}>
                <summary>{w.dropped.count} suggestion{w.dropped.count === 1 ? ' was' : 's were'} removed because they weren't grounded in Markr's data</summary>
                <ul style={{ margin: '6px 0 0 16px' }}>{w.dropped.reasons.map((r, i) => <li key={i}>{r}</li>)}</ul>
              </details>
            )}
            {w.posting && w.posting.length > 0 && <div style={hint}>Posting this week: {postingFitText(w.posting, g.minutes_per_day)}.</div>}
            {w.missing_inputs.length > 0 && <div style={hint}>Planned without: {w.missing_inputs.join(', ').replace(/_/g, ' ')}.</div>}
          </div>
        ))}
      </Card>

      <Card>
        <CardHeader title={`Target vs actual · ${g.metric_label}`} />
        <ProgressChart plan={plan} />
        <div style={hint}>The dashed line is a straight-line path to your target, not a forecast.</div>
      </Card>

      <div>
        {confirmEnd
          ? <span style={{ fontSize: 12 }}>End this plan now? It moves to history.{' '}
              <button style={small()} onClick={() => save(finishPlan(col, today))}>End plan</button>{' '}
              <button style={small(false)} onClick={() => setConfirmEnd(false)}>Cancel</button></span>
          : <button style={small(false)} onClick={() => setConfirmEnd(true)}>End plan</button>}
      </div>
    </>
  )
}

// ── Finished / history ───────────────────────────────────────────────────────
function FinishedPlan({ plan, current }: { plan: GoalPlan; current: boolean }) {
  const g = plan.goal
  const o = plan.outcome
  const done = plan.weeks.flatMap(w => w.days.flatMap(d => d.tasks)).filter(t => t.status === 'done').length
  const total = plan.weeks.flatMap(w => w.days.flatMap(d => d.tasks)).length
  const final = o?.final_value ?? latestValue(plan).value
  return (
    <Card>
      <CardHeader title={current ? '🏁 Your last plan finished' : 'Last finished plan'} />
      <div style={{ fontSize: 13, color: 'var(--text2)', lineHeight: 1.6 }}>
        {o?.reached
          ? <>You reached <strong>{final}</strong> {g.metric_label} — your target was {g.target}.</>
          : <>You ended at <strong>{final}</strong> {g.metric_label}, from {g.start_value}. The target was {g.target}{final > g.start_value ? ` — that's ${final - g.start_value} gained` : ''}.</>}
        <br />{fmtDate(plan.start_date)} – {fmtDate(plan.end_date)} · {done} of {total} tasks done · {Object.keys(plan.checkins ?? {}).length} check-ins
      </div>
      {current && <div style={hint}>Set a new goal above to start your next plan.</div>}
      <div style={{ marginTop: 12 }}><ProgressChart plan={plan} /></div>
    </Card>
  )
}
