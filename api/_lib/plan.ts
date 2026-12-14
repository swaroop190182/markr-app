// Which plan a user is on — shared by api/claude.ts (rate limits) and api/cron/deliver.ts
// (goal tasks in the daily email are Pro / guest Pro only). Unit-tested in tests/plan.test.ts.
// The PRO_EMAILS override always wins; otherwise an active row in markr_subscriptions decides.

export type PlanKey = 'free' | 'analysis' | 'content' | 'guest_pro' | 'pro'
export const PLAN_KEYS: PlanKey[] = ['free', 'analysis', 'content', 'guest_pro', 'pro']

const DEFAULT_PRO_EMAILS = 'swaroop.raghu@gmail.com,swaroop.82@gmail.com'

// Kept byte-for-byte equivalent to the check that used to live in api/claude.ts
// (tests/plan.test.ts compares the two) — including that an empty entry in PRO_EMAILS
// (e.g. a trailing comma) matches an empty email.
export function isProEmail(email: string, proEmailsEnv: string | undefined = process.env.PRO_EMAILS): boolean {
  const pro = (proEmailsEnv ?? DEFAULT_PRO_EMAILS).split(',').map(e => e.trim().toLowerCase())
  return pro.includes(email.toLowerCase())
}

// Pure: the plan from the email override and the subscription row (null = no row)
export function resolvePlan(email: string, sub: { plan?: string | null; status?: string | null } | null, proEmailsEnv?: string): PlanKey {
  if (isProEmail(email, proEmailsEnv ?? process.env.PRO_EMAILS)) return 'pro'
  if (sub?.status === 'active' && PLAN_KEYS.includes(sub.plan as PlanKey)) return sub.plan as PlanKey
  return 'free'
}

export async function getPlan(supabase: any, userId: string, email: string): Promise<PlanKey> {
  if (isProEmail(email)) return 'pro'   // skip the lookup
  const { data } = await supabase.from('markr_subscriptions').select('plan, status').eq('user_id', userId).single()
  return resolvePlan(email, data ?? null)
}

// Goal plan (and its daily-email section) is Pro / guest Pro only
export const hasGoalPlan = (plan: PlanKey): boolean => plan === 'pro' || plan === 'guest_pro'
