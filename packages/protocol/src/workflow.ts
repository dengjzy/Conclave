import { z } from 'zod'
import { AgentKind } from './agent'
import { Artifact, StepOutputName } from './artifact'

export const StepInputBinding = z.object({
  name: z.string().regex(/^[a-z][a-zA-Z0-9_]{0,47}$/),
  fromStep: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  fromLane: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,47}$/)
    .optional(),
  outputName: StepOutputName.optional(),
  artifactKind: Artifact.shape.kind.optional(),
  required: z.boolean().default(true)
})

export const WorkflowAgentSpec = z.object({
  agent: z.union([AgentKind, z.literal('auto')]).default('auto'),
  model: z.string().nullable().default(null),
  effort: z.string().nullable().default(null),
  permissionMode: z.enum(['readOnly', 'plan', 'ask', 'autoEdit', 'bypass']).default('ask'),
  hostNodeId: z.string().default('local'),
  mcpNodeIds: z.array(z.string()).default([]),
  leaseNodeIds: z.array(z.string()).default([]),
  resourceIds: z.array(z.string().uuid()).optional(),
  reuseConversationFromStep: z.string().nullable().default(null),
  inputs: z.array(StepInputBinding).default([]),
  requiresGates: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)).default([]),
  instructionSuffix: z.string().max(4000).default('')
})

export const WorkflowExecSpec = z
  .object({
    nodeId: z.string().default('local'),
    capabilityId: z.string().min(1).optional(),
    command: z.array(z.string().min(1)).min(1).optional(),
    params: z.record(z.string(), z.unknown()).default({}),
    cwdResourceId: z.string().uuid().optional(),
    requiresLease: z.boolean().default(false),
    inputs: z.array(StepInputBinding).default([]),
    requiresGates: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/)).default([])
  })
  .refine(
    (exec) => Boolean(exec.capabilityId) !== Boolean(exec.command),
    'exec step must declare exactly one of capabilityId or command'
  )

const StepBase = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  title: z.string().trim().min(1).max(80),
  outputs: z
    .array(
      z.object({
        name: StepOutputName,
        kind: Artifact.shape.kind
      })
    )
    .default([]),
  onFailStep: z
    .string()
    .regex(/^[a-z][a-z0-9_-]{0,47}$/)
    .nullable()
    .default(null),
  maxRetries: z.number().int().min(0).max(5).default(0)
})

export const WorkflowStepSpec = z.discriminatedUnion('kind', [
  StepBase.extend({ kind: z.literal('agent'), agent: WorkflowAgentSpec }),
  StepBase.extend({
    kind: z.literal('parallel'),
    lanes: z
      .array(
        z.object({
          key: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
          title: z.string().trim().min(1).max(80),
          agent: WorkflowAgentSpec
        })
      )
      .min(2)
      .max(6)
      .refine((lanes) => new Set(lanes.map((l) => l.key)).size === lanes.length, 'Parallel lane keys must be unique')
  }),
  StepBase.extend({ kind: z.literal('exec'), exec: WorkflowExecSpec }),
  StepBase.extend({
    kind: z.literal('gate'),
    gate: z.object({
      prompt: z.string().trim().min(1).max(1000),
      pinInputs: z.array(StepInputBinding).default([]),
      allowModify: z.boolean().default(true)
    })
  })
])

export const PeerPolicy = z.object({
  enabled: z.boolean().default(false),
  maxHops: z.number().int().min(1).max(50).default(12),
  maxWallClockMs: z.number().int().positive().max(86_400_000).default(1_800_000)
})

