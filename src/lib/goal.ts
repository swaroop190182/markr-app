// Goal plan — grounding, prompts and plan updates. Pure (no Supabase/React) so it can be
// unit-tested (tests/goal.test.ts). Dates, feasibility, weeks, status and the email section live
// in api/_lib/goalCore.ts (shared with the daily-email cron) and are re-exported here.
//
// Grounding: the model may only use Markr's own stored data for this app, given to it as a
// numbered SOURCES list. Every task must cite one source; filterGroundedTasks() then drops any
// task that cites an unknown source, names a community that isn't a confirmed first-100 place,
// is a paid tactic at ₹0, or states a figure (a fact or claim) that isn't in the sources.

import type { AppData, ViewType } from '../types'
import type { GoalPlan, GoalPlanColumn, GoalSetup, GoalTask, GoalTaskType, GoalTaskStatus, GoalTaskTag, GoalWeek, GoalDay, GoalPostingFit, GoalTopic, GoalFinding, MissingInput } from '../../api/_lib/goalCore.ts'
import {
  stripSourceIds, daysBetween, cleanPillar, isRealText, feasibility, measuredFeasibility, weekBounds, weekCount, addDays, endDateFor, planStatus, latestValue, FEASIBILITY_TEXT,
} from '../../api/_lib/goalCore.ts'
import { readFirst100, placeTypeLabel, type First100Place } from './first100.ts'
import { sourcedCompetitorFacts } from './competitors.ts'
import { readCompetitive } from './founder.ts'
import { budgetRule, budgetLabel, isPaidChannel, readGtm } from './gtm.ts'
import { realBottleneck } from './bottleneck.ts'
import { marketingChannelToId, isChannelId, CHANNEL_LABEL, type ChannelId } from './channels.ts'

export * from '../../api/_lib/goalCore.ts'

// ── Cost ─────────────────────────────────────────────────────────────────────
export const GOAL_FEATURE = 'goal_week'     // logged per call by /api/claude (timing + usage)
export const GOAL_WEEK_CALLS = 1            // one call per week…
export const GOAL_WEEK_MAX_CALLS = 2        // …plus one repair call only if the JSON is cut off / invalid
export const GOAL_WEEK_MAX_TOKENS = 2500
export const GOAL_SYSTEM = 'You plan small daily growth tasks for an indie founder. Use only the SOURCES given. Output ONLY valid JSON, no markdown.'

export const MAX_TASKS_PER_DAY = 3
export const TASK_TYPES: GoalTaskType[] = ['fix', 'post', 'outreach', 'content', 'measure']

export const METRIC_LABELS: Record<GoalSetup['metric'], string> = {
  signups: 'signups', subscribers: 'subscribers', downloads: 'downloads', paid_users: 'paid users', waitlist: 'waitlist sign-ups', custom: '',
}

// ── Sources ──────────────────────────────────────────────────────────────────
export interface GoalSource {
  id: string          // what the model cites: "fix:1", "place:2", "channel:linkedin", "metric"… — never shown to users
  label: string       // shown on the task as "From: …"
  name?: string       // display name used in task text in place of a leaked id (defaults to label)
  text: string        // what the model sees
  view: ViewType      // where the item lives in Markr
  place?: number      // place:n / draft:n → n (same community)
  tags?: GoalTaskTag[]
  finding?: GoalFinding   // bottleneck / fix:n — the saved analysis's own words, attached to fix tasks
}

// Sourced rules / member info that say joining costs money or is limited to paying members
const PAID_COMMUNITY = /\b(?:paid\s+(?:community|membership|members?|group|subscription|access|tier|plan)|members?[- ]only|membership\s+(?:fee|is\s+paid|required|costs?)|subscription\s+required|premium\s+(?:members?|membership|community|tier|access)|requires?\s+(?:a\s+)?(?:paid|premium)\b)/i

// The landing-page items fix tasks may come from, each with its finding quoted from the CURRENT saved analysis
const dateOnly = (iso: string | null | undefined) => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : null)
// An audit counts as current up to STALE_AUDIT_DAYS before the reference date (the week being planned)
export const STALE_AUDIT_DAYS = 14
export function landingFindings(app: Pick<AppData, 'url_analysis' | 'ai_recommendations' | 'ai_recommendations_at'>, planStart?: string): Array<Omit<GoalSource, 'finding'> & { finding: GoalFinding }> {
  const ua = app.url_analysis
  const out: Array<Omit<GoalSource, 'finding'> & { finding: GoalFinding }> = []
  const stale = (at: string | null) => !!planStart && !!at && daysBetween(at, planStart) > STALE_AUDIT_DAYS
  const bn = realBottleneck(ua)
  if (bn && isRealText(bn.issue ?? '')) {
    const at = dateOnly(ua?.analyzed_at)
    out.push({ id: 'bottleneck', label: `Landing page bottleneck: ${bn.label}`, name: `your ${bn.label} bottleneck`, view: 'overview',
      text: `#1 landing-page bottleneck: ${bn.label}${bn.score !== null ? ` (${bn.score}/10)` : ''}. The audit's finding, verbatim: "${clip(bn.issue, 240)}"`,
      finding: { text: clip(bn.issue, 240), source: `Your landing page audit (${bn.label})`, analyzed_at: at, stale: stale(at) } })
  }
  const recAt = dateOnly(app.ai_recommendations_at) ?? dateOnly(ua?.analyzed_at)
  ;(app.ai_recommendations?.priority_fixes ?? []).slice(0, 5).forEach((f, i) => {
    if (!f?.fix) return
    out.push({ id: `fix:${i + 1}`, label: `Landing page fix: ${clip(f.fix, 60)}`, name: 'the landing page fix', view: 'overview',
      text: `Recommended fix, verbatim: "${clip(f.fix, 120)}" — how: "${clip(f.how, 220)}"`,
      finding: { text: clip(f.fix, 160), source: 'Your landing page recommendations', analyzed_at: recAt, stale: stale(recAt) } })
  })
  return out
}

// A fix task's finding: saved on the task, or (older plans) looked up in the current saved analysis
export function findingForTask(t: Pick<GoalTask, 'source' | 'finding'>, app: Pick<AppData, 'url_analysis' | 'ai_recommendations' | 'ai_recommendations_at'>, planStart: string): GoalFinding | null {
  if (t.finding) return t.finding
  if (t.source.id !== 'bottleneck' && !/^fix:\d+$/.test(t.source.id)) return null
  return landingFindings(app, planStart).find(f => f.id === t.source.id)?.finding ?? null
}

