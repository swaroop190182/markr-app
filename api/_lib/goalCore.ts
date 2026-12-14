// Goal plan core — a day-by-day plan toward a growth goal (e.g. 100 subscribers in 21 days).
// Pure, no imports: shared by the app (src/lib/goal.ts re-exports it) and the daily-email cron
// (api/cron/deliver.ts). Unit-tested in tests/goal.test.ts.
// Every number here is deterministic arithmetic on what the founder entered or checked in —
// the model never computes feasibility, and nothing here promises an outcome.

// ── Shapes (stored in markr_apps.goal_plan) ──────────────────────────────────
export type GoalMetric = 'signups' | 'subscribers' | 'downloads' | 'paid_users' | 'waitlist' | 'custom'
export type FeasibilityLabel = 'realistic' | 'ambitious' | 'unlikely' | 'unknown'
export type GoalTaskType = 'fix' | 'post' | 'outreach' | 'content' | 'measure'
export type GoalTaskStatus = 'todo' | 'done' | 'skipped'
export type MissingInput = 'landing' | 'founder_brief' | 'first100' | 'screenshots' | 'competitor_facts'

export interface GoalSetup {
  metric: GoalMetric
  metric_label: string            // "subscribers", or the custom metric's name
  target: number
  original_target: number         // differs from target when the suggested target was accepted
  start_value: number
  gained_last_7: number | null
  weekly_visitors: number | null
  duration_days: 7 | 14 | 21 | 30
  minutes_per_day: number
  budget: number                  // ₹/month, prefilled from the Budget Planner
  channels?: string[]             // Content Studio channel ids the founder posts on (older plans: unset)
}

export interface Feasibility {
  label: FeasibilityLabel
  required_per_day: number
  current_per_day: number | null
  ratio: number | null            // required ÷ current
  visitor_share: number | null    // required/day ÷ daily visitors
  basis: 'recent_gain' | 'visitors' | 'measured' | 'none'
  suggested_target: number | null
  text: string                    // "Needs ~4.8/day · you're at ~1.4/day (3.4× faster)"
}

export interface GoalTask {
  id: string
  type: GoalTaskType
  title: string
  detail: string
  minutes: number
  source: { id: string; label: string; view: string }   // the Markr item it comes from (view = a ViewType)
  status: GoalTaskStatus
  updated_at?: string
  tags?: GoalTaskTag[]            // from the source place's first-100 data
  channel?: string                // posting task: the Content Studio channel it opens
  topic?: GoalTopic               // posting task: what to write about (Markr's data)
  draft?: { text: string; generated_at: string; edited_at?: string }   // posting task: generated inline
  posted_at?: string              // posting task: "Mark as posted"
  finding?: GoalFinding           // fix task: the saved analysis finding it addresses, quoted
}

// A content pillar (+ saved idea), or — with no pillars — a topic quoted from the founder brief / app description
export interface GoalTopic { pillar?: string; idea?: string; text?: string; from?: 'brief' | 'description' }

// The finding a fix task comes from, quoted from the saved analysis. stale = the analysis predates the plan.
export interface GoalFinding { text: string; source: string; analyzed_at: string | null; stale: boolean }   // stale: > 14 days before the planned week

