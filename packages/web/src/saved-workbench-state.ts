import { useCallback, useEffect, useState } from 'react'
import { RpcError, type LaunchRecipe, type RpcConnection, type RpcResult, type WorkbenchViewConfig } from '@conclave/protocol'
import { useCore } from './core-store'
import { t } from './i18n'
import { reasonText } from './labels'
import { usePreferences } from './preferences'

type WorkbenchRegistry = {
  views: RpcResult<'savedViews.list'>
  recipes: LaunchRecipe[]
}

export function selectSavedWorkbenchView(spaceId: string, viewId: string): void {
  usePreferences.setState(state => ({ savedWorkbenchViews: { ...state.savedWorkbenchViews, [spaceId]: viewId } }))
}

export function workbenchError(error: unknown): string {
  if (error instanceof RpcError && error.reason) {
    if (error.reason === 'saved-view-revision-conflict' || error.reason === 'launch-recipe-revision-conflict' || error.reason === 'revision-conflict') {
      return t('SavedViews.conflict')
    }
    return reasonText(error.reason, error.message)
  }
  return error instanceof Error ? error.message : String(error)
}

const EMPTY_REGISTRY: WorkbenchRegistry = { views: [], recipes: [] }

export function useSavedWorkbenchViews(spaceId: string) {
  const rpc = useCore(state => state.rpc)
  const workflowRevision = useCore(state => state.workflowRevision)
  const [reload, setReload] = useState(0)
  const [read, setRead] = useState<{ rpc: RpcConnection; spaceId: string; registry: WorkbenchRegistry; error?: string }>()
  const available = Boolean(rpc?.features.includes('workbench-saved-views'))
  const refresh = useCallback(() => setReload(value => value + 1), [])

  useEffect(() => {
    if (available && rpc) return rpc.on('savedViews.changed', change => {
      if (change.spaceId === spaceId) refresh()
    })
  }, [rpc, available, spaceId, refresh])

  useEffect(() => {
    if (!available || !rpc) return
    let ignore = false
    void Promise.all([rpc.call('savedViews.list', { spaceId }), rpc.call('launchRecipes.list', { spaceId })]).then(
      ([views, recipes]) => { if (!ignore) setRead({ rpc, spaceId, registry: { views, recipes } }) },
      error => { if (!ignore) setRead(current => ({ rpc, spaceId, registry: current?.spaceId === spaceId ? current.registry : EMPTY_REGISTRY, error: workbenchError(error) })) }
    )
    return () => { ignore = true }
  }, [rpc, available, spaceId, workflowRevision, reload])

  const current = read?.spaceId === spaceId && read.rpc === rpc ? read : undefined
  return { ...(current?.registry ?? EMPTY_REGISTRY), ready: Boolean(current), error: current?.error, available, refresh }
}

export function useWorkbenchPreview(spaceId: string, config: WorkbenchViewConfig, enabled: boolean) {
  const rpc = useCore(state => state.rpc)
  const revision = useCore(state => state.workflowRevision)
  const [read, setRead] = useState<{ rpc: RpcConnection; spaceId: string; result?: RpcResult<'savedViews.preview'>; error?: string }>()
  const { query, layout, slots, launchRecipeId } = config
  useEffect(() => {
    if (!rpc || !enabled) return
    let ignore = false
    const timer = setTimeout(() => {
      void rpc.call('savedViews.preview', { spaceId, query, layout, slots, launchRecipeId }).then(
        result => { if (!ignore) setRead({ rpc, spaceId, result }) },
        error => { if (!ignore) setRead(current => ({ rpc, spaceId, result: current?.spaceId === spaceId ? current.result : undefined, error: workbenchError(error) })) }
      )
    }, 100)
    return () => { ignore = true; clearTimeout(timer) }
  }, [rpc, spaceId, query, layout, slots, launchRecipeId, revision, enabled])
  return read?.spaceId === spaceId && read.rpc === rpc ? read : undefined
}