export function placeTags(p: Pick<First100Place, 'possibly_inactive' | 'rules' | 'members'>): GoalTaskTag[] {
  const tags: GoalTaskTag[] = []
  if (p.possibly_inactive) tags.push('inactive')
  if (PAID_COMMUNITY.test(`${p.rules?.value ?? ''} ${p.members?.value ?? ''}`)) tags.push('paid_community')
  return tags
}

// Tags for a saved task, from the current first-100 data (older plans were saved without tags)
export function tagsForTask(t: Pick<GoalTask, 'source' | 'tags'>, places: First100Place[]): GoalTaskTag[] {
  if (t.tags) return t.tags
  const m = /^(?:place|draft):(\d+)$/.exec(t.source.id)
  const p = m ? places[Number(m[1]) - 1] : undefined
  return p ? placeTags(p) : []
}

export const MISSING_INFO: Record<MissingInput, { label: string; action: string; view: ViewType }> = {
  landing:          { label: 'No landing page analysis yet — no page fixes can be planned.',               action: 'Analyze your landing page', view: 'overview' },
  founder_brief:    { label: 'No founder brief yet — tasks won\'t assume who your audience is.',           action: 'Add a founder brief (Edit app)', view: 'overview' },
  first100:         { label: 'No confirmed places from "Where your first 100 users are" — no community posts or outreach can be planned.', action: 'Find places', view: 'marketing' },
  screenshots:      { label: 'No analyzed product screenshots — no in-product fixes from screens.',         action: 'Add screenshots in Content Studio', view: 'studio' },
  competitor_facts: { label: 'No sourced competitor facts — tasks won\'t mention competitors.',            action: 'Run Competitive Intelligence', view: 'insights' },
}

const clip = (s: unknown, n: number) => { const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''; return t.length <= n ? t : t.slice(0, n - 1).trimEnd() + '…' }

export function confirmedPlaces(app: AppData): First100Place[] {
  return readFirst100(app.gtm_analysis)?.places ?? []
}

// `excluded`: confirmed places left out because they're paid / members-only and the budget is ₹0
// planStart: the start of the week being planned — a landing-page analysis more than 14 days older is flagged stale ("re-run your audit first")
export function buildGoalSources(app: AppData, budget: number, postOn: ChannelId[] = [], planStart?: string): { sources: GoalSource[]; missing: MissingInput[]; places: First100Place[]; excluded: string[] } {
  const sources: GoalSource[] = []
  const missing: MissingInput[] = []
  const excluded: string[] = []

  // Landing page: real bottleneck (only a dimension below 7) + AI priority fixes
  const ua = app.url_analysis
  if (!ua) missing.push('landing')
  for (const f of landingFindings(app, planStart)) {
    const stale = f.finding.stale ? ` [OLD AUDIT FROM ${f.finding.analyzed_at?.slice(0, 10)}, MORE THAN ${STALE_AUDIT_DAYS} DAYS BEFORE THIS WEEK — the page may have changed]` : ''
    sources.push({ ...f, text: `${f.text}${stale}` })
  }

  // Founder brief (intent, not evidence)
  const b = app.founder_brief
  const briefText = [b?.intended_audience && `Audience: ${clip(b.intended_audience, 200)}`, b?.vision && `Vision: ${clip(b.vision, 200)}`, b?.mission && `Mission: ${clip(b.mission, 200)}`].filter(Boolean).join(' · ')
  if (briefText) sources.push({ id: 'brief', label: 'Founder brief', name: 'your founder brief', view: 'overview', text: briefText })
  else missing.push('founder_brief')

  // Product screenshots: friction points and UI issues
  const shots = (app.screenshot_vision?.screenshots ?? []).filter(s => s.analysis)
  if (!shots.length) missing.push('screenshots')
  shots.slice(0, 6).forEach((s, i) => {
    const a = s.analysis!
    const issues = [...(a.friction_points ?? []), ...(a.ui_issues ?? [])].slice(0, 3)
    if (issues.length) sources.push({ id: `screen:${i + 1}`, label: `Screenshot: ${s.label} screen`, name: `your ${s.label} screen`, view: 'studio', text: `${s.label} screen issues: ${issues.map(x => clip(x, 120)).join('; ')}` })
  })

  // Confirmed places + their drafts ("Where your first 100 users are"). Ids keep the saved order;
  // active places are listed first so the plan leans on them.
  const places = confirmedPlaces(app)
  if (!places.length) missing.push('first100')
  const order = places.map((p, i) => ({ p, n: i + 1 })).sort((a, b) => Number(!!a.p.possibly_inactive) - Number(!!b.p.possibly_inactive))
  for (const { p, n } of order) {
    const tags = placeTags(p)
    if (budget <= 0 && tags.includes('paid_community')) { excluded.push(p.name); continue }   // costs money to join
    const rules = p.rules?.value ? ` Rules: ${clip(p.rules.value, 160)}.` : ''
    const link = p.no_link ? ' Post WITHOUT a link (rules don\'t clearly allow promotion).' : ''
    const flags = (tags.includes('inactive') ? ' POSSIBLY INACTIVE — use on at most one day this week, and prefer active places.' : '')
      + (tags.includes('paid_community') ? ' PAID / MEMBERS-ONLY community.' : '')
    sources.push({ id: `place:${n}`, label: `${p.name} (${placeTypeLabel(p)})`, name: p.name, view: 'marketing', place: n, tags,
      text: `${p.name} — ${placeTypeLabel(p)} — ${p.url}. Why: ${clip(p.why, 140)}.${rules}${link}${flags}` })
    if (p.draft) sources.push({ id: `draft:${n}`, label: `Draft for ${p.name}`, name: `your ${p.name} draft`, view: 'marketing', place: n, tags,
      text: `Ready draft for ${p.name} (place:${n}): "${clip(p.draft, 200)}"${flags}` })
  }

  // Content Studio channels: GTM-recommended, channels already used, and the ones the founder posts on.
  // Organic posting is free, so a channel stays even when the Marketing plan's version of it was paid
  // (e.g. "LinkedIn Ads") — at ₹0 it's organic posts only; paid ads are excluded by the filter.
  const gtm = readGtm(app.gtm_analysis)
  const channels = new Map<ChannelId, string>()
  for (const ch of Array.isArray(gtm.channels) ? gtm.channels : []) {
    const id = marketingChannelToId(ch?.name ?? '')
    if (!id || channels.has(id)) continue
    const why = budget <= 0 && isPaidChannel(ch)
      ? 'in your Marketing plan as a paid channel — at ₹0, organic posts only (no ads, boosts or sponsorships)'
      : 'recommended in your Marketing plan'
    channels.set(id, ch?.firstAction ? `${why}; first action: ${clip(ch.firstAction, 160)}` : why)
  }
  for (const h of app.post_history ?? []) {
    if (isChannelId(h?.channel) && !channels.has(h.channel)) channels.set(h.channel, 'you already post here with Content Studio')
  }
  for (const id of postOn) if (!channels.has(id)) channels.set(id, 'you post here (goal plan setup)')
  for (const [id, why] of channels) sources.push({ id: `channel:${id}`, label: `Content Studio: ${CHANNEL_LABEL[id]}`, name: CHANNEL_LABEL[id], view: 'studio', text: `${CHANNEL_LABEL[id]} — ${why}` })

  // Sourced competitor facts only (live search / App Store)
  const comps = readCompetitive(app)?.comps ?? []
  let factN = 0
  comps.slice(0, 5).forEach((c: any) => {
    const line = sourcedCompetitorFacts([c]).split('\n').slice(1).join(' ').replace(/^-\s*/, '')
    if (line) { factN++; sources.push({ id: `comp:${factN}`, label: `Competitor fact: ${clip(c.name, 40)}`, name: clip(c.name, 40), view: 'insights', text: line }) }
  })
  if (!factN) missing.push('competitor_facts')

  sources.push({ id: 'metric', label: 'Your daily check-in', name: 'your check-in', view: 'goal', text: 'The goal metric and your daily check-ins (for measure tasks).' })
  return { sources, missing, places, excluded }
}

