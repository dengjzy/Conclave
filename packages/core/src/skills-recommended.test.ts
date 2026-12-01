import { expect, it } from 'vitest'
import { RecommendedSkillRepo } from '@conclave/protocol'
import { RECOMMENDED_SKILL_REPOS } from './skills-recommended'

it('provides installable, uniquely named recommendations with reviewable metadata', () => {
  const repos = RECOMMENDED_SKILL_REPOS.map((repo) => RecommendedSkillRepo.parse(repo))
  expect(repos.length).toBeGreaterThan(0)
  expect(new Set(repos.map((repo) => repo.url)).size).toBe(repos.length)
  for (const repo of repos) {
    expect(new URL(repo.url).protocol).toBe('https:')
    expect(new URL(repo.homepage).protocol).toBe('https:')
    expect(repo.license.trim()).not.toBe('')
    expect(repo.description.trim()).not.toBe('')
    expect(new Set(repo.skills).size).toBe(repo.skills.length)
    expect(repo.skills.length).toBeGreaterThan(0)
  }
})
