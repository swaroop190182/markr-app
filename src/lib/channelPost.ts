// Content Studio's per-channel post generation, shared by Content Studio (src/views/ContentStudio.tsx)
// and the goal plan's inline "Generate" on posting tasks (src/views/GoalPlan.tsx). One AI call per post.
import { callClaude, getVisionContext, getFounderContext } from './claude'
import { readCompetitive } from './founder'
import { realBottleneck, noBottleneck, NO_BOTTLENECK_TEXT } from './bottleneck'
import type { AppData, ContentContext, PostHistoryEntry } from '../types'
import { redditSubredditRule, type ChannelId } from './channels'
import { confirmedSubreddits } from './first100'

// The label each channel's prompt is written for (matches Content Studio's channel buttons)
export const CHANNEL_PROMPT_LABEL: Record<ChannelId, string> = {
  instagram: 'Instagram', linkedin: 'LinkedIn', twitter: 'Twitter / X', youtube: 'YouTube Shorts',
  facebook: 'Facebook', whatsapp: 'WhatsApp', email: 'Email Newsletter', reddit: 'Reddit',
}

export const CHANNEL_POST_SYSTEM = 'You are an expert content strategist. Write only the requested content. No explanations or preamble.'
export const CHANNEL_POST_MAX_TOKENS = 2400
export const CHANNEL_POST_CALLS = 1

// Trending topics for the app's category — optional context; skipped if it takes over 3 s
export async function fetchTrending(category: string, timeoutMs = 3000): Promise<string[]> {
  try {
    const fetchPromise = fetch('/api/trending', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ category }) })
    const timeout = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs))
    const resp = await Promise.race([fetchPromise, timeout])
    if (!resp.ok) return []
    const data = await resp.json()
    return Array.isArray(data.topics) ? data.topics : []
  } catch { return [] }
}

// What to write about, from the goal plan's posting task
export interface PostTopic { pillar?: string; idea?: string; text?: string }

export function buildChannelPostPrompt(app: AppData, channel: ChannelId, o: { style: string; trendingTopics?: string[]; topic?: PostTopic | null }): string {
  const ua          = app.url_analysis
  const postHistory = (app.post_history as PostHistoryEntry[] | null) ?? []
  const stratCtx    = {
    ...buildContentStrategyContext(app, ua),
    appName:      app.name,
    appDesc:      app.desc,
    recentPosts:  postHistory.slice(-5).map(h => `[${h.channel}] ${h.excerpt.split('\n')[0]}`).join('\n'),
    recentVisuals: postHistory.filter(h => h.channel === 'instagram' && h.visuals).slice(-5).map(h => h.visuals).join('\n'),
    confirmedSubreddits: confirmedSubreddits(app.gtm_analysis),   // the only subreddits a Reddit post may name
  }
  const label = CHANNEL_PROMPT_LABEL[channel]
  const ctx   = (app as any).content_context as ContentContext | null | undefined

  // Saved structured vision analysis — no per-generation vision call
  const founderCtx = getFounderContext(app, 'content')
  const visionCtx  = getVisionContext(app)
  const screenshotNote = (founderCtx ? `\n${founderCtx}` : '') + (visionCtx
    ? `\n${visionCtx}\nReference these specific UI details to make content feel authentic and grounded in the real product.`
    : '')

  // Post history injection
  const historyBlock  = postHistory.length > 0
    ? `\n\nRECENT POSTS — create meaningfully different content:\n${postHistory.slice(-5).map(h => `  • [${h.channel}] "${h.excerpt.slice(0, 80)}"`).join('\n')}\n(Do NOT reuse the same opening, hook structure, or CTA from any of the above)`
    : ''

  // Top-performing formats
  const topFormats      = ctx?.top_performing_formats ?? []
  const topFormatsNote  = topFormats.length > 0
    ? `\n\nTOP-PERFORMING FORMATS for this account: ${topFormats.join(', ')} — prioritise these when possible.`
    : ''

  // Trending topics
  const trending = o.trendingTopics ?? []
  const trendingNote = trending.length > 0
    ? `\n\nTRENDING NOW in ${app.category}: ${trending.join(' | ')}\n(Reference if relevant — don't force it)`
    : ''

  // Topic from the goal plan's posting task (a content pillar, or a topic from the founder brief / app description)
  const t = o.topic
  const topicNote = t?.pillar
    ? `\n\nTOPIC for this post (from the founder's goal plan): content pillar "${t.pillar}"${t.idea ? ` — idea: ${t.idea}` : ''}.`
    : t?.text ? `\n\nTOPIC for this post (from the founder's goal plan): ${t.text}.` : ''

  return getPlatformPrompt(label, stratCtx, o.style) + screenshotNote + historyBlock + topFormatsNote + trendingNote + topicNote
}