// ── Regular posting — scheduled in code, no AI call per post ─────────────────
// Usual posts per week and minutes per post (generate in Content Studio → review → post).
export const POSTING: Record<ChannelId, { min: number; max: number; minutes: number }> = {
  linkedin:  { min: 2, max: 3, minutes: 15 },
  twitter:   { min: 3, max: 4, minutes: 10 },
  instagram: { min: 3, max: 3, minutes: 20 },
  facebook:  { min: 2, max: 3, minutes: 10 },
  whatsapp:  { min: 2, max: 3, minutes: 5 },
  youtube:   { min: 1, max: 2, minutes: 30 },
  email:     { min: 1, max: 1, minutes: 25 },
  reddit:    { min: 1, max: 2, minutes: 15 },
}
export const POSTS_PER_DAY = 2      // posting tasks on one day, so other tasks still fit
const POST_SHARE = 0.6              // share of a day's minutes posting may use in a newly planned week

export const goalChannels = (g: Pick<GoalSetup, 'channels'>): ChannelId[] => (g.channels ?? []).filter(isChannelId)

// Setup prefill: channels from the Marketing plan (paid ones too — organic posting is free) + Content Studio history
export function defaultGoalChannels(app: Pick<AppData, 'gtm_analysis' | 'post_history'>): ChannelId[] {
  const out: ChannelId[] = []
  const gtm = readGtm(app.gtm_analysis)
  for (const ch of Array.isArray(gtm.channels) ? gtm.channels : []) {
    const id = marketingChannelToId(ch?.name ?? '')
    if (id && !out.includes(id)) out.push(id)
  }
  for (const h of app.post_history ?? []) if (isChannelId(h?.channel) && !out.includes(h.channel)) out.push(h.channel)
  return out
}

// Content pillars (and their saved post ideas) from Markr's data: Content Studio's pillar suggestions, else the app's pillars
// Pillar names are cleaned of markdown ("**Tips**" → "Tips"); a name with no words ("**") is skipped.
export interface ContentTopic extends GoalTopic { ideas: string[] }
type TopicApp = Pick<AppData, 'pillar_suggestions' | 'pillars'> & Partial<Pick<AppData, 'name' | 'desc' | 'founder_brief'>>

export function contentPillars(app: Pick<AppData, 'pillar_suggestions' | 'pillars'>): ContentTopic[] {
  const out: ContentTopic[] = []
  const add = (name: unknown, ideas: unknown) => {
    const pillar = cleanPillar(name)
    if (!isRealText(pillar) || out.some(t => t.pillar!.toLowerCase() === pillar.toLowerCase())) return
    out.push({ pillar, ideas: (Array.isArray(ideas) ? ideas : []).map(cleanPillar).filter(isRealText) })
  }
  const ps: any = app.pillar_suggestions
  if (Array.isArray(ps)) ps.forEach(x => add(x?.name, x?.ideas))
  else if (ps && typeof ps === 'object') Object.entries(ps).forEach(([k, v]) => add(k, v))
  if (!out.length) (app.pillars ?? []).forEach(p => add(p, []))
  return out
}

// What posting tasks write about: the content pillars; with none, topics quoted from the founder
// brief or the app's description; with neither, [] ("Topic: your choice").
export function contentTopics(app: TopicApp): ContentTopic[] {
  const pillars = contentPillars(app)
  if (pillars.length) return pillars
  const name = app.name || 'your app'
  const b = app.founder_brief
  const out: ContentTopic[] = []
  const quote = (s: unknown) => { const t = cleanPillar(s); return isRealText(t) ? `"${clip(t, 110)}"` : null }
  const aud = quote(b?.intended_audience), mission = quote(b?.mission), vision = quote(b?.vision), desc = quote(app.desc)
  if (aud) out.push({ text: `who ${name} is for — ${aud}`, from: 'brief', ideas: [] })
  if (mission) out.push({ text: `why you built ${name} — ${mission}`, from: 'brief', ideas: [] })
  if (vision && !mission) out.push({ text: `where ${name} is going — ${vision}`, from: 'brief', ideas: [] })
  if (desc) out.push({ text: `what ${name} does — ${desc}`, from: 'description', ideas: [] })
  return out
}

export interface DayLoad { minutes: number; tasks: number }

