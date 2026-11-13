import { PluginManifest } from '../../protocol/src/plugin.js'
import type { z } from 'zod'

export type PluginManifestInput = z.input<typeof PluginManifest>

// Validates and returns a strongly-typed Conclave plugin manifest (for source, workbench, or hybrid plugins).
export function definePluginManifest(manifest: PluginManifestInput): PluginManifest {
  return PluginManifest.parse(manifest)
}