// Pillar names sometimes come back as markdown ("**", "**Tips**") — keep the words, drop the marks
export function cleanPillar(s: unknown): string {
  return typeof s === 'string' ? s.replace(/[*_#`~>]+/g, '').replace(/\s+/g, ' ').trim() : ''
}
export const isRealText = (s: string): boolean => /[\p{L}\p{N}]/u.test(s)

// "Pillar: Tips" · "Topic: Who Emrise is for: …" · "Topic: your choice" — never empty or a markdown placeholder
export function topicLabel(t: GoalTopic | undefined): string {
  const pillar = cleanPillar(t?.pillar)
  if (isRealText(pillar)) return `Pillar: ${pillar}`
  const text = cleanPillar(t?.text)
  return isRealText(text) ? `Topic: ${text}` : 'Topic: your choice'
}

// A task's description for display. Older posting tasks were saved with "Content pillar: **." when
// the app had no real pillars — shown as "Topic: your choice." instead.
export function taskDetail(t: Pick<GoalTask, 'detail'>): string {
  const d = stripSourceIds(t.detail ?? '')
  return d.replace(/^Content pillar:\s*([^.—\n]*?)\s*(?:—\s*idea:\s*"[^"]*")?\.\s*/, (m, p: string) => isRealText(cleanPillar(p)) ? m : 'Topic: your choice. ')
}

export type GoalTaskTag = 'inactive' | 'paid_community'
export const TASK_TAG_TEXT: Record<GoalTaskTag, string> = {
  inactive: '⏳ may be inactive — check first',
  paid_community: '💳 paid community',
}

// ── Source ids never reach the user ──────────────────────────────────────────
// The model cites sources as ids ("draft:5", "[brief]"); the task's "From:" link names the source.
// Any id left in a title or description is stripped (also applied when showing older saved plans).
const ID_PREFIXES = 'fix|place|draft|screen|channel|comp'
const BRACKETED_ID = new RegExp(String.raw`\[\s*(?:(?:${ID_PREFIXES}):[\w-]+|bottleneck|brief|metric|[a-z_]+:\d+)\s*\]`, 'gi')
const BARE_ID = new RegExp(String.raw`\b(?:${ID_PREFIXES}):[\w-]+\b`, 'gi')

export function stripSourceIds(text: string): string {
  return text
    .replace(BRACKETED_ID, '')
    .replace(BARE_ID, '')
    .replace(/\(\s*\)/g, '')
    .replace(/\s+([,.;:!?)])/g, '$1')
    .replace(/([(])\s+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

export interface GoalDay { date: string; tasks: GoalTask[] }

export interface GoalWeek {
  index: number
  start_date: string
  end_date: string
  generated_at: string
  missing_inputs: MissingInput[]
  dropped: { count: number; reasons: string[] }
  days: GoalDay[]
  posting?: GoalPostingFit[]      // how regular posting was fitted to the time budget
}

// Posts planned per channel this week vs the usual range (fewer when the minutes don't allow it)
export interface GoalPostingFit { channel: string; planned: number; usual_min: number; usual_max: number }

export interface GoalCheckin { value: number | null; note: string | null; at: string }

export interface GoalPlan {
  v: 1
  id: string
  created_at: string
  goal: GoalSetup
  start_date: string              // YYYY-MM-DD, day 1, in the plan's timezone
  end_date: string                // start_date + duration_days − 1
  tz: string                      // IANA timezone, so the cron uses the founder's "today"
  feasibility: Feasibility
  feasibility_measured?: Feasibility & { changed: boolean }
  weeks: GoalWeek[]
  checkins: Record<string, GoalCheckin>
  status: 'active' | 'finished'
  outcome?: { final_value: number; reached: boolean; finished_at: string }
}

export interface GoalPlanColumn { active: GoalPlan | null; last_finished: GoalPlan | null }

// ── Thresholds ───────────────────────────────────────────────────────────────
export const RATIO_REALISTIC = 1.5        // required ≤ 1.5× the current pace
export const RATIO_AMBITIOUS = 3          // required ≤ 3× the current pace
export const SHARE_REALISTIC = 0.03       // visitors-only: ≤ 3% of daily visitors must convert
export const SHARE_CAP = 0.10             // > 10% of daily visitors converting → Unlikely, whatever the pace
export const MEASURED_AFTER = 7           // check-ins with a value before the label is recalculated
export const BEHIND_AFTER_DAYS = 3        // no "behind" verdict in the first days
export const BEHIND_SHARE = 0.8           // behind = gained < 80% of the expected gain so far
export const DURATIONS = [7, 14, 21, 30] as const

export const FEASIBILITY_TEXT: Record<FeasibilityLabel, string> = {
  realistic: 'Realistic', ambitious: 'Ambitious', unlikely: 'Unlikely',
  unknown: 'Not judged yet',
}

// ── Dates (YYYY-MM-DD strings, calendar arithmetic in UTC) ───────────────────
const DAY_MS = 86_400_000
const toUtc = (d: string) => { const [y, m, dd] = d.split('-').map(Number); return Date.UTC(y, m - 1, dd) }
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export const addDays = (d: string, n: number): string => fromUtc(toUtc(d) + n * DAY_MS)
export const daysBetween = (a: string, b: string): number => Math.round((toUtc(b) - toUtc(a)) / DAY_MS)

// Today's date in a timezone (falls back to UTC for an unknown zone)
export function todayIn(tz: string | null | undefined, now: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  } catch {
    return now.toISOString().slice(0, 10)
  }
}

export const endDateFor = (start: string, durationDays: number): string => addDays(start, durationDays - 1)

// ── Number formatting for the feasibility line ───────────────────────────────
export const fmtRate = (n: number): string => n >= 10 ? String(Math.round(n)) : (Math.round(n * 10) / 10).toString()
const fmtPct = (n: number): string => `${n >= 0.1 ? Math.round(n * 100) : Math.round(n * 1000) / 10}%`

// ── Feasibility (deterministic) ──────────────────────────────────────────────
export interface FeasibilityInput {
  target: number
  start_value: number
  duration_days: number
  gained_last_7: number | null
  weekly_visitors: number | null
  metric_label?: string
}

function labelFor(ratio: number | null, share: number | null): FeasibilityLabel {
  if (ratio !== null) {
    const byPace: FeasibilityLabel = ratio <= RATIO_REALISTIC ? 'realistic' : ratio <= RATIO_AMBITIOUS ? 'ambitious' : 'unlikely'
    return share !== null && share > SHARE_CAP ? 'unlikely' : byPace
  }
  if (share !== null) return share <= SHARE_REALISTIC ? 'realistic' : share <= SHARE_CAP ? 'ambitious' : 'unlikely'
  return 'unknown'
}

// Core: required pace vs a known current pace (per day) and/or daily visitors
function assess(o: {
  remaining: number; days: number; start: number; current: number | null; dailyVisitors: number | null; measured: boolean; metric?: string
}): Feasibility {
  const required = o.days > 0 ? Math.max(0, o.remaining) / o.days : 0
  const current = o.current !== null && o.current > 0 ? o.current : null
  const ratio = current !== null ? required / current : null
  const share = o.dailyVisitors !== null && o.dailyVisitors > 0 ? required / o.dailyVisitors : null
  const basis: Feasibility['basis'] = ratio !== null ? (o.measured ? 'measured' : 'recent_gain') : share !== null ? 'visitors' : 'none'

  if (o.remaining <= 0) {
    return { label: 'realistic', required_per_day: 0, current_per_day: current, ratio: null, visitor_share: null, basis, suggested_target: null,
      text: 'The target is already at or below the current value.' }
  }

  const label = labelFor(ratio, share)

  // Suggested target: the most the current signals support as Realistic
  let suggested: number | null = null
  if (label === 'ambitious' || label === 'unlikely') {
    let perDay: number | null = null
    if (current !== null) perDay = current * RATIO_REALISTIC
    if (o.dailyVisitors !== null && o.dailyVisitors > 0) {
      const cap = o.dailyVisitors * (current !== null ? SHARE_CAP : SHARE_REALISTIC)
      perDay = perDay === null ? cap : Math.min(perDay, cap)
    }
    if (perDay !== null) {
      const s = o.start + Math.floor(perDay * o.days)
      suggested = s > o.start ? s : null
    }
  }

  if (label === 'unknown') {
    const need = `Needs about ${fmtRate(required)} ${o.metric?.trim() || 'more'} a day.`
    return { label, required_per_day: required, current_per_day: current, ratio, visitor_share: share, basis, suggested_target: null,
      text: o.measured
        ? `${need} Your check-ins don't show any gain yet, so Markr can't judge your pace.`
        : `${need} Add how many you gained last week, or your weekly visitors, to see if that's realistic — otherwise Markr will judge it after ${MEASURED_AFTER} days of check-ins.` }
  }

  const parts = [`Needs ~${fmtRate(required)}/day`]
  if (current !== null) {
    const pace = o.measured ? `you've averaged ~${fmtRate(current)}/day` : `you're at ~${fmtRate(current)}/day`
    parts.push(ratio! > 1 ? `${pace} (${ratio!.toFixed(1)}× faster)` : `${pace} (within your current pace)`)
  }
  if (share !== null) parts.push(`${fmtPct(share)} of your ~${fmtRate(o.dailyVisitors!)} daily visitors would need to convert`)

  return { label, required_per_day: required, current_per_day: current, ratio, visitor_share: share, basis, suggested_target: suggested, text: parts.join(' · ') }
}

export function feasibility(i: FeasibilityInput): Feasibility {
  return assess({
    remaining: i.target - i.start_value,
    days: i.duration_days,
    start: i.start_value,
    current: i.gained_last_7 !== null && i.gained_last_7 > 0 ? i.gained_last_7 / 7 : null,
    dailyVisitors: i.weekly_visitors !== null && i.weekly_visitors > 0 ? i.weekly_visitors / 7 : null,
    measured: false,
    metric: i.metric_label,
  })
}

// ── Check-ins ────────────────────────────────────────────────────────────────
// Check-ins with a value, oldest first
export function valuedCheckins(plan: GoalPlan): Array<{ date: string; value: number }> {
  return Object.entries(plan.checkins ?? {})
    .filter(([, c]) => typeof c?.value === 'number' && Number.isFinite(c.value))
    .map(([date, c]) => ({ date, value: c.value as number }))
    .sort((a, b) => a.date.localeCompare(b.date))
}

export function latestValue(plan: GoalPlan): { date: string | null; value: number } {
  const v = valuedCheckins(plan)
  return v.length ? v[v.length - 1] : { date: null, value: plan.goal.start_value }
}

// After MEASURED_AFTER check-ins: re-label from the measured pace and the pace still needed.
// null = not enough check-ins yet, or no days left.
export function measuredFeasibility(plan: GoalPlan): (Feasibility & { changed: boolean }) | null {
  const v = valuedCheckins(plan)
  if (v.length < MEASURED_AFTER) return null
  const last = v[v.length - 1]
  const elapsed = Math.max(1, daysBetween(plan.start_date, last.date) + 1)   // day 1 = start_date
  const daysLeft = daysBetween(last.date, plan.end_date)
  if (daysLeft <= 0) return null
  const g = plan.goal
  const f = assess({
    remaining: g.target - last.value,
    days: daysLeft,
    start: last.value,
    current: (last.value - g.start_value) / elapsed,
    dailyVisitors: g.weekly_visitors !== null && g.weekly_visitors > 0 ? g.weekly_visitors / 7 : null,
    measured: true,
    metric: g.metric_label,
  })
  return { ...f, changed: f.label !== plan.feasibility.label }
}

// ── Weeks ────────────────────────────────────────────────────────────────────
export const weekCount = (plan: Pick<GoalPlan, 'goal'>): number => Math.ceil(plan.goal.duration_days / 7)

export function weekBounds(plan: Pick<GoalPlan, 'start_date' | 'end_date'>, index: number): { start_date: string; end_date: string } {
  const start = addDays(plan.start_date, index * 7)
  const end = addDays(start, 6)
  return { start_date: start, end_date: end < plan.end_date ? end : plan.end_date }
}

// The week a date falls in, clamped to the plan (before start → 0, after end → last week)
export function weekIndexFor(plan: Pick<GoalPlan, 'start_date' | 'goal'>, date: string): number {
  const i = Math.floor(daysBetween(plan.start_date, date) / 7)
  return Math.min(Math.max(i, 0), weekCount(plan) - 1)
}

export const lastGeneratedWeek = (plan: GoalPlan): number =>
  plan.weeks.reduce((m, w) => Math.max(m, w.index), -1)

// The week that should be generated now because the previous one has ended (never silently —
// the view shows a confirm panel). After a gap, only the current week; missed weeks stay unplanned.
export function nextWeekDue(plan: GoalPlan, today: string): number | null {
  if (today > plan.end_date || today < plan.start_date) return null
  const current = weekIndexFor(plan, today)
  return current > lastGeneratedWeek(plan) ? current : null
}

// "Plan next week" early: the week after the last generated one, if the plan has one
export function nextWeekEarly(plan: GoalPlan, today: string): number | null {
  if (today > plan.end_date) return null
  const next = lastGeneratedWeek(plan) + 1
  return next < weekCount(plan) ? next : null
}

// Weeks before the last generated one that were never planned (the founder was away)
export function unplannedWeeks(plan: GoalPlan): number[] {
  const have = new Set(plan.weeks.map(w => w.index))
  const out: number[] = []
  for (let i = 0; i < lastGeneratedWeek(plan); i++) if (!have.has(i)) out.push(i)
  return out
}

// ── Status ───────────────────────────────────────────────────────────────────
export interface PlanStatus {
  state: 'active' | 'behind' | 'finished'
  reached: boolean
  latest: number
  expected: number          // linear expected value at the end of yesterday
  projected: number | null  // where the current pace lands by the end date
  day: number               // day number today (1-based, clamped to the plan)
}

export const expectedAt = (g: GoalSetup, daysDone: number): number =>
  g.start_value + (g.target - g.start_value) * Math.min(1, Math.max(0, daysDone) / g.duration_days)

export function planStatus(plan: GoalPlan, today: string): PlanStatus {
  const g = plan.goal
  const latest = latestValue(plan).value
  const daysDone = Math.min(Math.max(daysBetween(plan.start_date, today), 0), g.duration_days)   // full days before today
  const day = Math.min(daysDone + 1, g.duration_days)
  const expected = Math.round(expectedAt(g, daysDone) * 10) / 10
  const projected = daysDone > 0 ? Math.round(g.start_value + ((latest - g.start_value) / daysDone) * g.duration_days) : null
  const reached = latest >= g.target
  if (reached || today > plan.end_date) return { state: 'finished', reached, latest, expected, projected, day }
  const behind = daysDone >= BEHIND_AFTER_DAYS && (latest - g.start_value) < BEHIND_SHARE * (expected - g.start_value)
  return { state: behind ? 'behind' : 'active', reached, latest, expected, projected, day }
}

// ── Today ────────────────────────────────────────────────────────────────────
export function todaysTasks(plan: GoalPlan | null | undefined, today: string): GoalTask[] {
  if (!plan || plan.status !== 'active') return []
  for (const w of plan.weeks) for (const d of w.days) if (d.date === today) return d.tasks
  return []
}

// Target vs actual, one point per day (actual = null on days without a check-in)
export function chartSeries(plan: GoalPlan): Array<{ day: number; date: string; target: number; actual: number | null }> {
  const g = plan.goal
  const out: Array<{ day: number; date: string; target: number; actual: number | null }> = [
    { day: 0, date: addDays(plan.start_date, -1), target: g.start_value, actual: g.start_value },
  ]
  for (let d = 1; d <= g.duration_days; d++) {
    const date = addDays(plan.start_date, d - 1)
    const c = plan.checkins?.[date]
    out.push({ day: d, date, target: Math.round(expectedAt(g, d) * 10) / 10, actual: typeof c?.value === 'number' ? c.value : null })
  }
  return out
}

// "Your landing page audit (5 Dec) found: “…”" — plus the re-run note when it predates the plan
export function findingLine(f: GoalFinding): string {
  const when = f.analyzed_at ? ` (${f.analyzed_at.slice(0, 10)})` : ''
  return `${f.source}${when} found: “${f.text}”${f.stale ? ' — re-run your landing page audit first: this finding is more than 14 days old.' : ''}`
}

// ── Daily email section ──────────────────────────────────────────────────────
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const TYPE_EMOJI: Record<GoalTaskType, string> = { fix: '🔧', post: '📣', outreach: '✉️', content: '✍️', measure: '📊' }

// "Today's goal tasks" block for the existing daily email; '' when there's nothing to show
export function goalEmailSection(plan: GoalPlan | null | undefined, today: string, appUrl: string): string {
  if (!plan || plan.status !== 'active' || today > plan.end_date) return ''
  const tasks = todaysTasks(plan, today).filter(t => t.status === 'todo')
  if (!tasks.length) return ''
  const st = planStatus(plan, today)
  const g = plan.goal
  const rows = tasks.map(t => `
      <div style="padding:10px 0;border-bottom:1px solid rgba(255,255,255,.06);">
        <div style="font-size:14px;color:#f0f0f5;font-weight:600;">${TYPE_EMOJI[t.type] ?? '•'} ${esc(stripSourceIds(t.title))} <span style="font-size:11px;color:rgba(255,255,255,.4);font-weight:400;">· ~${Math.round(t.minutes)} min</span></div>
        ${(t.tags ?? []).length ? `<div style="font-size:11px;color:#f5a623;margin-top:3px;">${(t.tags ?? []).map(g => esc(TASK_TAG_TEXT[g] ?? '')).join(' · ')}</div>` : ''}
        ${t.detail ? `<div style="font-size:13px;color:rgba(255,255,255,.7);line-height:1.6;margin-top:4px;">${esc(taskDetail(t))}</div>` : ''}
        ${t.finding ? `<div style="font-size:12px;color:rgba(255,255,255,.6);line-height:1.5;margin-top:4px;border-left:2px solid rgba(165,153,255,.5);padding-left:8px;">${esc(findingLine(t.finding))}</div>` : ''}
        <div style="font-size:11px;color:rgba(165,153,255,.8);margin-top:4px;">From: ${esc(t.source.label)}</div>
      </div>`).join('')
  return `
    <div style="background:#1a1a2e;border:1px solid rgba(52,211,153,.3);border-radius:12px;padding:20px;margin-bottom:16px;">
      <div style="font-size:13px;font-weight:700;color:#34d399;margin-bottom:2px;">🎯 Today's goal tasks</div>
      <div style="font-size:11px;color:rgba(255,255,255,.4);margin-bottom:8px;">Day ${st.day} of ${g.duration_days} · a plan toward ${g.target} ${esc(g.metric_label)} · at ${st.latest} now</div>
      ${rows}
      <div style="margin-top:12px;font-size:12px;"><a href="${appUrl}" style="color:#a599ff;text-decoration:none;">Check in and tick tasks off in Markr →</a></div>
    </div>`
}