// Spread each channel's posts across the days so no day goes over its minutes or task cap. Starts at
// the usual maximum per channel and steps down (first to the usual minimum, then below it) until all fit.
export function fitPosting(channels: ChannelId[], dates: string[], minutesPerDay: number, load: Map<string, DayLoad> = new Map(), share = POST_SHARE): { slots: Map<string, ChannelId[]>; fit: GoalPostingFit[] } {
  const D = dates.length
  const chans = channels.filter((c, i) => isChannelId(c) && channels.indexOf(c) === i)
  const usual = (c: ChannelId) => {
    const s = D / 7, min = Math.max(1, Math.round(POSTING[c].min * s))
    return { min, max: Math.max(min, Math.round(POSTING[c].max * s)) }
  }
  const mins = (c: ChannelId) => Math.min(POSTING[c].minutes, minutesPerDay)
  const biggest = Math.max(0, ...chans.map(mins))
  const cap = Math.min(minutesPerDay, Math.max(Math.round(minutesPerDay * share), biggest))
  const counts = new Map(chans.map(c => [c, D ? usual(c).max : 0]))

  const place = () => {
    const rem = dates.map(d => cap - (load.get(d)?.minutes ?? 0))
    const room = dates.map(d => Math.min(POSTS_PER_DAY, MAX_TASKS_PER_DAY - (load.get(d)?.tasks ?? 0)))
    const slots: ChannelId[][] = dates.map(() => [])
    const unplaced: ChannelId[] = []
    const order = [...chans].sort((a, b) => counts.get(b)! - counts.get(a)!)   // most frequent first: they need the spread
    for (const c of order) {
      const n = counts.get(c)!, ci = chans.indexOf(c)
      for (let k = 0; k < n; k++) {
        const ideal = (ci + Math.round((k * D) / n)) % D
        const ok = (d: number) => !slots[d].includes(c) && rem[d] >= mins(c) && room[d] > 0
        const near = (off: number) => (ideal + (off % 2 ? (off + 1) / 2 : -off / 2) + D * 2) % D   // ideal, +1, -1, +2, …
        let day = -1
        for (let off = 0; off < 3 && day < 0; off++) if (ok(near(off)) && !slots[near(off)].length) day = near(off)   // an empty day close by first
        for (let off = 0; off < D * 2 && day < 0; off++) if (ok(near(off))) day = near(off)
        if (day < 0) { unplaced.push(c); continue }
        slots[day].push(c); rem[day] -= mins(c); room[day]--
      }
    }
    return { slots, unplaced }
  }

  for (;;) {
    const { slots, unplaced } = place()
    if (!unplaced.length || ![...counts.values()].some(n => n > 0)) {
      return {
        slots: new Map(dates.map((d, i) => [d, chans.filter(c => slots[i].includes(c))])),
        fit: chans.map(c => ({ channel: c, planned: slots.reduce((n, s) => n + Number(s.includes(c)), 0), usual_min: usual(c).min, usual_max: usual(c).max })),
      }
    }
    // Step down: a channel still above its usual minimum first (the one furthest above); then the channel
    // with the most posts (ties: the longer post), so no single channel is starved
    const above = chans.filter(c => counts.get(c)! > usual(c).min).sort((a, b) => (counts.get(b)! - usual(b).min) - (counts.get(a)! - usual(a).min))[0]
    const c = above ?? chans.filter(x => counts.get(x)! > 0).sort((a, b) => counts.get(b)! - counts.get(a)! || mins(b) - mins(a))[0]
    counts.set(c, counts.get(c)! - 1)
  }
}

const POST_TITLE: Record<ChannelId, string> = {
  linkedin: "Generate today's LinkedIn post → review → post",
  twitter: "Generate today's X post → review → post",
  instagram: "Generate today's Instagram post → review → post",
  facebook: "Generate today's Facebook post → review → post",
  whatsapp: "Generate today's WhatsApp update → review → share",
  youtube: "Generate today's YouTube Short script → review → post",
  email: "Generate this week's newsletter → review → send",
  reddit: "Generate today's Reddit post → review → post",
}

// The posting tasks for some days of a week. The topic rotates through the content pillars.
export function postingTasks(c: {
  weekIndex: number; dates: string[]; channels: ChannelId[]; minutesPerDay: number; budget: number
  topics: ContentTopic[]; load?: Map<string, DayLoad>; share?: number
}): { byDate: Map<string, GoalTask[]>; fit: GoalPostingFit[] } {
  const { slots, fit } = fitPosting(c.channels, c.dates, c.minutesPerDay, c.load, c.share)
  const byDate = new Map<string, GoalTask[]>()
  let k = c.weekIndex * 7
  for (const date of c.dates) {
    byDate.set(date, (slots.get(date) ?? []).map(ch => {
      const t = c.topics.length ? c.topics[k % c.topics.length] : null
      const idea = t?.ideas.length ? t.ideas[Math.floor(k / c.topics.length) % t.ideas.length] : undefined
      k++
      const how = `Generate it here (or in Content Studio), edit it into your own words, post it yourself, then mark it as posted.`
      const what = t?.pillar ? `Content pillar: ${t.pillar}${idea ? ` — idea: "${clip(idea, 120)}"` : ''}.`
        : t?.text ? `Topic: ${t.text}.` : 'Topic: your choice.'
      const detail = `${what} ${how}` + (c.budget <= 0 ? ' Organic only — no ads or boosting.' : '')
      const label = CHANNEL_LABEL[ch]
      return {
        id: `w${c.weekIndex + 1}-${date}-p-${ch}`, type: 'post' as const, title: POST_TITLE[ch], detail,
        minutes: Math.min(POSTING[ch].minutes, c.minutesPerDay),
        source: { id: `channel:${ch}`, label: `Content Studio: ${label}`, view: 'studio' },
        status: 'todo' as const, channel: ch,
        ...(t?.pillar ? { topic: { pillar: t.pillar, ...(idea ? { idea: clip(idea, 200) } : {}) } } : t?.text ? { topic: { text: t.text, ...(t.from ? { from: t.from } : {}) } } : {}),
      }
    }))
  }
  return { byDate, fit }
}

const isPostingTask = (t: GoalTask) => !!t.channel

// Add regular posting to the rest of an already-planned week (from `fromDate`), around its existing
// tasks — no AI call. Does nothing when the rest of the week already has posting tasks.
export function addPostingToWeek(plan: GoalPlan, index: number, fromDate: string, topics: ContentTopic[]): { plan: GoalPlan; added: number } {
  const week = plan.weeks.find(w => w.index === index)
  const channels = goalChannels(plan.goal)
  if (!week || !channels.length) return { plan, added: 0 }
  const days = week.days.filter(d => d.date >= fromDate)
  if (!days.length || days.some(d => d.tasks.some(isPostingTask))) return { plan, added: 0 }
  const load = new Map(days.map(d => [d.date, { minutes: d.tasks.reduce((n, t) => n + t.minutes, 0), tasks: d.tasks.length }]))
  const { byDate, fit } = postingTasks({ weekIndex: index, dates: days.map(d => d.date), channels, minutesPerDay: plan.goal.minutes_per_day, budget: plan.goal.budget, topics, load, share: 1 })
  let added = 0
  const nextWeek: GoalWeek = {
    ...week, posting: fit,
    days: week.days.map(d => { const extra = byDate.get(d.date) ?? []; added += extra.length; return extra.length ? { ...d, tasks: [...d.tasks, ...extra] } : d }),
  }
  return { plan: addWeek(plan, nextWeek), added }
}

