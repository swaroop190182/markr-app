// Shared plan check (api/_lib/plan.ts) — used by api/claude.ts and the daily-email cron.
// Run with: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isProEmail, resolvePlan, getPlan, hasGoalPlan } from '../api/_lib/plan.ts'

const ENV = 'owner@example.com, Second@Example.com'

test('PRO_EMAILS override: case- and space-insensitive, always wins', () => {
  assert.equal(isProEmail('OWNER@example.com', ENV), true)
  assert.equal(isProEmail('second@example.com', ENV), true)
  assert.equal(isProEmail('someone@example.com', ENV), false)
  assert.equal(isProEmail('', ENV), false)
  assert.equal(isProEmail('', 'owner@example.com,'), true)   // same quirk as the old check: empty entry matches empty email
  assert.equal(resolvePlan('owner@example.com', { plan: 'free', status: 'active' }, ENV), 'pro')
})

test('subscription decides otherwise: only an active, known plan counts', () => {
  assert.equal(resolvePlan('a@b.c', { plan: 'guest_pro', status: 'active' }, ENV), 'guest_pro')
  assert.equal(resolvePlan('a@b.c', { plan: 'content', status: 'active' }, ENV), 'content')
  assert.equal(resolvePlan('a@b.c', { plan: 'pro', status: 'cancelled' }, ENV), 'free')
  assert.equal(resolvePlan('a@b.c', { plan: 'platinum', status: 'active' }, ENV), 'free')
  assert.equal(resolvePlan('a@b.c', null, ENV), 'free')
})

test('getPlan reads markr_subscriptions, and skips it for an override email', async () => {
  let queried = 0
  const fake = (row: any) => ({ from: (t: string) => { queried++; assert.equal(t, 'markr_subscriptions'); const q: any = { select: () => q, eq: () => q, single: async () => ({ data: row }) }; return q } })
  const prev = process.env.PRO_EMAILS
  process.env.PRO_EMAILS = ENV
  try {
    assert.equal(await getPlan(fake({ plan: 'guest_pro', status: 'active' }), 'u1', 'a@b.c'), 'guest_pro')
    assert.equal(await getPlan(fake(null), 'u1', 'a@b.c'), 'free')
    assert.equal(queried, 2)
    assert.equal(await getPlan(fake(null), 'u1', 'owner@example.com'), 'pro')
    assert.equal(queried, 2)
  } finally {
    if (prev === undefined) delete process.env.PRO_EMAILS; else process.env.PRO_EMAILS = prev
  }
})

// ── Parity with the check that used to live in api/claude.ts (copied verbatim) ──
const OLD_RATE_LIMITS: Record<string, number> = { free: 5, analysis: 10, content: 30, guest_pro: 30, pro: 50 }
function oldIsProEmail(email: string): boolean {
  const PRO = (process.env.PRO_EMAILS ?? 'swaroop.raghu@gmail.com,swaroop.82@gmail.com')
    .split(',').map(e => e.trim().toLowerCase())
  return PRO.includes(email.toLowerCase())
}
async function oldGetPlan(supabase: any, userId: string, email: string): Promise<string> {
  if (oldIsProEmail(email)) return 'pro'
  const { data } = await supabase.from('markr_subscriptions').select('plan, status').eq('user_id', userId).single()
  if (data?.status === 'active') {
    const p = data.plan as string
    if (p in OLD_RATE_LIMITS) return p
  }
  return 'free'
}

test('parity: the shared getPlan returns exactly what the old api/claude.ts check returned', async () => {
  const db = (row: any) => { const q: any = { select: () => q, eq: () => q, single: async () => ({ data: row, error: row ? null : { code: 'PGRST116' } }) }; return { from: () => q } }
  const envs = [undefined, '', 'owner@example.com', ' Owner@Example.com , second@example.com ', 'owner@example.com,', ',,']
  const emails = ['', 'owner@example.com', 'OWNER@EXAMPLE.COM', 'second@example.com', 'someone@else.com', 'swaroop.82@gmail.com']
  const rows = [null, ...['free', 'analysis', 'content', 'guest_pro', 'pro', 'platinum', '', null].flatMap(plan =>
    ['active', 'cancelled', 'past_due', null].map(status => ({ plan, status })))]
  const prev = process.env.PRO_EMAILS
  let cases = 0
  try {
    for (const env of envs) {
      if (env === undefined) delete process.env.PRO_EMAILS; else process.env.PRO_EMAILS = env
      for (const email of emails) for (const row of rows) {
        assert.equal(await getPlan(db(row), 'u', email), await oldGetPlan(db(row), 'u', email), JSON.stringify({ env, email, row }))
        cases++
      }
    }
  } finally {
    if (prev === undefined) delete process.env.PRO_EMAILS; else process.env.PRO_EMAILS = prev
  }
  assert.equal(cases, envs.length * emails.length * rows.length)
})

// The one intended difference: the old `p in RATE_LIMITS` accepted inherited names, so a row with
// plan 'toString' got a function as its limit and was never rate-limited. Now it's 'free'.
test('parity exception: an inherited property name as a plan falls back to free', async () => {
  for (const plan of ['toString', 'constructor', '__proto__'])
    assert.equal(resolvePlan('someone@else.com', { plan, status: 'active' }, 'owner@example.com'), 'free', plan)
})

test('goal plan is Pro / guest Pro only', () => {
  assert.deepEqual((['free', 'analysis', 'content', 'guest_pro', 'pro'] as const).filter(hasGoalPlan), ['guest_pro', 'pro'])
})
