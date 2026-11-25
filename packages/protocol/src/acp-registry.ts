import { z } from 'zod'

export const AcpDistributionKind = z.enum(['binary', 'npx', 'uvx'])
export type AcpDistributionKind = z.infer<typeof AcpDistributionKind>

export const AcpBinaryPlatformTarget = z.object({
  archive: z.string().url(),
  cmd: z.string().min(1),
  args: z.array(z.string()).default([]),
  sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional()
})
export type AcpBinaryPlatformTarget = z.infer<typeof AcpBinaryPlatformTarget>

export const AcpPackageDistribution = z.object({
  package: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional()
})
export type AcpPackageDistribution = z.infer<typeof AcpPackageDistribution>

export const AcpRegistryEntry = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,127}$/),
  name: z.string().min(1).max(160),
  version: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/),
  description: z.string().max(1024).default(''),
  repository: z.string().max(500).optional(),
  distributionKinds: z.array(AcpDistributionKind),
  supportedOnCurrentPlatform: z.boolean()
})
export type AcpRegistryEntry = z.infer<typeof AcpRegistryEntry>

export const AcpInstalledAgent = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  distributionKind: AcpDistributionKind,
  command: z.string().min(1),
  args: z.array(z.string()),
  installDir: z.string().min(1),
  installedAt: z.number(),
  latestVersion: z.string().nullable()
})
export type AcpInstalledAgent = z.infer<typeof AcpInstalledAgent>