// "LinkedIn 3× (usual 2–3) · Instagram 2× (usual 3 — fewer to fit 30 min/day)"
export function postingFitText(fit: GoalPostingFit[], minutesPerDay: number): string {
  return fit.map(f => {
    const usual = f.usual_min === f.usual_max ? `${f.usual_min}` : `${f.usual_min}–${f.usual_max}`
    const label = isChannelId(f.channel) ? CHANNEL_LABEL[f.channel] : f.channel
    return `${label} ${f.planned}×${f.planned < f.usual_min ? ` (usual ${usual} — fewer to fit ${minutesPerDay} min/day)` : ''}`
  }).join(' · ')
}

// Anything besides the check-in to build tasks from?
export const hasGroundingSources = (sources: GoalSource[]): boolean => sources.some(s => s.id !== 'metric')

// ── Plan creation ────────────────────────────────────────────────────────────
export function createPlan(setup: Omit<GoalSetup, 'original_target'> & { original_target?: number }, today: string, tz: string, id: string, now = new Date().toISOString()): GoalPlan {
  const goal: GoalSetup = { ...setup, original_target: setup.original_target ?? setup.target }
  return {
    v: 1, id, created_at: now, goal,
    start_date: today, end_date: endDateFor(today, goal.duration_days), tz,
    feasibility: feasibility(goal),
    weeks: [], checkins: {}, status: 'active',
  }
}

export function readGoalColumn(raw: unknown): GoalPlanColumn {
  const o = raw && typeof raw === 'object' ? raw as any : {}
  return { active: o.active ?? null, last_finished: o.last_finished ?? null }
}

// ── Prompt ───────────────────────────────────────────────────────────────────
const weekday = (d: string) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(d + 'T00:00:00Z').getUTCDay()]

export function weekDates(plan: GoalPlan, index: number): string[] {
  const { start_date, end_date } = weekBounds(plan, index)
  const out: string[] = []
  for (let d = start_date; d <= end_date; d = addDays(d, 1)) out.push(d)
  return out
}

// What happened in the last generated week: tasks done/skipped and the check-ins (values + notes)
export function lastWeekSummary(plan: GoalPlan, beforeIndex: number): string {
  const prev = [...plan.weeks].filter(w => w.index < beforeIndex).sort((a, b) => b.index - a.index)[0]
  if (!prev) return ''
  const lines: string[] = [`LAST PLANNED WEEK (week ${prev.index + 1}) — what the founder did:`]
  for (const d of prev.days) for (const t of d.tasks) lines.push(`- ${d.date} [${t.status.toUpperCase()}] ${t.type} · ${t.source.id} · ${clip(t.title, 80)}`)
  const notes = Object.entries(plan.checkins ?? {}).filter(([date]) => date >= prev.start_date && date <= prev.end_date).sort(([a], [b]) => a.localeCompare(b))
  if (notes.length) {
    lines.push('CHECK-INS:')
    for (const [date, c] of notes) lines.push(`- ${date}: ${c.value ?? '—'} ${plan.goal.metric_label}${c.note ? ` · note: "${clip(c.note, 140)}"` : ''}`)
  }
  return lines.join('\n')
}

export function weekPrompt(c: { app: Pick<AppData, 'name' | 'category'>; plan: GoalPlan; index: number; sources: GoalSource[]; missing: MissingInput[]; scheduled?: Map<string, GoalTask[]> }): string {
  const { plan, index } = c
  const g = plan.goal
  const dates = weekDates(plan, index)
  const latest = latestValue(plan).value
  const f = plan.feasibility_measured ?? plan.feasibility
  const history = lastWeekSummary(plan, index)
  const sched = c.scheduled ?? new Map<string, GoalTask[]>()
  const schedChannels = [...new Set([...sched.values()].flat().map(t => t.channel).filter(isChannelId))]
  const left = (d: string) => {
    const ts = sched.get(d) ?? []
    return { minutes: g.minutes_per_day - ts.reduce((n, t) => n + t.minutes, 0), tasks: MAX_TASKS_PER_DAY - ts.length }
  }
  const dayLine = (d: string) => {
    const ts = sched.get(d) ?? [], l = left(d)
    return `${d} (${weekday(d)})${ts.length ? ` — already scheduled: ${ts.map(t => `${CHANNEL_LABEL[t.channel as ChannelId]} post (${t.minutes} min)`).join(', ')}; left: ${Math.max(0, l.minutes)} min, up to ${Math.max(0, l.tasks)} task(s)` : ''}`
  }
  return `Plan week ${index + 1} of ${weekCount(plan)} of a ${g.duration_days}-day plan toward a growth goal for ${c.app.name}, a ${c.app.category} app.

GOAL: ${g.target} ${g.metric_label} by ${plan.end_date} (started at ${g.start_value}, now ${latest}). Feasibility: ${FEASIBILITY_TEXT[f.label]} — ${f.text}.
TIME: about ${g.minutes_per_day} minutes per day. Plan up to ${MAX_TASKS_PER_DAY} tasks per day whose minutes add up to at most ${g.minutes_per_day}${schedChannels.length ? ', counting the posts already scheduled that day' : ''}.
DAYS: ${schedChannels.length ? '\n' + dates.map(d => `- ${dayLine(d)}`).join('\n') : dates.map(d => `${d} (${weekday(d)})`).join(', ')}
${schedChannels.length ? `REGULAR POSTING is already scheduled by Markr on ${schedChannels.map(ch => CHANNEL_LABEL[ch]).join(', ')}. Do NOT add post or content tasks for these channels; plan the other work around them.\n` : ''}
SOURCES — Markr's own data for this app, the ONLY material you may use:
${c.sources.map(s => `[${s.id}] ${s.text}`).join('\n')}
${c.missing.length ? `\nNOT AVAILABLE (do not fill these gaps with generic advice or assumptions): ${c.missing.join(', ')}\n` : ''}${history ? `\n${history}\n` : ''}
RULES:
- Every task cites exactly ONE source id from SOURCES in "source". No source, no task.
- Source ids are for the "source" field only: never write an id like [draft:5] or place:2 in "title" or "detail" — refer to things by name.
- A place marked POSSIBLY INACTIVE may appear on at most one day this week; plan active places first.
- type: "fix" (a landing-page or product fix from bottleneck / fix: / screen: sources), "post" (publish a confirmed draft: or a Content Studio channel: post), "outreach" (talk to people in a confirmed place:), "content" (write content for a channel: or a draft:), "measure" (check the metric and what worked; source "metric").
- COMMUNITY RULE: name a community only if it is a place: source, using its exact name. Never name any other subreddit, group, forum, Slack/Discord, newsletter or launch site.
- Follow each place's rules exactly as stated in its source (e.g. post without a link).
- Never invent statistics, percentages, prices, member or follower counts, testimonials, quotes or results, and never predict outcomes. Action quantities are fine ("message 5 founders", "reply to 3 posts").
- ${budgetRule(g.budget) || `Budget: ${budgetLabel(g.budget)}.`}
- Fix the landing-page bottleneck early in the plan before driving traffic, when a fix source exists.
- A "fix" task from bottleneck or fix: must act on that source's own finding — name the exact problem it states, in its words. No generic landing-page advice (e.g. "improve your headline", "add social proof") unless that is what the finding says. If the source is marked OLD AUDIT, make the task "Re-run your landing page audit first, then fix: …".
${history ? '- Lean toward the sources and task types that were done or got positive check-in notes last week; rework or drop what was skipped.\n' : ''}- End the week with one short "measure" task.

Return JSON only, no markdown:
{"days":[{"date":"${dates[0]}","tasks":[{"type":"fix","title":"under 80 chars","detail":"what exactly to do, under 240 chars","minutes":20,"source":"fix:1"}]}]}`
}

