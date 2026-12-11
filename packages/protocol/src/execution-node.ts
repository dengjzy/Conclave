import { z } from 'zod'
import { McpToolFilterRule } from './resource'
import { Environment } from './environment'
import { ModelProvider } from './model-provider'

export const CoreNodeUrl = z.string().url({ abort: true }).refine((value) => {
  const url = new URL(value)
  return ['http:', 'https:', 'ws:', 'wss:'].includes(url.protocol) &&
    !url.username && !url.password && !url.search && !url.hash
}, 'Core URL must be an HTTP or WebSocket endpoint without credentials')

export const NodeTransport = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }),
  z.object({
    kind: z.literal('ssh'),
    host: z.string().trim().min(1).max(255),
    user: z.string().trim().min(1).max(120).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    identityFile: z.string().optional(),
    defaultCwd: z.string().optional()
  }),
  z.object({
    kind: z.literal('http'),
    url: z.string().url(),
    credentialKey: z.string().min(1).optional()
  }),
  z.object({
    kind: z.literal('core'),
    url: CoreNodeUrl,
    fallbackUrls: z.array(CoreNodeUrl).max(8).optional(),
    credentialKey: z.string().min(1).optional(),
    sshTarget: z.object({
      host: z.string().trim().min(1).max(255),
      user: z.string().trim().min(1).max(120).optional(),
      port: z.number().int().min(1).max(65535).optional(),
      identityFile: z.string().optional(),
      remoteHome: z.string().optional(),
      remotePort: z.number().int().min(1).max(65535).optional(),
      manageTunnel: z.boolean().optional()
    }).optional()
  }),
  z.object({
    kind: z.literal('custom_command'),
    command: z.string().min(1),
    args: z.array(z.string()).default([])
  })
])

export const NodeMcpService = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
    title: z.string().trim().min(1).max(80),
    stdioCommand: z.array(z.string().min(1)).min(1).optional(),
    httpPath: z.string().min(1).optional(),
    readOnlyRules: z.array(McpToolFilterRule).default([]),
    writeTools: z.array(z.string()).default([])
  })
  .refine(
    (svc) => Boolean(svc.stdioCommand) !== Boolean(svc.httpPath),
    'NodeMcpService must declare exactly one of stdioCommand or httpPath'
  )

export const NodeIdleProbe = z
  .object({
    command: z.array(z.string().min(1)).min(1).optional(),
    httpPath: z.string().min(1).optional(),

    requiredEquals: z
      .record(z.string(), z.union([z.string(), z.boolean(), z.number()]))
      .refine((obj) => Object.keys(obj).length > 0, 'idleProbe.requiredEquals must require at least one explicit field')
  })
  .refine(
    (probe) => Boolean(probe.command) !== Boolean(probe.httpPath),
    'NodeIdleProbe must declare exactly one of command or httpPath'
  )

export const NodeCapabilitySpec = z.object({
  id: z.string().regex(/^[a-z][a-z0-9._-]{1,63}$/),
  title: z.string().trim().min(1).max(80),
  command: z.array(z.string().min(1)).min(1).optional(),

  idempotentByCallerRunId: z.boolean().default(false),
  timeoutMs: z.number().int().positive().default(600_000)
})

export const NodeTunnelState = z.enum(['inactive', 'connecting', 'active', 'reconnecting', 'error'])
export type NodeTunnelState = z.infer<typeof NodeTunnelState>

export const Node = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/),
  label: z.string().trim().min(1).max(80),
  transport: NodeTransport,
  leaseMode: z.enum(['exclusive', 'shared']).default('shared'),
  maxConcurrency: z.number().int().min(1).max(64).default(4),
  supportsAgentHost: z.boolean().default(false),
  allowedSpaces: z.array(z.string()).nullable().default(null),
  sharedMountRoot: z.string().nullable().default(null),
  capabilities: z.array(NodeCapabilitySpec).default([]),
  mcpServices: z.array(NodeMcpService).default([]),
  idleProbe: NodeIdleProbe.nullable().default(null),
  status: z.enum(['unknown', 'online', 'offline', 'degraded']).default('unknown'),
  hasCredential: z.boolean().optional(),
  activeUrl: CoreNodeUrl.optional(),
  tunnelState: NodeTunnelState.optional(),
  tunnelError: z.string().max(400).optional(),
  lastSeenAt: z.number().nullable().default(null)
})

export const NodeRuntimeHealth = z.object({
  daemon: z.boolean(),
  pty: z.boolean(),
  daemonVersion: z.string().optional(),
  daemonProtocolVersion: z.number().int().optional(),
  rustDaemon: z.boolean().optional(),
  commit: z.string().optional(),
  builtAt: z.string().optional(),
  daemonSha256: z.string().nullable().optional(),
  pendingRestart: z.boolean().optional()
})

export const NodeCoreInspection = NodeRuntimeHealth.extend({
  serverVersion: z.string(),
  protocolVersion: z.number().int(),
  features: z.array(z.string()).optional(),
  compatible: z.boolean(),
  activeUrl: CoreNodeUrl.optional(),
  environment: Environment.nullable(),
  // Older v19 peers can still include their retired route catalog.
  modelProviders: z.array(ModelProvider).optional()
})
export const NodeInspection = Node.extend({ core: NodeCoreInspection.optional() })
export type NodeInspection = z.infer<typeof NodeInspection>

export const NodeLeaseStatus = z.enum(['active', 'unverified', 'released'])

export const NodeLease = z.object({
  id: z.string().uuid(),
  nodeId: z.string(),
  runId: z.string().uuid(),
  stepRunId: z.string().uuid(),
  holderLabel: z.string(),
  status: NodeLeaseStatus,
  acquiredAt: z.number(),
  heartbeatAt: z.number(),
  expiresAt: z.number(),
  releasedAt: z.number().nullable().default(null),
  verifyNote: z.string().max(1000).nullable().default(null)
})

export type NodeTransport = z.infer<typeof NodeTransport>
export type NodeMcpService = z.infer<typeof NodeMcpService>
export type NodeIdleProbe = z.infer<typeof NodeIdleProbe>
export type NodeCapabilitySpec = z.infer<typeof NodeCapabilitySpec>
export type Node = z.infer<typeof Node>
export type NodeLeaseStatus = z.infer<typeof NodeLeaseStatus>
export type NodeLease = z.infer<typeof NodeLease>