// One AI call (feature "content", counted against the daily limit like Content Studio)
export function generateChannelPost(app: AppData, channel: ChannelId, o: { style: string; trendingTopics?: string[]; topic?: PostTopic | null }): Promise<string> {
  return callClaude(buildChannelPostPrompt(app, channel, o), CHANNEL_POST_SYSTEM, CHANNEL_POST_MAX_TOKENS, undefined, 'sonnet', 'content')
}

// The post-history entry Content Studio saves for a generated post (last 30 kept)
export function postHistoryEntry(channel: ChannelId, raw: string, now = new Date().toISOString()): PostHistoryEntry {
  const visuals = channel === 'instagram' ? (raw.match(/VISUAL:\s*[^\n]*/gi) || []).join('\n') : undefined
  return { ts: now, channel, format: CHANNEL_PROMPT_LABEL[channel], excerpt: raw.slice(0, 120).trim(), ...(visuals ? { visuals } : {}) }
}
export const appendPostHistory = (prev: PostHistoryEntry[] | null | undefined, entry: PostHistoryEntry): PostHistoryEntry[] => [...(prev ?? []), entry].slice(-30)

export function buildContentStrategyContext(currentApp: any, ua: any) {
  const swot        = currentApp?.swot_analysis        ? JSON.parse(currentApp.swot_analysis)        : null
  const competitive = readCompetitive(currentApp)   // exclusions applied; also no longer throws on bad JSON
  const growth      = currentApp?.growth_analysis      ? JSON.parse(currentApp.growth_analysis)      : null
  const gtm         = currentApp?.gtm_analysis         ? JSON.parse(currentApp.gtm_analysis)         : null

  return {
    targetUser:          currentApp?.content_context?.typical_user || 'target user',
    realResult:          currentApp?.content_context?.real_result  || '',
    userQuote:           currentApp?.content_context?.user_quote   || '',
    beforeState:         currentApp?.content_context?.before_state || '',
    bottleneck:          realBottleneck(ua)?.label                 || '',   // only a dimension below 7
    bottleneckIssue:     realBottleneck(ua)?.issue                 || '',
    noBottleneck:        noBottleneck(ua),
    topStrengths:        swot?.strengths?.slice(0, 2)              || [],
    topOpportunity:      swot?.opportunities?.[0]                  || '',
    positioningGap:      competitive?.positioning_gap              || '',
    competitorWeakness:  competitive?.gaps?.[0]                    || '',
    activePillar:        currentApp?.pillar_suggestions?.[0]?.name || '',
    recommendedChannels: gtm?.channels?.slice(0, 3).map((c: any) => c.name) || [],
    gtmStage:            gtm?.stage                                || '',
    headline:            ua?.headline                              || currentApp?.name || '',
    _growth: growth,  // retained for Step 3 platform-specific prompts
  }
}