export const repairPrompt = (original: string): string =>
  `${original}\n\nYour previous answer was cut off or was not valid JSON. Answer again with at most 2 tasks per day and each detail under 160 characters.`

// ── Grounding filter ─────────────────────────────────────────────────────────
const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/[^a-z0-9/]+/g, ' ').replace(/\s+/g, ' ').trim()
const hostOf = (u: string) => { try { return new URL(u).hostname.toLowerCase().replace(/^(www|old|new|np|m)\./, '') } catch { return '' } }

// Platforms that are themselves communities / launch sites — only usable if confirmed as a place
const KNOWN_COMMUNITIES = ['indie hackers', 'hacker news', 'product hunt', 'designer news', 'growthhackers', 'lobsters', 'betalist', 'quora']
// Name words must start upper-case; the community noun may be either case ("Founders Slack", "Founders slack")
const NOUNS = ['slack', 'discord', 'community', 'group', 'forum', 'subreddit', 'newsletter', 'server', 'circle', 'skool']
const COMMUNITY_NOUN = `(?:${NOUNS.flatMap(w => [w, w[0].toUpperCase() + w.slice(1)]).join('|')})`
const NAMED_COMMUNITY = new RegExp(String.raw`\b((?:[A-Z0-9][\w&'.+-]*\s+){1,5})${COMMUNITY_NOUN}\b`, 'g')
const LEADING_STOP = /^(?:(?:your|the|a|an|this|that|our|my|each|any|every|one|relevant|local|online|same|its|their|in|on|to|at|for|from|post|share|join|reply|comment|ask|message|dm|find|check|read)\s+)+/i
// "a Facebook group", "your Email newsletter" — a platform, not a named community
const PLATFORM_ONLY = /^(?:facebook|linkedin|reddit|whatsapp|telegram|discord|slack|google|email|e-mail|instagram|youtube|twitter|x)$/i
const placeKeyOf = (u: string | null | undefined) => { if (!u) return ''; try { const x = new URL(u); return hostOf(u) + x.pathname.replace(/\/+$/, '').toLowerCase() } catch { return '' } }
const SUBREDDIT = /(?:^|[^\w])\/?r\/([A-Za-z0-9_]{2,})/g
const URL_RE = /\bhttps?:\/\/[^\s)"'<>]+/gi

function placeMatchesName(places: First100Place[], name: string): boolean {
  const n = norm(name)
  if (!n) return true
  return places.some(p => { const pn = norm(p.name); return pn.includes(n) || n.includes(pn) })
}

// Communities a task names that aren't confirmed first-100 places ([] = fine)
export function unconfirmedCommunities(text: string, places: First100Place[]): string[] {
  const bad: string[] = []
  // r/name
  for (const m of text.matchAll(SUBREDDIT)) {
    const sub = m[1].toLowerCase()
    const ok = places.some(p => (p.url ?? '').toLowerCase().includes(`/r/${sub}`) || norm(p.name).replace(/\s/g, '').includes(sub))
    if (!ok) bad.push(`r/${m[1]}`)
  }
  // URLs: must be a confirmed place (same host, under its path)
  for (const m of text.matchAll(URL_RE)) {
    const u = m[0].replace(/[.,;:!?]+$/, '')
    const key = placeKeyOf(u)
    const ok = !!key && places.some(p => { const pk = placeKeyOf(p.url); return !!pk && (key === pk || key.startsWith(pk + '/')) })
    if (!ok) bad.push(u)
  }
  // Known community platforms
  const low = norm(text)
  for (const k of KNOWN_COMMUNITIES) if (low.includes(k) && !placeMatchesName(places, k)) bad.push(k)
  // "<Capitalised Name> Slack / Discord / group / forum / newsletter …"
  for (const m of text.matchAll(NAMED_COMMUNITY)) {
    const name = m[1].trim().replace(LEADING_STOP, '').trim()
    if (!name || !/^[A-Z0-9]/.test(name) || PLATFORM_ONLY.test(name)) continue
    if (!placeMatchesName(places, `${name} ${m[0].slice(m[1].length)}`) && !placeMatchesName(places, name)) bad.push(m[0].trim())
  }
  return [...new Set(bad)]
}

// Figures that state a fact or claim (stats, %, prices, counts, results, growth) — allowed only if
// they appear in the sources. Action quantities and durations in instructions are fine.
const DURATION = /^(?:sec|secs|seconds?|min|mins|minutes?|hrs?|hours?|days?|weeks?|months?)$/i
const RESULT_NOUN = /^(?:users?|customers?|signups?|sign-ups?|subscribers?|members?|followers?|reviews?|downloads?|installs?|views?|impressions?|replies|upvotes?|likes?|clicks?|visitors?|visits?|leads?|sales?|conversions?|stars?|ratings?|sessions?|trials?|paying)$/i
const ACTION = /\b(?:message|dm|email|e-mail|contact|reply(?:\s+to)?|respond(?:\s+to)?|comment(?:\s+on)?|interview|ask|invite|reach\s+out(?:\s+to)?|follow\s+up(?:\s+with)?|call|send|thank|tag|answer|onboard|survey|pick|choose|list|identify|welcome|help|nudge|ping|text|talk\s+to|write\s+to|shortlist|review|read)\s+(?:(?:to|with|the|your|top|first|last|newest|recent|existing|new|current|active|of)\s+)*$/i
const SPEND = /\b(?:spend|allocate|budget|cap|up\s+to|max(?:imum)?|no\s+more\s+than)\s+(?:of\s+)?$/i
const FIG = /([$₹€£]\s?)?(\d[\d,]*(?:\.\d+)?)(?:\s?(%|per\s?cent\b|x\b|k\b|m\b|b\b|lakh\b|crore\b))?(?:\s+([A-Za-z-]+))?/g

const normFig = (s: string) => s.toLowerCase().replace(/[\s,]/g, '')

