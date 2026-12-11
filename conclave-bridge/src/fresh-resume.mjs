import { HttpError, isObject } from './http.mjs'

export const defaultFreshSettings = Object.freeze({ autoFreshResume: false, thresholdTokens: 512000, windowRatio: null, modelThresholds: {} })
const boundaries = ['feedback', 'send-fixes', 'rework']

export function freshSettings(patch, previous = defaultFreshSettings) {
  if (!isObject(patch)) throw new HttpError(400, 'Expected fresh resume settings')
  const settings = { ...previous, ...patch }
  const validTokens = value => Number.isSafeInteger(value) && value > 0
  if (Object.keys(patch).some(key => !Object.hasOwn(defaultFreshSettings, key)) ||
      typeof settings.autoFreshResume !== 'boolean' || !validTokens(settings.thresholdTokens) ||
      (settings.windowRatio !== null && !(Number.isFinite(settings.windowRatio) && settings.windowRatio > 0 && settings.windowRatio <= 1)) ||
      !isObject(settings.modelThresholds) || Object.entries(settings.modelThresholds).some(([k, v]) => !k.trim() || !validTokens(v))) {
    throw new HttpError(400, 'Invalid fresh resume threshold or model override')
  }
  return settings
}

export function needsFresh(settings, model, usage, boundary) {
  if (!boundaries.includes(boundary) || !settings.autoFreshResume || !Number.isSafeInteger(usage?.contextUsedTokens)) return false
  const absolute = Object.hasOwn(settings.modelThresholds, model) ? settings.modelThresholds[model] : settings.thresholdTokens
  return usage.contextUsedTokens >= absolute ||
    (settings.windowRatio !== null && usage.contextWindowTokens > 0 && usage.contextUsedTokens >= settings.windowRatio * usage.contextWindowTokens)
}

export function savedContext(before, after) {
  return [before, after].every(value => Number.isSafeInteger(value) && value >= 0) ? Math.max(0, before - after) : null
}

export function createFreshResume({ store, core, board, vault }) {
  const pending = new Map()
  function open(task, boundary, note = '', upstreamReferences = []) {
    if (typeof note !== 'string' || note.length > (boundary === 'rework' ? 95000 : 16000)) throw new HttpError(400, 'Invalid fresh Line note')
    if (pending.has(task.id)) throw new HttpError(409, 'A fresh Line is already opening')
    const operation = async () => {
      const source = store.getRunByLineId(task.line_id)
      if (!source || source.status !== 'completed') {
        if (boundary === 'manual') throw new HttpError(409, 'A completed implementation turn is required')
        return null
      }
      const config = store.getFreshSettings()
      if (boundary !== 'manual' && (!config.autoFreshResume || !boundaries.includes(boundary))) return null
      const snapshot = await core.request('lines.index', { id: source.line_id })
      if (boundary !== 'manual' && !needsFresh(config, source.model, snapshot.usage, boundary)) return null
      const project = task.project_id && store.vaultProject(task.project_id)
      const docs = project && await vault.context(project)
      const prompt = [
        note || 'Continue this task from its project notes and Line index.',
        ...(docs ? ['MEMORY.md\n' + docs.memory, 'understanding.md\n' + docs.understanding] : []),
        'Line index: ' + snapshot.indexPath + '\n' + snapshot.content,
      ].join('\n\n')
      const transition = store.reserveFresh(source, snapshot.usage?.contextUsedTokens ?? null, prompt, upstreamReferences)
      const result = await board.createLine(task, {
        role: 'implement', externalId: 'bridge:fresh:' + source.id, prompt: transition.prompt, upstreamReferences: JSON.parse(transition.upstream_json),
        // Continue in the same checkout, including uncommitted work and the source Line's branch.
        resumeWorkspace: { lineId: source.line_id, path: source.workspace_path },
      })
      store.linkFresh(source.id, result.run.id)
      return result
    }
    const result = operation().finally(() => pending.delete(task.id))
    pending.set(task.id, result)
    return result
  }
  return { open }
}