export function getPlatformPrompt(channel: string, ctx: any, style: string): string {
  const base = `
APP NAME: ${ctx.appName}
WHAT IT DOES: ${ctx.appDesc}
LANDING PAGE HEADLINE: ${ctx.headline}
TARGET USER: ${ctx.targetUser}
REAL RESULT: ${ctx.realResult}
USER QUOTE: ${ctx.userQuote}
BEFORE STATE: ${ctx.beforeState}
BOTTLENECK: ${ctx.bottleneck ? `${ctx.bottleneck} — ${ctx.bottleneckIssue}` : ctx.noBottleneck ? NO_BOTTLENECK_TEXT : 'unknown'}
POSITIONING GAP: ${ctx.positioningGap}
ACTIVE PILLAR: ${ctx.activePillar}
TOP STRENGTH: ${ctx.topStrengths?.[0] || ''}
STYLE: ${style}

CRITICAL: Every piece of content must be about ${ctx.appName} specifically — what it actually does per WHAT IT DOES above. Never drift to a different product category.

BANNED WORDS AND PHRASES (never use): delve, unlock, elevate, seamless, revolutionize, game-changer, game changer, in today's fast-paced world, look no further, we've got you covered, take it to the next level, empower, supercharge, harness, unleash, navigate the landscape, at the end of the day, the key is

RECENT POSTS (do NOT repeat these angles, hooks, or formats):
${ctx.recentPosts || 'None yet'}

RECENT VISUALS (never reuse these settings, subjects, or times of day):
${ctx.recentVisuals || 'None yet'}
`

  switch (channel) {
    case 'Twitter / X':
      return `${base}
Write a Twitter/X thread of exactly 7 tweets about ${ctx.headline}.

TWEET FORMAT RULES:
- Every tweet must be 200-250 characters — never shorter, never longer
- Tweet 1 (Hook): A bold, counterintuitive statement that stops the scroll. End with 🧵 No question marks.
- Tweets 2-6 (Body): Each tweet builds on the previous. 2-3 sentences. Specific, not vague. Each must make sense standalone.
- Tweet 7 (CTA): One clear action. Include the app name naturally.
- Number each tweet: 1/ 2/ 3/ etc
- NEVER use "thread" as the first word
- NEVER write one-liners — each tweet needs substance
- NO generic phrases like "the key is", "at the end of the day", "game changer"
- Tweet 1 hook type must differ from the most recent thread's hook in RECENT POSTS.

Output format:
1/ [tweet text — 200-250 chars]
2/ [tweet text — 200-250 chars]
...continue for all 7 tweets`

    case 'LinkedIn':
      return `${base}
Write 1 LinkedIn post about ${ctx.headline}.

LINKEDIN FORMAT RULES:
- Line 1 (Hook): A single bold statement or counterintuitive fact. Max 12 words. Must make someone stop scrolling. NO "I am excited", NO "thrilled to share"
- Line 2: Blank line
- Body: 4-5 short paragraphs. Max 2 sentences each. Lots of white space. Build a specific insight or story.
- Each paragraph separated by blank line
- Second-to-last paragraph: The key insight or takeaway
- Last line: Soft question OR a single-line CTA — never both
- Total length: 180-250 words
- Hashtags: Maximum 3, highly specific, at the very end on a new line
- NEVER use bullet points
- NEVER mention features — tell a story or share an insight
- HOOK TYPE: Rotate between these 4 hook types and never use the same type as the most recent post in RECENT POSTS: (a) contrarian statement, (b) specific number/stat, (c) short personal story opener, (d) bold prediction.

Output the full post exactly as it should appear on LinkedIn.`

    case 'Instagram':
      return `${base}
Write 3 Instagram posts for ${ctx.headline}. Each post must use a DIFFERENT format.

POST FORMAT (use for each post):
VISUAL: [Detailed image description — follow visual rules below]
CAPTION:
[Hook line — must be compelling before the "more" cutoff, max 125 chars]
[2-3 sentences of content]
[Closing line — NOT a generic question]
HASHTAGS: [8 hashtags — mix of niche-specific, audience-specific, and 1-2 broad. NO generic ones like #motivation #success]

FORMAT RULES:
- Post 1 (Before/After): transformation format — "[user] used to [problem]. Now [specific change]."
- Post 2 (Tip/Fact): specific tip or non-obvious fact with a real example and number
- Post 3 (Story/Scene OR Reel script): a cinematic real-life moment, OR a 15-second Reel script with shot-by-shot description if the message suits motion better.
- Maximum 1 post may end with a question
- NEVER start two posts with the same word
- NEVER use "just", "simply", "easily"

VISUAL RULES:
Each VISUAL description must be directly tied to THAT post's specific message — not generic.

Post 1 VISUAL (Before/After): Split image — left side shows the PROBLEM state specific to this post's message (frustrated user, chaotic workflow, failed attempt — name the exact scene), right side shows the SOLUTION state (calm, organised, relieved — name the exact scene). Describe both halves specifically with setting, lighting, and emotion.

Post 2 VISUAL (Tip/Fact): Clean infographic style — one bold number or short statement as the focal point, minimal text overlay, strong color contrast. Describe the background color, typography mood, and any supporting graphic element that reinforces the specific tip or fact in this post.

Post 3 VISUAL (Story/Scene): Cinematic real-life moment — describe a SPECIFIC SCENE with: who is in frame, where they are, what time of day, what they are doing, what emotion is on their face, and the lighting and color palette. Think documentary-style, not stock photo.

For ALL three visuals:
- Always square (1:1) or portrait (4:5) format
- Must work as a standalone image without reading the caption
- Describe mood, lighting, and color palette — not just the subject
- Be specific to the TARGET USER of ${ctx.headline} — name their context (job, location, situation)
- Be detailed enough for a designer or AI image generator to recreate exactly
- NEVER say "person using app on phone" or "person on smartphone" — always describe who, where, when, and how they feel

VISUAL VARIETY — rotate deliberately across these dimensions, never matching any visual in RECENT VISUALS:
- SETTING: home desk / kitchen / commute / cafe / outdoors / co-working space / bedroom at night
- TIME: early morning / midday / golden hour / late night
- SUBJECT: user alone / user with family / user with a friend / hands + screen only / no person (object-led scene)
- PALETTE: warm amber / cool blue / bright daylight / muted pastel / high-contrast dark
Pick a different combination for each of the 3 posts AND different from all RECENT VISUALS.

Example of BAD visual: "Person using smartphone with app open"
GOOD example 1: "Overhead shot of a kitchen counter at 7am, bright daylight, a mother's hand placing a lunchbox next to a phone showing this week's meal plan, toddler's sippy cup in frame, warm yellow palette"
GOOD example 2: "No person — a cluttered desk at golden hour, sticky notes with crossed-out marketing ideas, one glowing laptop screen showing a clear 3-step plan, muted pastel palette"`

    case 'YouTube Shorts':
      return `${base}
Write 3 YouTube Shorts scripts for ${ctx.headline}. Each script = exactly 60 seconds when spoken at normal pace.

SCRIPT FORMAT:
TITLE: [YouTube title — curiosity gap, max 60 chars, no clickbait]
HOOK (0-3 sec): [Pattern interrupt — start mid-action or with a shocking statement. NO "Hey guys", NO "Welcome back"]
CONTENT (4-52 sec): [The main value — conversational, visual, specific. Write exactly what to say. No filler. Each sentence should move the story forward.]
CTA (53-60 sec): [Single clear action — specific, not generic]

RULES:
- Write the actual script words — not descriptions of what to say
- Speak directly to ONE person, not "you all" or "everyone"
- Each script must cover a different angle
- Estimated word count per script: 120-150 words`

    case 'Facebook':
      return `${base}
Write 2 Facebook posts for ${ctx.headline}.

FACEBOOK FORMAT RULES:
- Post 1: Story-led — a specific relatable moment your target user has experienced. 80-100 words. Warm tone. End with an open question that invites sharing.
- Post 2: Value-add tip — one practical insight your target user can use today. 70-90 words. Conversational. End with a community invitation.
- Write like a real person in a community group — not a brand
- NO hashtags
- NO links in the post body
- Use "you" and "I" — never "we" as a brand
- Short sentences. Easy to read on mobile.`

    case 'WhatsApp':
      return `${base}
Write 3 WhatsApp broadcast messages for ${ctx.headline}.

WHATSAPP FORMAT RULES:
- Each message: Maximum 3 sentences. No more.
- NO formatting — no bold (*text*), no bullets, no line breaks
- Write like a message from a trusted friend — personal, warm, direct
- Message 1: Share a specific insight or fact
- Message 2: A short personal story or observation
- Message 3: A practical tip or recommendation
- Never sound like a brand or newsletter
- Never use "we" — always "I" or "you"
- Never end with "check out" or "click here"`

    case 'Email Newsletter':
      return `${base}
Write 1 email newsletter for ${ctx.headline}.

EMAIL FORMAT:
SUBJECT LINE A and SUBJECT LINE B: two alternatives — one curiosity-gap style, one specific-promise style, so the founder can A/B test. [Each max 7 words. No clickbait. No emojis.]
PREVIEW TEXT: [Completes or extends the subject line. Max 12 words.]

BODY:
[Opening line: Bold statement or question. Max 15 words.]

[Paragraph 1: The core insight or story — 3-4 sentences. Specific, not vague.]

[Paragraph 2: Why this matters to the reader — 2-3 sentences. Make it personal.]

[Paragraph 3: One actionable takeaway — 2 sentences.]

[CTA line: One clear action. Not "click here." Specific.]

RULES:
- Total body: 150-200 words
- ONE topic only — not a roundup
- ONE CTA only
- Short paragraphs — each separated by blank line
- Write in second person ("you") throughout`

    case 'Reddit':
      return `${base}
Write 1 Reddit post for ${ctx.headline}.

${redditSubredditRule(ctx.confirmedSubreddits ?? [])}

TITLE: [Question or observation — zero promotional language. Should spark genuine curiosity or discussion. Max 15 words.]

POST BODY:
[Opening: A genuine problem or observation — 2-3 sentences. Sounds like a real community member, not a founder.]
[Middle: Specific context or story — 3-4 sentences. Add real value. Teach something.]
[Closing: Either a genuine question to the community OR a natural mention of how you solved this problem — only if it fits organically. NEVER pitch directly.]

RULES:
- Total length: 150-200 words
- NEVER name any subreddit in the title or body other than one allowed in SUBREDDIT above
- NEVER mention the app name in the title
- NEVER say "I built" in the first sentence
- Sound like someone seeking community input, not someone promoting a product
- If mentioning the app, do it as one sentence at the end: "I actually built [app] to solve exactly this — happy to share more if useful"`

    default:
      return `${base}
Write 3 posts for ${channel} about ${ctx.headline}. Make each post platform-appropriate, specific to the target user, and varied in format. Never generic.`
  }
}
