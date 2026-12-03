import { useEffect, useState } from 'react'
import type { ToolkitContext, ToolkitState } from '@conclave/protocol'
import { useCore } from './core-store'
import { workbenchError } from './saved-workbench-state'

export function useWorkspaceToolkits({ spaceId, tabId, recipeId, matterId, agent }: ToolkitContext) {
  const rpc = useCore(s => s.rpc)
  const available = Boolean(rpc?.features.includes('workspace-toolkits'))
  const [read, setRead] = useState<{ key: string; data?: ToolkitState; error?: string }>()
  const key = JSON.stringify([spaceId, tabId, recipeId, matterId, agent])
  useEffect(() => {
    if (!rpc || !available) return
    let version = 0
    let active = true
    const refresh = () => {
      const request = ++version
      void rpc.call('toolkits.list', { spaceId, tabId, recipeId, matterId, agent }).then(data => {
        if (active && version === request) setRead({ key, data })
      }, error => {
        if (active && version === request) setRead({ key, error: workbenchError(error) })
      })
    }
    refresh()
    const unsub = [
      rpc.on('toolkits.changed', change => { if (change.spaceId === spaceId) refresh() }),
      rpc.on('skills.changed', refresh), rpc.on('mcpServers.changed', refresh),
      rpc.on('savedViews.changed', change => { if (change.spaceId === spaceId) refresh() })
    ]
    return () => { active = false; unsub.forEach(remove => remove()) }
  }, [rpc, key, available, spaceId, tabId, recipeId, matterId, agent])
  return { available, ...(read?.key === key ? read : {}) }
}
