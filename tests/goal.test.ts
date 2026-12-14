// Goal plan: feasibility arithmetic, week rollover, grounding filter (src/lib/goal.ts + api/_lib/goalCore.ts).
// Run with: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  feasibility, measuredFeasibility, createPlan, weekBounds, weekCount, nextWeekDue, nextWeekEarly, unplannedWeeks,
  todayIn, planStatus, applyCheckin, addWeek, finishPlan, behindMessage, todaysTasks, goalEmailSection,
  filterGroundedTasks, unconfirmedCommunities, unsourcedClaims, buildGoalSources, hasGroundingSources, parseWeek, weekDates,
  replaceSourceIds, stripSourceIds, placeTags, tagsForTask,
  fitPosting, postingTasks, setPaceInputs, FEASIBILITY_TEXT, contentPillars, topicLabel, taskDetail, cleanPillar, landingFindings, findingForTask,
  setTaskDraft, markPosted, findingLine, weekPosting, addPostingToWeek, defaultGoalChannels, contentTopics, weekPrompt, postingFitText, POSTING,
  type GoalSource,
} from '../src/lib/goal.ts'
import { setStudioIntent, readStudioIntent, redditSubredditRule } from '../src/lib/channels.ts'
import { confirmedSubreddits } from '../src/lib/first100.ts'

const f = (target: number, start: number, days: number, gain: number | null, visitors: number | null) =>
  feasibility({ target, start_value: start, duration_days: days, gained_last_7: gain, weekly_visitors: visitors })

const setup = (o: Partial<Parameters<typeof createPlan>[0]> = {}) => ({
  metric: 'subscribers' as const, metric_label: 'subscribers', target: 100, start_value: 0, gained_last_7: 10,
  weekly_visitors: null, duration_days: 21 as const, minutes_per_day: 30, budget: 0, ...o,
})
const plan21 = (o = {}) => createPlan(setup(o), '2026-12-01', 'Asia/Kolkata', 'p1', '2026-12-01T00:00:00Z')

// ── Feasibility ──────────────────────────────────────────────────────────────
test('feasibility: pace ratio boundaries (≤1.5 realistic, ≤3 ambitious, else unlikely)', () => {
  assert.equal(f(21, 0, 7, 14, null).label, 'realistic')   // 3/day vs 2/day = 1.5×
  assert.equal(f(42, 0, 7, 14, null).label, 'ambitious')   // 6/day vs 2/day = 3×
  assert.equal(f(43, 0, 7, 14, null).label, 'unlikely')    // 3.07×
  assert.equal(f(21, 0, 7, 14, null).basis, 'recent_gain')
})

test('feasibility: needing >10% of daily visitors to convert is Unlikely, even at a good pace', () => {
  const r = f(21, 0, 7, 14, 140)                           // 3/day of 20 daily visitors = 15%
  assert.equal(r.label, 'unlikely')
  assert.equal(r.suggested_target, 14)                     // min(2×1.5, 20×10%) = 2/day × 7
})

test('feasibility: visitors only when the recent gain is blank or 0', () => {
  assert.equal(f(7, 0, 7, null, 350).label, 'realistic')   // 1 of 50/day = 2%
  const amb = f(21, 0, 7, 0, 350)                          // 3 of 50/day = 6%
  assert.equal(amb.label, 'ambitious')
  assert.equal(amb.basis, 'visitors')
  assert.equal(amb.suggested_target, 10)                   // 50 × 3% × 7 = 10.5 → 10
  assert.equal(f(49, 0, 7, null, 350).label, 'unlikely')   // 14%
})

test('feasibility: both blank → not judged; says what is needed and how to judge it, once', () => {
  const r = feasibility({ target: 100, start_value: 0, duration_days: 21, gained_last_7: null, weekly_visitors: null, metric_label: 'subscribers' })
  assert.equal(r.label, 'unknown')
  assert.equal(r.basis, 'none')
  assert.equal(r.suggested_target, null)
  assert.equal(r.text, "Needs about 4.8 subscribers a day. Add how many you gained last week, or your weekly visitors, to see if that's realistic — otherwise Markr will judge it after 7 days of check-ins.")
  assert.equal(FEASIBILITY_TEXT.unknown, 'Not judged yet')
  assert.doesNotMatch(r.text, /Unknown|check back/)
})

test('feasibility: pace inputs added from the plan page re-label the plan without restarting it', () => {
  const p = plan21({ gained_last_7: null })
  assert.equal(p.feasibility.label, 'unknown')
  const q = setPaceInputs(p, 35, null)                     // 5/day vs 4.8/day needed
  assert.equal(q.feasibility.label, 'realistic')
  assert.equal(q.goal.gained_last_7, 35)
  assert.deepEqual([q.id, q.start_date, q.weeks, q.checkins], [p.id, p.start_date, p.weeks, p.checkins])
  assert.equal(setPaceInputs(q, null, null).feasibility.label, 'unknown')
})

test('feasibility: shows the numbers behind the label', () => {
  assert.equal(f(100, 0, 21, 10, null).text, "Needs ~4.8/day · you're at ~1.4/day (3.3× faster)")
  assert.match(f(10, 0, 7, 14, null).text, /within your current pace/)
  assert.match(f(21, 0, 7, null, 350).text, /6% of your ~50 daily visitors would need to convert/)
})

test('feasibility: suggested target only when not realistic', () => {
  assert.equal(f(42, 0, 7, 14, null).suggested_target, 21)    // 2/day × 1.5 × 7
  assert.equal(f(21, 0, 7, 14, null).suggested_target, null)
  assert.equal(f(142, 100, 7, 14, null).suggested_target, 121) // counts from the current value
})

