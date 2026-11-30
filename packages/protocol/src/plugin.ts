import { z } from 'zod'
import { MAX_ATTACHMENT_BYTES, MAX_TASK_IMAGES } from './attachments'
import { LoginNotice, LoginPrompt, SettingField, SourceId, SourceIssue, SourceProblem } from './source'
import { WorkbenchContribution, WorkbenchExtension } from './workbench'

export const PLUGIN_PROTOCOL_VERSION = 1
export const PluginId = z.string().max(120).regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/)
export const PluginVersion = z.string().max(80).regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/)
export const PluginSource = z.object({
  id: SourceId,
  name: z.string().min(1).max(64),
  // False marks an on-demand URL extractor that resolves pasted links without adding a polled inbox tab.
  inbox: z.boolean().optional(),
  settings: z.array(SettingField).max(32)
})
export const PluginManifest = z.object({
  id: PluginId,
  version: PluginVersion,
  engines: z.object({ conclave: z.string().min(1).max(100) }),
  contributes: z.object({
    sources: z.array(PluginSource).max(16).default([]),
    workbench: WorkbenchContribution.optional(),
    workbenchExtension: WorkbenchExtension.optional()
  }).refine((contributes) => contributes.sources.length > 0 || contributes.workbench !== undefined || contributes.workbenchExtension !== undefined, {
    message: 'Plugin must contribute a source, workbench template or workbench extension'
  }),
  entry: z.object({ runtime: z.literal('node'), main: z.string().min(1).max(240) }).optional(),
  env: z.array(z.string().regex(/^[A-Z_][A-Z0-9_]*$/)).max(32).default([])
}).refine((manifest) => manifest.contributes.sources.length === 0 || manifest.entry !== undefined, {
  message: 'Plugin contributing sources must declare entry.main',
  path: ['entry']
})

export type PluginManifest = z.infer<typeof PluginManifest>
export const PluginInstallSource = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local'), path: z.string().min(1).max(4096) }),
  z.object({ kind: z.literal('github'), repository: z.string().regex(/^[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+$/), tag: z.string().min(1).max(128).optional(), asset: z.string().min(1).max(200).optional() }),
  z.object({
    kind: z.literal('git'),
    url: z.string().trim().min(1).max(2000),
    ref: z.string().trim().min(1).max(128).optional(),
    subdir: z.string().trim().min(1).max(400).optional()
  })
])
export type PluginInstallSource = z.infer<typeof PluginInstallSource>
export const PluginInfo = z.object({
  id: PluginId, version: PluginVersion, enabled: z.boolean(),
  sources: z.array(PluginSource), versions: z.array(PluginVersion),
  workbench: WorkbenchContribution.nullable().optional(),
  workbenchExtension: WorkbenchExtension.optional(),
  origin: z.union([PluginInstallSource, z.object({ kind: z.literal('bundled') })]),
  problem: z.string().nullable()
})
export type PluginInfo = z.infer<typeof PluginInfo>
export const RecommendedPlugin = z.object({
  id: PluginId, name: z.string().min(1).max(64),
  repository: PluginInstallSource.options[1].shape.repository,
  description: z.string().max(500), descriptionEn: z.string().max(500)
})
export type RecommendedPlugin = z.infer<typeof RecommendedPlugin>

export const MAX_SOURCE_IMAGE_BYTES = 50 * 1024 * 1024
const imageSize = (value: string) => value.length / 4 * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0)
const SourceImage = z.object({
  name: z.string().max(4096),
  base64: z.string().max(Math.ceil(MAX_ATTACHMENT_BYTES / 3) * 4)
    .refine((value) => value.length % 4 === 0 && /^[A-Za-z0-9+/]*={0,2}$/.test(value) && imageSize(value) <= MAX_ATTACHMENT_BYTES)
})
const SourceImages = z.array(SourceImage).max(MAX_TASK_IMAGES)
  .refine((images) => images.reduce((size, image) => size + imageSize(image.base64), 0) <= MAX_SOURCE_IMAGE_BYTES)

export const PluginCredential = z.object({ kind: z.string().max(32), payload: z.record(z.string(), z.string()) })
export type PluginCredential = z.infer<typeof PluginCredential>
const Settings = z.record(z.string(), z.string())
export const pluginMethods = {
  handshake: { params: z.object({ protocolVersion: z.number().int() }), result: z.object({ protocolVersion: z.literal(PLUGIN_PROTOCOL_VERSION), id: PluginId, version: PluginVersion, sources: z.array(SourceId) }) },
  normalizeSettings: { params: z.object({ source: SourceId, settings: Settings }), result: Settings },
  normalizeKey: { params: z.object({ source: SourceId, key: z.string() }), result: z.string() },
  envCredential: { params: z.object({ source: SourceId }), result: PluginCredential.nullable() },
  login: { params: z.object({ source: SourceId, settings: Settings }), result: z.object({ credential: PluginCredential, account: z.string().max(200) }) },
  list: { params: z.object({ source: SourceId, settings: Settings, credential: PluginCredential }), result: z.array(SourceIssue).max(200) },
  fetch: { params: z.object({ source: SourceId, settings: Settings, credential: PluginCredential, key: z.string() }), result: SourceIssue.extend({ markdown: z.string().max(50_000), images: SourceImages.optional() }) }
} as const
export type PluginMethod = keyof typeof pluginMethods
type PluginSchemas = { [M in PluginMethod]: { params: z.ZodType<z.output<(typeof pluginMethods)[M]['params']>>; result: z.ZodType<z.output<(typeof pluginMethods)[M]['result']>> } }
export const pluginSchemas: PluginSchemas = pluginMethods
export type PluginParams<M extends PluginMethod> = z.output<(typeof pluginMethods)[M]['params']>
export type PluginResult<M extends PluginMethod> = z.output<(typeof pluginMethods)[M]['result']>
export const PluginCall = z.object({
  type: z.literal('call'), id: z.string(),
  method: z.enum(['handshake', 'normalizeSettings', 'normalizeKey', 'envCredential', 'login', 'list', 'fetch']),
  params: z.unknown()
})
export const PluginAnswer = z.object({ type: z.literal('answer'), id: z.string(), value: z.string() })
export const PluginMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('result'), id: z.string(), result: z.unknown() }),
  z.object({ type: z.literal('error'), id: z.string(), error: SourceProblem }),
  z.object({ type: z.literal('prompt'), id: z.string(), prompt: LoginPrompt }),
  z.object({ type: z.literal('notify'), notice: LoginNotice })
])