export function unsourcedClaims(text: string, context: string, budget = 0): string[] {
  const ctx = normFig(context)
  const out: string[] = []
  for (const m of text.matchAll(FIG)) {
    const [, cur, num, unit, next] = m
    const before = text.slice(0, m.index ?? 0)
    const n = parseFloat(num.replace(/,/g, ''))
    let claim: string | null = null
    if (cur) {
      // Money: an instruction to spend within the budget is fine; any other amount is a claim (a price, revenue…)
      const withinBudget = budget > 0 && n <= budget && SPEND.test(before.slice(-40))
      if (!withinBudget) claim = `${cur.trim()}${num}${unit ?? ''}`
    } else if (unit) {
      claim = `${num}${unit}`                                               // %, 3x, 10k, 2 lakh
    } else if (/^(?:19|20)\d{2}$/.test(num) && !next?.match(DURATION)) {
      claim = num                                                           // a year
    } else if (next && DURATION.test(next)) {
      claim = null                                                          // "spend 15 minutes"
    } else if (next && RESULT_NOUN.test(next)) {
      claim = ACTION.test(before.slice(-60)) ? null : `${num} ${next}`      // "interview 3 users" ok · "got 3 replies" not
    }
    if (claim && !ctx.includes(normFig(claim))) out.push(claim)
  }
  return out
}

// "Adapt [draft:5] for …" → "Adapt your Sales Group draft for …". Ids of sources Markr doesn't have
// are removed by stripSourceIds rather than named.
export function replaceSourceIds(text: string, byId: Map<string, GoalSource>): string {
  const name = (id: string) => { const s = byId.get(id.toLowerCase()); return s ? (s.name ?? s.label) : null }
  return stripSourceIds(text
    .replace(/\[\s*([a-z_]+(?::[\w-]+)?)\s*\]/gi, (m, id: string) => name(id) ?? m)
    .replace(/\b(?:fix|place|draft|screen|channel|comp):[\w-]+\b/gi, m => name(m) ?? m))
}

export interface RawTask { type?: unknown; title?: unknown; detail?: unknown; minutes?: unknown; source?: unknown }
export interface FilterCtx {
  weekIndex: number
  dates: string[]                 // the week's dates
  sources: GoalSource[]
  places: First100Place[]
  budget: number
  minutesPerDay: number
  context: string                 // text the model was given (sources + goal) — figures in it are sourced
  now?: string
  scheduled?: Map<string, GoalTask[]>   // posting tasks placed in code; they count toward each day's caps
}

export function filterGroundedTasks(rawDays: Array<{ date?: unknown; tasks?: unknown }>, c: FilterCtx): { days: GoalDay[]; dropped: { count: number; reasons: string[] } } {
  const byId = new Map(c.sources.map(s => [s.id, s]))
  const reasons: string[] = []
  const drop = (title: string, why: string) => reasons.push(`"${clip(title, 60) || 'untitled'}": ${why}`)
  const pre = (d: string) => c.scheduled?.get(d) ?? []
  const byDate = new Map<string, GoalTask[]>(c.dates.map(d => [d, [...pre(d)]]))
  const inactiveDays = new Map<number, string>()   // possibly-inactive place → the one day it's planned on
  const used = new Map<string, number>(c.dates.map(d => [d, pre(d).reduce((n, t) => n + t.minutes, 0)]))
  const scheduledChannels = new Set(c.dates.flatMap(d => pre(d).map(t => `channel:${t.channel}`)))

  for (const day of Array.isArray(rawDays) ? rawDays : []) {
    const date = typeof day?.date === 'string' ? day.date : ''
    for (const t of (Array.isArray(day?.tasks) ? day.tasks : []) as RawTask[]) {
      // Ids the model wrote into the text → the source's name; anything id-like left is stripped
      const title = clip(replaceSourceIds(clip(t?.title, 140), byId), 100), detail = clip(replaceSourceIds(clip(t?.detail, 400), byId), 300)
      const text = `${title} ${detail}`
      const type = t?.type as GoalTaskType
      const srcId = typeof t?.source === 'string' ? t.source.trim() : ''
      if (!byDate.has(date))              { drop(title, 'date outside this week'); continue }
      if (!title)                          { drop(title, 'no title'); continue }
      if (!TASK_TYPES.includes(type))      { drop(title, 'unknown task type'); continue }
      const src = byId.get(srcId)
      if (!src)                            { drop(title, `cites "${srcId || 'nothing'}", not a Markr source`); continue }
      const communities = unconfirmedCommunities(text, c.places)
      if (communities.length)              { drop(title, `names ${communities.join(', ')} — not in your confirmed first-100 places`); continue }
      if (c.budget <= 0 && isPaidChannel({ name: text })) { drop(title, 'paid tactic with a ₹0 budget'); continue }
      if (c.budget <= 0 && src.tags?.includes('paid_community')) { drop(title, 'paid / members-only community with a ₹0 budget'); continue }
      if (scheduledChannels.has(src.id) && (type === 'post' || type === 'content')) {
        const ch = src.id.slice('channel:'.length)
        drop(title, `regular ${isChannelId(ch) ? CHANNEL_LABEL[ch] : src.label} posting is already scheduled`); continue
      }
      const claims = unsourcedClaims(text, c.context, c.budget)
      if (claims.length)                   { drop(title, `states ${claims.join(', ')}, which isn't in Markr's data`); continue }

      if (src.place !== undefined && src.tags?.includes('inactive')) {
        const day = inactiveDays.get(src.place)
        if (day && day !== date)           { drop(title, 'possibly inactive place — already planned on another day this week'); continue }
      }

      const list = byDate.get(date)!
      if (list.length >= MAX_TASKS_PER_DAY) { drop(title, `more than ${MAX_TASKS_PER_DAY} tasks that day`); continue }
      const mins = Math.min(Math.max(Math.round(Number(t?.minutes) || 15), 5), c.minutesPerDay)
      const spent = used.get(date)!
      if (list.length > 0 && spent + mins > c.minutesPerDay) { drop(title, `over your ${c.minutesPerDay} minutes that day`); continue }
      used.set(date, spent + mins)
      if (src.place !== undefined && src.tags?.includes('inactive')) inactiveDays.set(src.place, date)
      list.push({
        id: `w${c.weekIndex + 1}-${date}-${list.length + 1}`, type, title, detail, minutes: mins,
        source: { id: src.id, label: src.label, view: src.view },
        status: 'todo',
        ...(src.tags?.length ? { tags: src.tags } : {}),
        ...(src.finding && type === 'fix' ? { finding: src.finding } : {}),
      })
    }
  }
  return { days: c.dates.map(d => ({ date: d, tasks: byDate.get(d)! })), dropped: { count: reasons.length, reasons } }
}