test('feasibility: a target at or below the current value', () => {
  const r = f(10, 10, 7, 5, null)
  assert.equal(r.required_per_day, 0)
  assert.match(r.text, /already at or below/)
})

test('measured feasibility: needs 7 check-ins, then re-labels from the measured pace', () => {
  let p = plan21()                                         // 100 in 21 days at 10/week → unlikely
  assert.equal(p.feasibility.label, 'unlikely')
  for (let d = 1; d <= 6; d++) p = applyCheckin(p, `2026-12-0${d}`, d * 5, null)
  assert.equal(measuredFeasibility(p), null)
  assert.equal(p.feasibility_measured, undefined)
  p = applyCheckin(p, '2026-12-07', 35, null)              // 5/day measured; 65 left in 14 days = 4.6/day
  assert.equal(p.feasibility_measured?.label, 'realistic')
  assert.equal(p.feasibility_measured?.basis, 'measured')
  assert.equal(p.feasibility_measured?.changed, true)
  assert.match(p.feasibility_measured!.text, /you've averaged ~5\/day/)

  let q = plan21()
  for (let d = 1; d <= 7; d++) q = applyCheckin(q, `2026-12-0${d}`, d * 2, null)   // 2/day: still unlikely
  assert.equal(q.feasibility_measured?.label, 'unlikely')
  assert.equal(q.feasibility_measured?.changed, false)
})

// ── Week rollover ────────────────────────────────────────────────────────────
const week = (p: ReturnType<typeof plan21>, index: number) => ({
  index, ...weekBounds(p, index), generated_at: 'x', missing_inputs: [], dropped: { count: 0, reasons: [] },
  days: weekDates(p, index).map(date => ({ date, tasks: [{ id: `${index}-${date}`, type: 'post' as const, title: 't', detail: '', minutes: 10, source: { id: 'metric', label: 'm', view: 'goal' }, status: 'todo' as const }] })),
})

test('weeks: a 30-day plan is 7,7,7,7,2 days and ends on day 30', () => {
  const p = createPlan(setup({ duration_days: 30 }), '2026-12-01', 'UTC', 'p')
  assert.equal(p.end_date, '2026-12-30')
  assert.equal(weekCount(p), 5)
  assert.deepEqual([0, 1, 2, 3, 4].map(i => weekDates(p, i).length), [7, 7, 7, 7, 2])
  assert.deepEqual(weekBounds(p, 4), { start_date: '2026-12-29', end_date: '2026-12-30' })
})

test('rollover: the next week is due only once the previous week has ended', () => {
  const p = addWeek(plan21(), week(plan21(), 0))
  assert.equal(nextWeekDue(p, '2026-12-07'), null)          // last day of week 1
  assert.equal(nextWeekDue(p, '2026-12-08'), 1)
  assert.equal(nextWeekEarly(p, '2026-12-03'), 1)           // "Plan next week" early
  assert.equal(nextWeekDue(p, '2026-12-22'), null)          // plan over
})

test('rollover: after a gap only the current week is planned; missed weeks stay unplanned', () => {
  let p = addWeek(plan21(), week(plan21(), 0))
  assert.equal(nextWeekDue(p, '2026-12-20'), 2)
  p = addWeek(p, week(p, 2))
  assert.deepEqual(unplannedWeeks(p), [1])
  assert.equal(nextWeekDue(p, '2026-12-20'), null)
  assert.equal(nextWeekEarly(p, '2026-12-20'), null)        // no week 4 in a 21-day plan
})

test("today uses the plan's timezone", () => {
  const now = new Date('2026-12-14T20:00:00Z')
  assert.equal(todayIn('UTC', now), '2026-12-14')
  assert.equal(todayIn('Asia/Kolkata', now), '2026-12-15')  // 01:30 next day
  assert.equal(todayIn('Not/AZone', now), '2026-12-14')     // falls back to UTC
  const p = addWeek(plan21(), week(plan21(), 0))
  assert.equal(todaysTasks(p, todayIn(p.tz, new Date('2026-12-01T20:00:00Z')))[0].id, '0-2026-12-02')
})

test('status: finished after the end date or when the target is reached; behind with honest numbers', () => {
  assert.equal(planStatus(plan21(), '2026-12-22').state, 'finished')
  assert.equal(planStatus(plan21(), '2026-12-22').reached, false)
  const hit = applyCheckin(plan21(), '2026-12-10', 100, null)
  assert.deepEqual([planStatus(hit, '2026-12-10').state, planStatus(hit, '2026-12-10').reached], ['finished', true])

  assert.equal(planStatus(plan21(), '2026-12-03').state, 'active')                      // too early to call it
  const slow = applyCheckin(plan21(), '2026-12-10', 20, null)
  const st = planStatus(slow, '2026-12-11')                                              // expected ~47.6
  assert.equal(st.state, 'behind')
  assert.equal(st.projected, 42)
  assert.match(behindMessage(slow, '2026-12-11')!.text, /You're at 20 subscribers — the straight-line path would be about 48 by today/)

  const col = finishPlan({ active: slow, last_finished: null }, '2026-12-22', 'now')
  assert.equal(col.active, null)
  assert.deepEqual(col.last_finished?.outcome, { final_value: 20, reached: false, finished_at: 'now' })
})

test('email section lists only open tasks for today, escaped', () => {
  let p = addWeek(plan21(), week(plan21(), 0))
  p.weeks[0].days[1].tasks[0].title = 'Post <b>this</b>'
  assert.match(goalEmailSection(p, '2026-12-02', 'https://x'), /Today's goal tasks[\s\S]*Post &lt;b&gt;this&lt;\/b&gt;/)
  assert.equal(goalEmailSection(p, '2026-12-25', 'https://x'), '')
})

// ── Grounding filter ─────────────────────────────────────────────────────────
const places: any[] = [{ name: 'Indie Founders Slack', url: 'https://indiefounders.slack.com/', type: 'online community' }]
const sources: GoalSource[] = [
  { id: 'place:1',          label: 'Indie Founders Slack (Community)', text: 'Indie Founders Slack', view: 'marketing' },
  { id: 'fix:1',            label: 'Landing page fix: add testimonials', text: 'Add testimonials', view: 'overview' },
  { id: 'channel:linkedin', label: 'Content Studio: LinkedIn', text: 'LinkedIn', view: 'studio' },
  { id: 'metric',           label: 'Your daily check-in', text: 'check-in', view: 'goal' },
]
const D1 = '2026-12-01', D2 = '2026-12-02'
const run = (tasks: any[], o: Partial<Parameters<typeof filterGroundedTasks>[1]> = {}, date = D1) =>
  filterGroundedTasks([{ date, tasks }], { weekIndex: 0, dates: [D1, D2], sources, places, budget: 0, minutesPerDay: 60, context: sources.map(s => s.text).join('\n'), ...o })
const kept = (r: ReturnType<typeof run>) => r.days.flatMap(d => d.tasks.map(t => t.title))
const T = (title: string, source = 'place:1', type = 'outreach', minutes = 15, detail = '') => ({ type, title, detail, minutes, source })

test('grounding: a task naming a community not in the confirmed first-100 list is dropped', () => {
  const r = run([T('Share your audit in the Growth Pros Discord'), T('Share your audit in the Indie Founders Slack')])
  assert.deepEqual(kept(r), ['Share your audit in the Indie Founders Slack'])
  assert.equal(r.dropped.count, 1)
  assert.match(r.dropped.reasons[0], /Growth Pros Discord — not in your confirmed first-100 places/)
})

test('grounding: subreddits, known launch sites and URLs must be confirmed places', () => {
  assert.deepEqual(unconfirmedCommunities('Ask on r/SaaS', places), ['r/SaaS'])
  assert.deepEqual(unconfirmedCommunities('Launch on Product Hunt', places), ['product hunt'])
  assert.deepEqual(unconfirmedCommunities('Read https://indiefounders.slack.com/archives/c1 first', places), [])
  assert.deepEqual(unconfirmedCommunities('See https://othergroup.slack.com/', places), ['https://othergroup.slack.com/'])
  assert.deepEqual(unconfirmedCommunities('Post in a relevant Facebook group', places), [])   // generic, names nothing
})

test('grounding: a task citing a source Markr does not have is dropped; label and link come from Markr', () => {
  const r = run([T('Post the draft', 'place:9'), T('Add 3 testimonials above the fold', 'fix:1', 'fix')])
  assert.deepEqual(kept(r), ['Add 3 testimonials above the fold'])
  assert.match(r.dropped.reasons[0], /cites "place:9", not a Markr source/)
  const t = r.days[0].tasks[0]
  assert.deepEqual(t.source, { id: 'fix:1', label: 'Landing page fix: add testimonials', view: 'overview' })
  assert.equal(t.status, 'todo')
})

test('grounding: paid tactics are dropped at ₹0 and allowed within a budget', () => {
  const paid = [T('Run LinkedIn ads to your landing page', 'channel:linkedin', 'post')]
  assert.equal(kept(run(paid)).length, 0)
  assert.match(run(paid).dropped.reasons[0], /paid tactic with a ₹0 budget/)
  assert.equal(kept(run(paid, { budget: 5000 })).length, 1)
})

test('grounding: figures stating a fact or claim are dropped unless sourced', () => {
  assert.deepEqual(unsourcedClaims('This approach got 3 replies last time', 'ctx'), ['3 replies'])
  assert.deepEqual(unsourcedClaims('Boost conversion by 20%', 'ctx'), ['20%'])
  assert.deepEqual(unsourcedClaims('The competitor charges ₹499/mo', 'ctx'), ['₹499'])
  assert.deepEqual(unsourcedClaims('Groups with 10k members convert best', 'ctx'), ['10k'])
  assert.deepEqual(unsourcedClaims('Apps that grew 3x in 2024', 'ctx'), ['3x', '2024'])
  assert.deepEqual(unsourcedClaims('Mention the ₹499/mo price', 'Competitor price ₹499/mo'), [])          // sourced
  assert.deepEqual(unsourcedClaims('Do more of what got 3 replies', 'post in IH Help got 3 replies'), []) // from a check-in note
  const r = run([T('Tell them early users saw 40% more signups')])
  assert.equal(kept(r).length, 0)
})

test('grounding: action quantities and durations in instructions are allowed', () => {
  for (const s of ['Message 5 founders in the Indie Founders Slack', 'Reply to 3 posts', 'Spend 15 minutes on replies',
                   'Interview 3 users about onboarding', 'Reach out to 4 members who asked about pricing', 'Spend ₹500 on one boosted post'])
    assert.deepEqual(unsourcedClaims(s, 'ctx', 5000), [], s)
  assert.deepEqual(kept(run([T('Message 5 founders in the Indie Founders Slack')])), ['Message 5 founders in the Indie Founders Slack'])
})

test('grounding: at most 3 tasks a day, within the minutes budget; dates outside the week dropped', () => {
  const four = [1, 2, 3, 4].map(i => T(`Task ${i}`, 'metric', 'measure', 5))
  const r = run(four)
  assert.deepEqual(kept(r), ['Task 1', 'Task 2', 'Task 3'])
  assert.match(r.dropped.reasons[0], /more than 3 tasks that day/)

  const tight = run([T('First', 'fix:1', 'fix', 20), T('Second', 'fix:1', 'fix', 20)], { minutesPerDay: 30 })
  assert.deepEqual(kept(tight), ['First'])
  assert.match(tight.dropped.reasons[0], /over your 30 minutes/)

  assert.equal(kept(run([T('Later', 'fix:1', 'fix')], {}, '2026-12-09')).length, 0)
})

test('parseWeek fails clearly when no task survives grounding', () => {
  const p = plan21()
  assert.throws(() => parseWeek({ days: [{ date: '2026-12-01', tasks: [T('Ask on r/SaaS')] }] }, p, 0, sources, places as any, []),
    /no task survived the grounding check \(1 dropped\)/)
  const w = parseWeek({ days: [{ date: '2026-12-01', tasks: [T('Share your audit in the Indie Founders Slack')] }] }, p, 0, sources, places as any, ['founder_brief'])
  assert.deepEqual([w.start_date, w.end_date, w.days.length, w.missing_inputs], ['2026-12-01', '2026-12-07', 7, ['founder_brief']])
})

// ── Source ids never reach the user ──────────────────────────────────────────
test('source ids in titles and descriptions become the source name; leftovers are stripped', () => {
  const srcs: GoalSource[] = [
    { id: 'draft:5', label: 'Draft for Sales Group', name: 'your Sales Group draft', text: 'draft', view: 'marketing', place: 5 },
    { id: 'place:1', label: 'Indie Founders Slack (Community)', name: 'Indie Founders Slack', text: 'Indie Founders Slack', view: 'marketing', place: 1 },
    { id: 'brief', label: 'Founder brief', name: 'your founder brief', text: 'brief', view: 'overview' },
  ]
  const byId = new Map(srcs.map(s => [s.id, s]))
  assert.equal(replaceSourceIds('Adapt [draft:5] for Sales Group discussion', byId), 'Adapt your Sales Group draft for Sales Group discussion')
  assert.equal(replaceSourceIds('Post in place:1 using [brief]', byId), 'Post in Indie Founders Slack using your founder brief')
  assert.equal(replaceSourceIds('Reuse [draft:9] (fix:3) today.', byId), 'Reuse today.')          // unknown ids: removed, not named
  assert.equal(replaceSourceIds('Write a brief post', byId), 'Write a brief post')                // plain words untouched
  assert.equal(stripSourceIds('Adapt [draft:5] for Sales Group , then [metric] check'), 'Adapt for Sales Group, then check')
  assert.equal(stripSourceIds('See https://indiefounders.slack.com/x'), 'See https://indiefounders.slack.com/x')

  // End to end: what's stored has no ids, and the "From:" link still names the source
  const r = filterGroundedTasks([{ date: D1, tasks: [{ type: 'post', title: 'Adapt [draft:5] for the Sales Group', detail: 'Use [draft:5] — see place:1.', minutes: 15, source: 'draft:5' }] }],
    { weekIndex: 0, dates: [D1, D2], sources: srcs, places: [...places, { name: 'Sales Group', url: 'https://www.linkedin.com/groups/1/' }] as any, budget: 0, minutesPerDay: 60, context: '' })
  const t = r.days[0].tasks[0]
  assert.equal(t.title, 'Adapt your Sales Group draft for the Sales Group')
  assert.equal(t.detail, 'Use your Sales Group draft — see Indie Founders Slack.')
  assert.doesNotMatch(`${t.title} ${t.detail}`, /\[|\b(?:draft|place|fix|screen|channel|comp):\w/)
  assert.deepEqual(t.source, { id: 'draft:5', label: 'Draft for Sales Group', view: 'marketing' })
})

test('email section never shows a source id, even from an older saved plan', () => {
  const p = addWeek(plan21(), week(plan21(), 0))
  p.weeks[0].days[1].tasks[0].title = 'Adapt [draft:5] for Sales Group'
  const html = goalEmailSection(p, '2026-12-02', 'https://x')
  assert.match(html, /Adapt for Sales Group/)
  assert.doesNotMatch(html, /draft:5/)
})

// ── Possibly-inactive and paid places ────────────────────────────────────────
const inactivePlaces: any[] = [
  { name: 'Quiet Forum', url: 'https://quietforum.example/', type: 'forum', possibly_inactive: true, draft: 'hi', rules: null, members: null },
  { name: 'Busy Slack', url: 'https://busy.slack.com/', type: 'online community', possibly_inactive: false, draft: null,
    rules: { value: 'Members-only community; paid membership required.', source_url: 'https://busy.slack.com/rules' }, members: null },
]

test('places: inactive and paid/members-only are tagged from the first-100 data', () => {
  assert.deepEqual(placeTags(inactivePlaces[0]), ['inactive'])
  assert.deepEqual(placeTags(inactivePlaces[1]), ['paid_community'])
  assert.deepEqual(placeTags({ possibly_inactive: false, rules: { value: 'Be kind. No spam.', source_url: 'x' }, members: null }), [])
  // older saved tasks get their tags from the current data
  assert.deepEqual(tagsForTask({ source: { id: 'draft:1', label: '', view: '' } }, inactivePlaces), ['inactive'])
  assert.deepEqual(tagsForTask({ source: { id: 'fix:1', label: '', view: '' } }, inactivePlaces), [])
})

test('places: active ones are listed first; an inactive place is planned on at most one day a week, tagged', () => {
  const a = app({ gtm_analysis: JSON.stringify({ first100: { places: inactivePlaces, market: 'Global', generated_at: 'x' } }) })
  const { sources: s, places: pl } = buildGoalSources(a, 5000)
  assert.deepEqual(s.filter(x => x.place).map(x => x.id), ['place:2', 'place:1', 'draft:1'])   // active first, ids unchanged
  assert.match(s.find(x => x.id === 'place:1')!.text, /POSSIBLY INACTIVE — use on at most one day this week/)
  assert.match(s.find(x => x.id === 'place:2')!.text, /PAID \/ MEMBERS-ONLY community/)

  const r = filterGroundedTasks([
    { date: D1, tasks: [T('Reply to 2 threads in Quiet Forum', 'place:1'), T('Post your intro in Busy Slack', 'place:2')] },
    { date: D2, tasks: [T('Share the Quiet Forum draft', 'draft:1', 'post'), T('Follow up in Quiet Forum', 'place:1')] },
  ], { weekIndex: 0, dates: [D1, D2], sources: s, places: pl, budget: 5000, minutesPerDay: 60, context: s.map(x => x.text).join('\n') })
  assert.deepEqual(r.days.map(d => d.tasks.map(t => t.title)), [['Reply to 2 threads in Quiet Forum', 'Post your intro in Busy Slack'], []])
  assert.equal(r.dropped.count, 2)
  assert.match(r.dropped.reasons[0], /possibly inactive place — already planned on another day this week/)
  assert.deepEqual(r.days[0].tasks.map(t => t.tags), [['inactive'], ['paid_community']])
  assert.match(goalEmailSection({ ...plan21(), weeks: [{ ...week(plan21(), 0), days: [{ date: D1, tasks: r.days[0].tasks }] }] }, D1, 'https://x'),
    /may be inactive — check first[\s\S]*paid community/)
})

// ── Sources ──────────────────────────────────────────────────────────────────
const app = (o: any = {}): any => ({ id: 1, name: 'Markr', category: 'Productivity', pillars: [], features: [], ...o })

test('sources: missing inputs are reported, never filled', () => {
  const { sources: s, missing } = buildGoalSources(app(), 0)
  assert.deepEqual(missing, ['landing', 'founder_brief', 'screenshots', 'first100', 'competitor_facts'])
  assert.deepEqual(s.map(x => x.id), ['metric'])
  assert.equal(hasGroundingSources(s), false)
})

test('sources: only free GTM channels at ₹0; brief and channels used become sources', () => {
  const gtm = JSON.stringify({ channels: [{ name: 'Meta ads', cost: '₹5000/mo' }, { name: 'LinkedIn thought leadership', cost: '₹0/mo', firstAction: 'Post the teardown' }] })
  const a = app({ gtm_analysis: gtm, founder_brief: { intended_audience: 'solo founders' }, post_history: [{ channel: 'reddit', ts: '', format: '', excerpt: '' }] })
  const ids = buildGoalSources(a, 0).sources.map(x => x.id)
  assert.deepEqual(ids, ['brief', 'channel:linkedin', 'channel:reddit', 'metric'])
  assert.ok(!buildGoalSources(a, 0).missing.includes('founder_brief'))
})

// ── Paid communities at ₹0 ───────────────────────────────────────────────────
test('paid / members-only communities are left out at ₹0 (and their tasks dropped), kept with a budget', () => {
  const a = app({ gtm_analysis: JSON.stringify({ first100: { places: inactivePlaces, market: 'Global', generated_at: 'x' } }) })
  const free = buildGoalSources(a, 0)
  assert.ok(!free.sources.some(x => x.id === 'place:2'))
  assert.deepEqual(free.excluded, ['Busy Slack'])
  assert.ok(buildGoalSources(a, 5000).sources.some(x => x.id === 'place:2'))
  // a paid-community source that still reaches the filter at ₹0 is dropped
  const paidSrc: GoalSource = { id: 'place:2', label: 'Busy Slack', text: 'Busy Slack', view: 'marketing', place: 2, tags: ['paid_community'] }
  const r = filterGroundedTasks([{ date: D1, tasks: [T('Post your intro in Busy Slack', 'place:2')] }],
    { weekIndex: 0, dates: [D1], sources: [paidSrc], places: inactivePlaces, budget: 0, minutesPerDay: 60, context: '' })
  assert.equal(r.dropped.count, 1)
  assert.match(r.dropped.reasons[0], /paid \/ members-only community with a ₹0 budget/)
})

// ── Channels you post on ─────────────────────────────────────────────────────
test('channels: organic posting is allowed at ₹0 even when the Marketing plan suggested the channel as paid; ads are not', () => {
  const gtm = JSON.stringify({ channels: [{ name: 'LinkedIn Ads', cost: '₹5000/mo' }, { name: 'Twitter/X threads', cost: '₹0/mo' }] })
  const a = app({ gtm_analysis: gtm, post_history: [{ channel: 'instagram', ts: '', format: '', excerpt: '' }, { channel: 'nope', ts: '', format: '', excerpt: '' }] })
  assert.deepEqual(defaultGoalChannels(a), ['linkedin', 'twitter', 'instagram'])
  const s = buildGoalSources(a, 0).sources
  assert.match(s.find(x => x.id === 'channel:linkedin')!.text, /organic posts only \(no ads/)
  assert.ok(buildGoalSources(app(), 0, ['youtube']).sources.some(x => x.id === 'channel:youtube'))
  // a paid ad task is still dropped at ₹0
  const r = run([T('Run LinkedIn ads for the launch', 'channel:linkedin', 'post'), T('Comment on 3 LinkedIn posts from founders', 'channel:linkedin', 'outreach')])
  assert.deepEqual(kept(r), ['Comment on 3 LinkedIn posts from founders'])
  assert.match(r.dropped.reasons[0], /paid tactic/)
})

const DATES7 = ['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07']
const perDay = (slots: Map<string, string[]>, ch: string[]) => [...slots.values()].map(cs => cs.reduce((n, c) => n + Math.min(POSTING[c as keyof typeof POSTING].minutes, 999), 0))

test('posting: usual frequency when there is time, spread across days, one post per channel per day', () => {
  const { slots, fit } = fitPosting(['linkedin', 'twitter'], DATES7, 60)
  assert.deepEqual(fit.map(f => [f.channel, f.planned]), [['linkedin', 3], ['twitter', 4]])
  for (const cs of slots.values()) assert.equal(new Set(cs).size, cs.length)
  assert.ok(perDay(slots, []).every(m => m <= 36))                         // ≤ 60% of 60 min on posting
  const li = DATES7.filter(d => slots.get(d)!.includes('linkedin'))
  assert.ok(li.every((d, i) => i === 0 || Date.parse(d) - Date.parse(li[i - 1]) >= 2 * 864e5))   // not on back-to-back days
})

test('posting: fitted to the minutes per day — fewer posts, never over the day', () => {
  const r30 = fitPosting(['linkedin', 'twitter', 'instagram'], DATES7, 30)
  for (const [d, cs] of r30.slots) assert.ok(cs.reduce((n, c) => n + POSTING[c].minutes, 0) <= 20, d)   // cap = max(18, biggest post 20)
  assert.ok(r30.fit.every(f => f.planned >= 2), JSON.stringify(r30.fit))   // fewer posts, but no channel starved
  assert.ok(r30.fit.reduce((n, f) => n + f.planned, 0) <= 7)                // one post a day fits at 30 min
  const r15 = fitPosting(['linkedin', 'twitter', 'instagram'], DATES7, 15)
  for (const cs of r15.slots.values()) assert.ok(cs.length <= 1)
  assert.match(postingFitText(r15.fit, 15), /fewer to fit 15 min\/day/)
  // existing tasks count: a full day gets no post
  const full = fitPosting(['twitter'], DATES7.slice(0, 2), 30, new Map([[DATES7[0], { minutes: 30, tasks: 1 }]]), 1)
  assert.deepEqual(full.slots.get(DATES7[0]), [])
  assert.deepEqual(full.slots.get(DATES7[1]), ['twitter'])
})

test('posting: a short last week scales the frequency down', () => {
  const { fit } = fitPosting(['linkedin', 'twitter'], DATES7.slice(0, 2), 60)
  assert.deepEqual(fit.map(f => [f.channel, f.planned, f.usual_min, f.usual_max]), [['linkedin', 1, 1, 1], ['twitter', 1, 1, 1]])
})

test('posting tasks: open Content Studio on the channel and name the content pillar from Markr data — no post text', () => {
  const topics = contentTopics({ pillar_suggestions: { 'Build in public': ['Share this week\'s numbers you already have'], Tips: [] }, pillars: ['ignored'] } as any)
  assert.deepEqual(topics.map(t => t.pillar), ['Build in public', 'Tips'])
  assert.deepEqual(contentTopics({ pillar_suggestions: null, pillars: ['Education'] } as any), [{ pillar: 'Education', ideas: [] }])
  const { byDate } = postingTasks({ weekIndex: 0, dates: DATES7, channels: ['linkedin'], minutesPerDay: 60, budget: 0, topics })
  const ts = [...byDate.values()].flat()
  assert.equal(ts.length, 3)
  assert.equal(ts[0].title, "Generate today's LinkedIn post → review → post")
  assert.deepEqual(ts[0].source, { id: 'channel:linkedin', label: 'Content Studio: LinkedIn', view: 'studio' })
  assert.equal(ts[0].channel, 'linkedin')
  assert.match(ts[0].detail, /^Content pillar: Build in public — idea: "Share this week's numbers you already have"\. Generate it here \(or in Content Studio\)/)
  assert.match(ts[0].detail, /Organic only — no ads or boosting\.$/)
  assert.equal(ts[1].topic?.pillar, 'Tips')                                 // pillars rotate
  const none = postingTasks({ weekIndex: 0, dates: DATES7.slice(0, 1), channels: ['twitter'], minutesPerDay: 60, budget: 5000, topics: [] })
  const free = [...none.byDate.values()].flat()[0]
  assert.match(free.detail, /^Topic: your choice\. /)
  assert.equal(topicLabel(free.topic), 'Topic: your choice')
})

test('week generation: posting is placed first; the AI plans around it and its own posts for those channels are dropped', () => {
  const p = plan21({ minutes_per_day: 30, channels: ['linkedin'] })
  const posting = weekPosting(p, 0, { pillar_suggestions: { Tips: [] }, pillars: [] } as any)
  const liDays = [...posting.byDate].filter(([, ts]) => ts.length).map(([d]) => d)
  assert.equal(liDays.length, 3)
  const prompt = weekPrompt({ app: { name: 'Markr', category: 'Productivity' }, plan: p, index: 0, sources, missing: [], scheduled: posting.byDate })
  assert.match(prompt, /already scheduled: LinkedIn post \(15 min\); left: 15 min, up to 2 task\(s\)/)
  assert.match(prompt, /Do NOT add post or content tasks for these channels/)
  const d = liDays[0]
  const w = parseWeek({ days: [{ date: d, tasks: [
    T('Write a LinkedIn post about the audit', 'channel:linkedin', 'content', 10),
    T('Share your audit in the Indie Founders Slack', 'place:1', 'outreach', 15),
    T('Another long task', 'fix:1', 'fix', 20),
  ] }] }, p, 0, sources, places as any, [], { posting })
  const day = w.days.find(x => x.date === d)!
  assert.deepEqual(day.tasks.map(t => t.title), ["Generate today's LinkedIn post → review → post", 'Share your audit in the Indie Founders Slack'])
  assert.ok(day.tasks.reduce((n, t) => n + t.minutes, 0) <= 30)
  assert.match(w.dropped.reasons.join('\n'), /regular LinkedIn posting is already scheduled[\s\S]*over your 30 minutes/)
  assert.deepEqual(w.posting?.map(f => [f.channel, f.planned]), [['linkedin', 3]])
  assert.equal(new Set(w.days.flatMap(x => x.tasks.map(t => t.id))).size, w.days.flatMap(x => x.tasks).length)   // ids unique
})

test('posting can be added to the rest of an already-planned week, around its tasks, without an AI call', () => {
  let p = addWeek(plan21({ minutes_per_day: 30 }), week(plan21(), 0))
  assert.equal(addPostingToWeek(p, 0, '2026-12-03', []).added, 0)           // no channels chosen yet
  p = { ...p, goal: { ...p.goal, channels: ['twitter'] } }
  const r = addPostingToWeek(p, 0, '2026-12-03', [])
  assert.ok(r.added >= 3)
  const days = r.plan.weeks[0].days
  assert.ok(days.filter(d => d.date < '2026-12-03').every(d => !d.tasks.some(t => t.channel)))   // past days untouched
  for (const d of days) assert.ok(d.tasks.reduce((n, t) => n + t.minutes, 0) <= 30 || !d.tasks.some(t => t.channel), d.date)
  assert.equal(addPostingToWeek(r.plan, 0, '2026-12-03', []).added, 0)      // not added twice
})

test('Content Studio hand-off: channel for this app only, and it expires', () => {
  const store = new Map<string, string>()
  ;(globalThis as any).sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) } }
  setStudioIntent({ appId: 7, channel: 'linkedin', pillar: 'Tips' }, 1000)
  assert.deepEqual(readStudioIntent(7, 2000), { appId: 7, channel: 'linkedin', at: 1000, pillar: 'Tips' })
  assert.equal(readStudioIntent(8, 2000), null)
  assert.equal(readStudioIntent(7, 1000 + 16_000), null)
  delete (globalThis as any).sessionStorage
})

// ── Topics never show markdown placeholders ──────────────────────────────────
test('pillars: markdown is cleaned, "**" is never a pillar; with none, topics come from the brief or description', () => {
  assert.equal(cleanPillar('**Build in public**'), 'Build in public')
  assert.deepEqual(contentPillars({ pillar_suggestions: { '**': ['x'], '**Tips**': ['**Show a real screen**'] }, pillars: [] } as any), [{ pillar: 'Tips', ideas: ['Show a real screen'] }])
  assert.deepEqual(contentPillars({ pillar_suggestions: null, pillars: ['**', ' ', '__'] } as any), [])
  const brief = contentTopics({ name: 'Emrise', desc: 'Language drills for busy adults', founder_brief: { intended_audience: 'working professionals learning Spanish' }, pillar_suggestions: null, pillars: ['**'] } as any)
  assert.deepEqual(brief.map(t => [t.text, t.from]), [
    ['who Emrise is for — "working professionals learning Spanish"', 'brief'],
    ['what Emrise does — "Language drills for busy adults"', 'description'],
  ])
  assert.deepEqual(contentTopics({ name: 'Emrise', pillar_suggestions: null, pillars: ['**'] } as any), [])
  // posting tasks: topic text from the brief, never "Pillar: **"
  const { byDate } = postingTasks({ weekIndex: 0, dates: DATES7.slice(0, 1), channels: ['linkedin'], minutesPerDay: 60, budget: 0, topics: brief })
  const t = [...byDate.values()].flat()[0]
  assert.equal(topicLabel(t.topic), 'Topic: who Emrise is for — "working professionals learning Spanish"')
  assert.match(t.detail, /^Topic: who Emrise is for/)
  // labels for old/odd saved topics
  assert.equal(topicLabel({ pillar: '**' }), 'Topic: your choice')
  assert.equal(topicLabel(undefined), 'Topic: your choice')
  assert.equal(topicLabel({ pillar: '**Tips**' }), 'Pillar: Tips')
  // an older saved task's "Content pillar: **." is shown as "Topic: your choice."
  assert.equal(taskDetail({ detail: 'Content pillar: **. Open Content Studio (LinkedIn is preselected), generate it.' }), 'Topic: your choice. Open Content Studio (LinkedIn is preselected), generate it.')
  assert.equal(taskDetail({ detail: 'Content pillar: Tips — idea: "x". Generate it.' }), 'Content pillar: Tips — idea: "x". Generate it.')
})

// ── Inline posts ─────────────────────────────────────────────────────────────
test('inline post: draft saved on the task, edits kept, "Mark as posted" ticks it done', () => {
  const p0 = { ...plan21({ channels: ['linkedin'] }), weeks: [] as any[] }
  const posting = weekPosting(p0, 0, { pillar_suggestions: { Tips: [] }, pillars: [] } as any)
  const p = addWeek(p0, { index: 0, start_date: DATES7[0], end_date: DATES7[6], generated_at: 'x', missing_inputs: [], dropped: { count: 0, reasons: [] },
    days: DATES7.map(d => ({ date: d, tasks: posting.byDate.get(d) ?? [] })) })
  const id = p.weeks[0].days.flatMap(d => d.tasks)[0].id
  const find = (q: typeof p) => q.weeks[0].days.flatMap(d => d.tasks).find(t => t.id === id)!
  const a = setTaskDraft(p, id, 'Hook\n\nBody', false, '2026-12-01T09:00:00Z')
  assert.deepEqual(find(a).draft, { text: 'Hook\n\nBody', generated_at: '2026-12-01T09:00:00Z' })
  const b = setTaskDraft(a, id, 'My words', true, '2026-12-01T09:05:00Z')
  assert.deepEqual(find(b).draft, { text: 'My words', generated_at: '2026-12-01T09:00:00Z', edited_at: '2026-12-01T09:05:00Z' })
  const c = markPosted(b, id, '2026-12-01T10:00:00Z')
  assert.equal(find(c).status, 'done')
  assert.equal(find(c).posted_at, '2026-12-01T10:00:00Z')
  assert.equal(find(p).draft, undefined)                                    // inputs untouched
})

// ── Fix tasks quote the current saved analysis ───────────────────────────────
const landingApp = (o: any = {}) => app({
  url_analysis: { overall: 5, headline: 'h', category: 'c', pagesRead: [], growth_teaser: '', analyzed_at: '2026-12-03T10:00:00Z',
    dimensions: [{ label: 'Clarity', score: 4, issue: 'The hero says "Learn smarter" but never says it is for Spanish learners.' }, { label: 'Trust', score: 8, issue: 'ok' }],
    bottleneck: { label: 'Clarity', issue: 'The hero says "Learn smarter" but never says it is for Spanish learners.' } },
  ai_recommendations: { headline_rewrites: [], cta_rewrite: '', biggest_lever_explanation: '', priority_fixes: [{ fix: 'Name Spanish learners in the hero', how: 'Rewrite the H1' }] },
  ai_recommendations_at: '2026-12-03T10:05:00Z', ...o,
})

test('fix tasks: the bottleneck source quotes the saved finding verbatim, and the task carries it', () => {
  const { sources: s } = buildGoalSources(landingApp(), 0, [], '2026-12-03')
  const bn = s.find(x => x.id === 'bottleneck')!
  assert.match(bn.text, /The audit's finding, verbatim: "The hero says "Learn smarter" but never says it is for Spanish learners\."/)
  assert.equal(bn.finding?.stale, false)                                     // audit on the start day: current
  assert.doesNotMatch(bn.text, /OLD AUDIT/)
  const r = filterGroundedTasks([{ date: D1, tasks: [T('Say who Emrise is for in the hero', 'bottleneck', 'fix', 20, 'Add "for Spanish learners" to the H1.')] }],
    { weekIndex: 0, dates: [D1], sources: s, places: [], budget: 0, minutesPerDay: 60, context: s.map(x => x.text).join('\n') })
  const t = r.days[0].tasks[0]
  assert.equal(t.finding?.text, 'The hero says "Learn smarter" but never says it is for Spanish learners.')
  assert.equal(findingLine(t.finding!), 'Your landing page audit (Clarity) (2026-12-03) found: “The hero says "Learn smarter" but never says it is for Spanish learners.”')
  assert.match(weekPrompt({ app: { name: 'Emrise', category: 'c' }, plan: plan21(), index: 0, sources: s, missing: [] }), /must act on that source's own finding/)
})

test('fix tasks: an audit up to 14 days older than the planned week is current; older says "re-run your landing page audit first"', () => {
  // audit 2026-12-03 (recommendations the same day)
  for (const ref of ['2026-12-05', '2026-12-17']) {                         // 2 and 14 days later: current
    const src = buildGoalSources(landingApp(), 0, [], ref).sources
    assert.deepEqual(src.filter(x => x.finding).map(x => x.finding!.stale), [false, false], ref)
  }
  const s = buildGoalSources(landingApp(), 0, [], '2026-12-18').sources   // 15 days: old
  const bn = s.find(x => x.id === 'bottleneck')!
  assert.equal(bn.finding?.stale, true)
  assert.match(bn.text, /OLD AUDIT FROM 2026-12-03, MORE THAN 14 DAYS BEFORE THIS WEEK/)
  assert.equal(s.find(x => x.id === 'fix:1')!.finding?.stale, true)
  assert.match(findingLine(bn.finding!), /re-run your landing page audit first/)
  // older saved fix tasks get their finding from the current saved analysis
  const old = { source: { id: 'fix:1', label: '', view: 'overview' } }
  assert.equal(findingForTask(old, landingApp(), '2026-12-01')?.text, 'Name Spanish learners in the hero')
  assert.equal(findingForTask({ source: { id: 'place:1', label: '', view: '' } }, landingApp(), '2026-12-01'), null)
  assert.equal(landingFindings(app(), '2026-12-01').length, 0)               // no analysis → nothing to quote
})

// ── Reddit posts name only a confirmed subreddit ─────────────────────────────
test('reddit prompt: names only confirmed first-100 subreddits, otherwise "a relevant subreddit"', () => {
  const gtm = JSON.stringify({ first100: { market: 'Global', generated_at: 'x', places: [
    { name: 'r/Spanish', url: 'https://www.reddit.com/r/Spanish/' }, { name: 'IH', url: 'https://www.indiehackers.com/' },
    { name: 'Spanish again', url: 'https://old.reddit.com/r/spanish/comments/1' },
  ] } })
  assert.deepEqual(confirmedSubreddits(gtm), ['r/Spanish'])
  assert.deepEqual(confirmedSubreddits(null), [])
  const some = redditSubredditRule(['r/Spanish'])
  assert.match(some, /confirmed communities from "Where your first 100 users are": r\/Spanish/)
  assert.match(some, /Never name any other subreddit/)
  const none = redditSubredditRule([])
  assert.match(none, /a relevant subreddit — see Where your first 100 users are/)
  assert.doesNotMatch(none + some, /r\/SaaS|r\/entrepreneur|r\/indiegaming|most relevant subreddit/)
})
