-- Run this in your Supabase SQL editor (Dashboard → SQL Editor → New query)

-- Goal plan: one active day-by-day plan toward a growth goal per app, plus the last finished
-- plan kept as history. Shape: { active: GoalPlan | null, last_finished: GoalPlan | null }
-- (GoalPlanColumn in src/types/index.ts). Must exist before deploy — goal_plan is in the
-- explicit APP_COLUMNS select in src/lib/store.tsx, so a missing column fails the whole app load.
alter table markr_apps add column if not exists goal_plan jsonb;
