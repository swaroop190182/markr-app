// Content Studio channel ids, and mapping a marketing channel's name (e.g. from the GTM plan)
// to one. Pure — used by ContentStudio.tsx and the goal plan (src/lib/goal.ts).

export type ChannelId = 'instagram' | 'linkedin' | 'twitter' | 'youtube' | 'facebook' | 'whatsapp' | 'email' | 'reddit'

export const CHANNEL_IDS: ChannelId[] = ['instagram', 'linkedin', 'twitter', 'youtube', 'facebook', 'whatsapp', 'email', 'reddit']

export const CHANNEL_LABEL: Record<ChannelId, string> = {
  instagram: 'Instagram', linkedin: 'LinkedIn', twitter: 'Twitter / X', youtube: 'YouTube Shorts',
  facebook: 'Facebook', whatsapp: 'WhatsApp', email: 'Email newsletter', reddit: 'Reddit',
}

export const isChannelId = (s: unknown): s is ChannelId => typeof s === 'string' && (CHANNEL_IDS as string[]).includes(s)

export function marketingChannelToId(name: string): ChannelId | null {
  const n = (name ?? '').toLowerCase()
  if (n.includes('instagram'))                     return 'instagram'
  if (n.includes('linkedin'))                      return 'linkedin'
  if (n.includes('twitter') || n === 'x' || n.includes('/x')) return 'twitter'
  if (n.includes('youtube'))                       return 'youtube'
  if (n.includes('facebook'))                      return 'facebook'
  if (n.includes('whatsapp'))                      return 'whatsapp'
  if (n.includes('email'))                         return 'email'
  if (n.includes('reddit'))                        return 'reddit'
  return null
}

// ── Opening Content Studio on a channel (from a goal-plan posting task) ──────
// A short-lived hand-off in sessionStorage: Content Studio reads it when it opens. It isn't removed
// on read (React StrictMode mounts twice); it simply expires.
// pillar (+ idea) = a content pillar; text = a topic from the founder brief / app description
export interface StudioIntent { appId: number; channel: ChannelId; pillar?: string; idea?: string; text?: string; at: number }
const INTENT_KEY = 'markr_studio_intent'
const INTENT_TTL_MS = 15_000

export function setStudioIntent(i: Omit<StudioIntent, 'at'>, now = Date.now()): void {
  try { sessionStorage.setItem(INTENT_KEY, JSON.stringify({ ...i, at: now })) } catch { /* storage unavailable */ }
}

export function readStudioIntent(appId: number, now = Date.now()): StudioIntent | null {
  try {
    const o = JSON.parse(sessionStorage.getItem(INTENT_KEY) ?? 'null')
    if (!o || o.appId !== appId || !isChannelId(o.channel) || typeof o.at !== 'number' || now - o.at > INTENT_TTL_MS) return null
    return { appId, channel: o.channel, at: o.at, ...(typeof o.pillar === 'string' ? { pillar: o.pillar } : {}), ...(typeof o.idea === 'string' ? { idea: o.idea } : {}), ...(typeof o.text === 'string' ? { text: o.text } : {}) }
  } catch { return null }
}

// The Reddit post prompt's subreddit line: name only a confirmed first-100 subreddit, never one from memory
export function redditSubredditRule(confirmed: string[]): string {
  return confirmed.length
    ? `SUBREDDIT: [Pick the best fit of these confirmed communities from "Where your first 100 users are": ${confirmed.join(', ')} — with a one-line reason. Never name any other subreddit.]`
    : `SUBREDDIT: [Write exactly "a relevant subreddit — see Where your first 100 users are in Markr". Never name a subreddit.]`
}