// Context the figures check compares against: the sources plus the goal's own numbers and dates
export function groundingContext(plan: GoalPlan, sources: GoalSource[]): string {
  const g = plan.goal
  return [
    ...sources.map(s => s.text),
    `${g.target} ${g.metric_label}`, `${g.start_value} ${g.metric_label}`, `${latestValue(plan).value} ${g.metric_label}`,
    plan.start_date, plan.end_date, `₹${g.budget}`,
    ...Object.values(plan.checkins ?? {}).map(c => `${c.value ?? ''} ${g.metric_label} ${c.note ?? ''}`),
  ].join('\n')
}

// The week's posting tasks, placed before the AI call so the prompt and the filter can plan around them
export function weekPosting(plan: GoalPlan, index: number, app: Pick<AppData, 'pillar_suggestions' | 'pillars'>): { byDate: Map<string, GoalTask[]>; fit: GoalPostingFit[] } {
  const g = plan.goal
  return postingTasks({ weekIndex: index, dates: weekDates(plan, index), channels: goalChannels(g), minutesPerDay: g.minutes_per_day, budget: g.budget, topics: contentTopics(app) })
}

export function parseWeek(json: any, plan: GoalPlan, index: number, sources: GoalSource[], places: First100Place[], missing: MissingInput[],
  opts: { now?: string; posting?: { byDate: Map<string, GoalTask[]>; fit: GoalPostingFit[] } } = {}): GoalWeek {
  if (!json || !Array.isArray(json.days)) throw new Error('the response had no days')
  const dates = weekDates(plan, index)
  const { days, dropped } = filterGroundedTasks(json.days, {
    weekIndex: index, dates, sources, places, budget: plan.goal.budget, minutesPerDay: plan.goal.minutes_per_day,
    context: groundingContext(plan, sources), scheduled: opts.posting?.byDate,
  })
  if (!days.some(d => d.tasks.length)) throw new Error(`no task survived the grounding check (${dropped.count} dropped)`)
  const { start_date, end_date } = weekBounds(plan, index)
  return {
    index, start_date, end_date, generated_at: opts.now ?? new Date().toISOString(), missing_inputs: missing, dropped, days,
    ...(opts.posting?.fit.length ? { posting: opts.posting.fit } : {}),
  }
}

// ── Plan updates (return new objects) ────────────────────────────────────────
export function addWeek(plan: GoalPlan, week: GoalWeek): GoalPlan {
  return { ...plan, weeks: [...plan.weeks.filter(w => w.index !== week.index), week].sort((a, b) => a.index - b.index) }
}

export function setTaskStatus(plan: GoalPlan, taskId: string, status: GoalTaskStatus, now = new Date().toISOString()): GoalPlan {
  return {
    ...plan,
    weeks: plan.weeks.map(w => ({ ...w, days: w.days.map(d => ({ ...d, tasks: d.tasks.map(t => t.id === taskId ? { ...t, status, updated_at: now } : t) })) })),
  }
}

const updateTask = (plan: GoalPlan, taskId: string, fn: (t: GoalTask) => GoalTask): GoalPlan => ({
  ...plan,
  weeks: plan.weeks.map(w => ({ ...w, days: w.days.map(d => ({ ...d, tasks: d.tasks.map(t => t.id === taskId ? fn(t) : t) })) })),
})

// Posting task: a draft generated inline (or the founder's edit of it)
export function setTaskDraft(plan: GoalPlan, taskId: string, text: string, edited: boolean, now = new Date().toISOString()): GoalPlan {
  return updateTask(plan, taskId, t => ({
    ...t,
    draft: edited && t.draft ? { ...t.draft, text, edited_at: now } : { text, generated_at: now },
  }))
}

// "Mark as posted" ticks the task done
export function markPosted(plan: GoalPlan, taskId: string, now = new Date().toISOString()): GoalPlan {
  return updateTask(plan, taskId, t => ({ ...t, status: 'done', updated_at: now, posted_at: now }))
}

// Edit the pace inputs from the plan page: feasibility is recomputed without restarting the plan
export function setPaceInputs(plan: GoalPlan, gained_last_7: number | null, weekly_visitors: number | null): GoalPlan {
  const goal = { ...plan.goal, gained_last_7, weekly_visitors }
  const next: GoalPlan = { ...plan, goal, feasibility: feasibility(goal) }
  const measured = measuredFeasibility(next)
  if (measured) next.feasibility_measured = measured
  else delete next.feasibility_measured
  return next
}

export function applyCheckin(plan: GoalPlan, date: string, value: number | null, note: string | null, now = new Date().toISOString()): GoalPlan {
  const next: GoalPlan = {
    ...plan,
    checkins: { ...plan.checkins, [date]: { value: value !== null && Number.isFinite(value) ? value : null, note: clip(note, 140) || null, at: now } },
  }
  const measured = measuredFeasibility(next)
  if (measured) next.feasibility_measured = measured
  else delete next.feasibility_measured
  return next
}

// Finished (end date passed or target reached) → moved to last_finished; replaces older history
export function finishPlan(col: GoalPlanColumn, today: string, now = new Date().toISOString()): GoalPlanColumn {
  const p = col.active
  if (!p) return col
  const st = planStatus(p, today)
  return { active: null, last_finished: { ...p, status: 'finished', outcome: { final_value: st.latest, reached: st.reached, finished_at: now } } }
}

export function maybeFinish(col: GoalPlanColumn, today: string): GoalPlanColumn | null {
  return col.active && planStatus(col.active, today).state === 'finished' ? finishPlan(col, today) : null
}

// Honest wording for a plan that's behind, with a concrete suggestion from the numbers
export function behindMessage(plan: GoalPlan, today: string): { text: string; suggestion: string } | null {
  const st = planStatus(plan, today)
  if (st.state !== 'behind') return null
  const g = plan.goal
  const text = `You're at ${st.latest} ${g.metric_label} — the straight-line path would be about ${Math.round(st.expected)} by today.`
  const suggestion = st.projected !== null && st.projected > g.start_value && st.projected < g.target
    ? `At your current pace you'd reach about ${st.projected}. You could lower the target to ${st.projected}, or lean harder on the tasks your check-in notes say worked.`
    : `Lean on the tasks your check-in notes say worked, and make sure the landing-page fixes are done before driving more traffic.`
  return { text, suggestion }
}

export const missingLabel = (m: MissingInput) => MISSING_INFO[m].label

// The Budget Planner's monthly budget saved with the GTM plan; null when it was never set
export function readGtmBudget(gtmRaw: string | null | undefined): number | null {
  const b = readGtm(gtmRaw).budget
  return typeof b === 'number' && b >= 0 ? b : null
}
export { budgetLabel }