export const WorkflowDefinition = z
  .object({
    id: z.string().regex(/^[a-z][a-z0-9._:-]{0,95}$/),
    spaceId: z.string().nullable().default(null),
    name: z.string().trim().min(1).max(80),
    description: z.string().max(400).default(''),
    peerPolicy: PeerPolicy.optional(),
    onSuccessStage: z.string().trim().min(1).optional(),
    steps: z.array(WorkflowStepSpec).min(1).max(20),
    updatedAt: z.number().optional()
  })
  .superRefine((def, ctx) => {
    const indexByKey = new Map<string, number>()
    def.steps.forEach((step, idx) => {
      if (indexByKey.has(step.key)) {
        ctx.addIssue({ code: 'custom', message: `Duplicate step key: ${step.key}`, path: ['steps', idx, 'key'] })
      }
      indexByKey.set(step.key, idx)
    })
    def.steps.forEach((step, idx) => {
      if (step.onFailStep) {
        const targetIdx = indexByKey.get(step.onFailStep)
        if (targetIdx === undefined) {
          ctx.addIssue({
            code: 'custom',
            message: `Unknown onFailStep: ${step.onFailStep}`,
            path: ['steps', idx, 'onFailStep']
          })
        } else {
          if (step.maxRetries < 1) {
            ctx.addIssue({
              code: 'custom',
              message: 'onFailStep requires maxRetries >= 1',
              path: ['steps', idx, 'maxRetries']
            })
          }

          if (targetIdx > idx && def.steps.slice(idx + 1, targetIdx).some((s) => s.kind === 'gate')) {
            ctx.addIssue({
              code: 'custom',
              message: 'onFailStep cannot jump forward past a gate step',
              path: ['steps', idx, 'onFailStep']
            })
          }
        }
      }
      const checkInputs = (inputs: readonly z.infer<typeof StepInputBinding>[], pathPrefix: (string | number)[]) => {
        inputs.forEach((input, i) => {
          const refIdx = indexByKey.get(input.fromStep)
          if (refIdx === undefined || refIdx >= idx) {
            ctx.addIssue({
              code: 'custom',
              message: `Input must reference an earlier step: ${input.fromStep}`,
              path: [...pathPrefix, i, 'fromStep']
            })
          } else if (input.fromLane !== undefined) {
            const producer = def.steps[refIdx]
            if (producer?.kind !== 'parallel' || !producer.lanes.some((lane) => lane.key === input.fromLane)) {
              ctx.addIssue({ code: 'custom', message: 'Unknown input lane', path: [...pathPrefix, i, 'fromLane'] })
            }
          }
        })
      }
      const checkGates = (
        gates: readonly string[],
        stepInputs: readonly z.infer<typeof StepInputBinding>[],
        pathPrefix: (string | number)[]
      ) => {
        gates.forEach((gateKey, i) => {
          const refIdx = indexByKey.get(gateKey)
          const gateStep = refIdx !== undefined ? def.steps[refIdx] : undefined
          if (refIdx === undefined || refIdx >= idx || gateStep?.kind !== 'gate') {
            ctx.addIssue({
              code: 'custom',
              message: `requiresGates must reference an earlier gate step: ${gateKey}`,
              path: [...pathPrefix, i]
            })
            return
          }

          for (const pin of gateStep.gate.pinInputs) {
            const matched = stepInputs.some(
              (input) =>
                input.fromStep === pin.fromStep &&
                (pin.fromLane === undefined || input.fromLane === pin.fromLane) &&
                (pin.outputName === undefined || input.outputName === pin.outputName) &&
                (pin.artifactKind === undefined || input.artifactKind === pin.artifactKind)
            )
            if (!matched) {
              ctx.addIssue({
                code: 'custom',
                message: `Step requiring gate "${gateKey}" must bind pinned input "${pin.fromStep}:${pin.fromLane ?? '*'}:${pin.outputName ?? '*'}" in inputs`,
                path: [...pathPrefix, i]
              })
            }
          }
        })
      }
      if (step.kind === 'agent') {
        checkInputs(step.agent.inputs, ['steps', idx, 'agent', 'inputs'])
        checkGates(step.agent.requiresGates, step.agent.inputs, ['steps', idx, 'agent', 'requiresGates'])
        if (step.agent.reuseConversationFromStep) {
          const refIdx = indexByKey.get(step.agent.reuseConversationFromStep)
          if (refIdx === undefined || refIdx >= idx) {
            ctx.addIssue({
              code: 'custom',
              message: 'reuseConversationFromStep must reference an earlier step',
              path: ['steps', idx, 'agent', 'reuseConversationFromStep']
            })
          }
        }
      } else if (step.kind === 'exec') {
        checkInputs(step.exec.inputs, ['steps', idx, 'exec', 'inputs'])
        checkGates(step.exec.requiresGates, step.exec.inputs, ['steps', idx, 'exec', 'requiresGates'])
      } else if (step.kind === 'gate') {
        checkInputs(step.gate.pinInputs, ['steps', idx, 'gate', 'pinInputs'])
      } else if (step.kind === 'parallel') {
        step.lanes.forEach((lane, lIdx) => {
          checkInputs(lane.agent.inputs, ['steps', idx, 'lanes', lIdx, 'agent', 'inputs'])
          checkGates(lane.agent.requiresGates, lane.agent.inputs, [
            'steps',
            idx,
            'lanes',
            lIdx,
            'agent',
            'requiresGates'
          ])
        })
      }
    })
  })

export type StepInputBinding = z.infer<typeof StepInputBinding>
export type WorkflowAgentSpec = z.infer<typeof WorkflowAgentSpec>
export type WorkflowExecSpec = z.infer<typeof WorkflowExecSpec>
export type WorkflowStepSpec = z.infer<typeof WorkflowStepSpec>
export type PeerPolicy = z.infer<typeof PeerPolicy>
export type WorkflowDefinition = z.infer<typeof WorkflowDefinition>

export function workflowHostNodes(workflow?: WorkflowDefinition): string[] {
  if (!workflow) return []
  const hosts = new Set<string>()
  for (const step of workflow.steps) {
    if (step.kind === 'agent') hosts.add(step.agent.hostNodeId)
    else if (step.kind === 'parallel') for (const lane of step.lanes) hosts.add(lane.agent.hostNodeId)
    else if (step.kind === 'exec') hosts.add(step.exec.nodeId)
  }
  return [...hosts]
}
