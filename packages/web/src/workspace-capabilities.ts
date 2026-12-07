export function workspaceFeatureSupported(
  features: readonly string[] | undefined,
  feature: 'chat-images' | 'conversation-start-branch',
  nodeId?: string
): boolean {
  return Boolean(features?.includes(feature) && (!nodeId || nodeId === 'local' || features.includes('remote-node-workspace')))
}
