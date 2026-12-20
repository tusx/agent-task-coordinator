import { z } from 'zod'

const workType = z.enum(['Investigation', 'Planning', 'Implementation', 'Testing', 'Review', 'Maintenance', 'Other'])
const skill = z.string().max(32).regex(/^[^\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]+$/).trim().min(1)

export const labelFields = {
  work_type: workType.nullable().optional(),
  skill_tags: z.array(skill).max(8).optional(),
}
export const labelFilters = {
  work_types: z.array(workType).max(7).optional(),
  skill_tags: z.array(skill).max(8).optional(),
}

export function labels(t: any) {
  const tags: string[] = t.skill_tags ?? []
  const seen = new Set<string>()
  return {
    work_type: t.work_type ?? null,
    skill_tags: tags.filter(tag => {
      const key = tag.toLowerCase()
      if (seen.has(key)) return false
      seen.add(key)
      return true
    }),
  }
}

export function matchesLabels(t: any, q: any) {
  return (!q.work_types?.length || q.work_types.includes(t.work_type)) &&
    (!q.skill_tags?.length || t.skill_tags?.some(tag =>
      q.skill_tags.some(filter => filter.toLowerCase() === tag.toLowerCase())))
}
