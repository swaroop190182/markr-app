// Overview card: today's goal-plan tasks, shown only while the current app has an active plan.
// No AI calls — planning the next week happens in the Goal plan view, behind its confirm panel.
import { useStore } from '../lib/store'
import { Card, CardHeader } from './ui'
import { readGoalColumn, todayIn, todaysTasks, planStatus, nextWeekDue, setTaskStatus, maybeFinish, stripSourceIds, tagsForTask, confirmedPlaces, TASK_TAG_TEXT } from '../lib/goal'
import { setStudioIntent, isChannelId, type ChannelId } from '../lib/channels'
import type { GoalTask } from '../types'

const TYPE_ICON: Record<GoalTask['type'], string> = { fix: '🔧', post: '📣', outreach: '✉️', content: '✍️', measure: '📊' }
const tick = (primary: boolean): React.CSSProperties => ({
  padding: '4px 10px', borderRadius: 8, fontSize: 11, fontWeight: 700, cursor: 'pointer',
  background: primary ? 'var(--accent)' : 'transparent', color: primary ? '#fff' : 'var(--text2)',
  border: primary ? 'none' : '1px solid var(--border)',
})
const link: React.CSSProperties = { fontSize: 12, fontWeight: 700, color: 'var(--accent2)', background: 'none', border: 'none', padding: 0, cursor: 'pointer' }

export default function GoalTodayCard() {
  const { currentApp: app, plan: userPlan, updateApp, setView } = useStore()
  if (userPlan !== 'pro' && userPlan !== 'guest_pro') return null
  const col = readGoalColumn(app.goal_plan)
  const plan = col.active
  if (!plan || plan.status !== 'active') return null
  const today = todayIn(plan.tz)
  const st = planStatus(plan, today)
  if (st.state === 'finished') return null          // moved to history when the Goal plan view opens
  const tasks = todaysTasks(plan, today)
  const due = nextWeekDue(plan, today)
  const g = plan.goal
  const places = confirmedPlaces(app)

  const setStatus = (t: GoalTask, s: GoalTask['status']) => {
    const next = { ...col, active: setTaskStatus(plan, t.id, s) }
    updateApp(app.id, { goal_plan: maybeFinish(next, today) ?? next })
  }

  return (
    <Card style={{ marginBottom: 16 }}>
      <CardHeader title="🎯 Today's goal tasks" action={<button style={link} onClick={() => setView('goal')}>Open goal plan →</button>} />
      <div style={{ fontSize: 12, color: 'var(--text2)', marginBottom: 10 }}>
        A plan toward {g.target} {g.metric_label} · Day {st.day} of {g.duration_days} · now {st.latest}, path ~{Math.round(st.expected)}
        {st.state === 'behind' && <span style={{ color: 'var(--amber)', fontWeight: 700 }}> · behind the straight-line path</span>}
      </div>
      {tasks.length ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {tasks.map(t => {
            const done = t.status === 'done', skipped = t.status === 'skipped'
            return (
              <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 8, opacity: skipped ? 0.6 : 1 }}>
                <span aria-hidden>{done ? '✅' : skipped ? '⏭️' : TYPE_ICON[t.type]}</span>
                <span style={{ flex: 1, fontSize: 12, fontWeight: 600, color: 'var(--text)', textDecoration: done ? 'line-through' : 'none' }}>
                  {stripSourceIds(t.title)} <span style={{ fontWeight: 400, color: 'var(--text3)' }}>· ~{t.minutes} min</span>
                  {tagsForTask(t, places).map(tag => <span key={tag} style={{ marginLeft: 6, fontSize: 10, fontWeight: 600, color: 'var(--amber)' }}>{TASK_TAG_TEXT[tag]}</span>)}
                </span>
                {isChannelId(t.channel) && !done && (
                  <button style={{ ...link, fontSize: 11 }} onClick={() => {
                    setStudioIntent({ appId: app.id, channel: t.channel as ChannelId, ...(t.topic?.pillar ? { pillar: t.topic.pillar } : {}), ...(t.topic?.idea ? { idea: t.topic.idea } : {}), ...(t.topic?.text ? { text: t.topic.text } : {}) })
                    setView('studio')
                  }}>Open Content Studio →</button>
                )}
                <button style={tick(!done)} onClick={() => setStatus(t, done ? 'todo' : 'done')}>{done ? 'Undo' : 'Done'}</button>
                {!done && <button style={tick(false)} onClick={() => setStatus(t, skipped ? 'todo' : 'skipped')}>{skipped ? 'Undo' : 'Skip'}</button>}
              </div>
            )
          })}
        </div>
      ) : (
        <div style={{ fontSize: 12, color: 'var(--text3)' }}>{due !== null ? 'This week isn\'t planned yet.' : 'Nothing planned for today — a catch-up day.'}</div>
      )}
      {due !== null && <div style={{ marginTop: 10 }}><button style={link} onClick={() => setView('goal')}>Week {due + 1} is ready to plan →</button></div>}
    </Card>
  )
}
