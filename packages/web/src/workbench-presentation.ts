import type { WorkbenchTemplate } from '@conclave/protocol'
import { getLocale, t } from './i18n'

export function workbenchPresentation(template: WorkbenchTemplate) {
  if (template.builtin) return { home: null, itemsLabel: t('sidebar.tasks'), itemsView: 'board' as const }

  // Older templates already identify engineering work and editorial publishing channels.
  const layout = template.presentation
  const home = layout?.home ?? (template.publishers.length && template.defaultTarget !== 'repo' ? 'editorial' : 'operations')
  const english = getLocale() === 'en'
  const defaultLabel = home === 'editorial' ? (english ? 'Editorial desk' : '采编台')
    : template.defaultTarget === 'repo' ? (english ? 'Engineering items' : '研发事项') : t('sidebar.tasks')
  const itemsLabel = (english ? layout?.itemsLabelEn ?? layout?.itemsLabel : layout?.itemsLabel) ?? defaultLabel
  const itemsView = layout?.itemsView ?? (home === 'editorial' ? 'list' : 'board')
  return { home, itemsLabel, itemsView }
}
