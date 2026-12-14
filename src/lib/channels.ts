// Content Studio channel ids, and mapping a marketing channel's name (e.g. from the GTM plan)
// to one. Pure — used by ContentStudio.tsx and the goal plan (src/lib/goal.ts).

export type ChannelId = 'instagram' | 'linkedin' | 'twitter' | 'youtube' | 'facebook' | 'whatsapp' | 'email' | 'reddit'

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
