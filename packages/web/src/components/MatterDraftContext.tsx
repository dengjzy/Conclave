import type { LaunchRecipe, Matter } from '@conclave/protocol'
import { t } from '../i18n'
import { useCore } from '../core-store'

export function MatterDraftContext({ matter, recipe }: { matter: Matter; recipe: LaunchRecipe | null }) {
  const resources = useCore(state => state.resources)
  const attached = resources.filter(resource => matter.resourceIds.includes(resource.id))
  const source = matter.externalRef
  const url = source?.url && /^https?:\/\//i.test(source.url) ? source.url : null
  const excerpt = (source?.snapshotMarkdown ?? matter.body).trim()
  return <div className="matter-draft-context" aria-label={t('MatterWorkspace.context')}>
    <h2 className="chat-draft-title">{matter.title}</h2>
    <small>{t('MatterWorkspace.ready')}</small>
    {(source || attached.length > 0 || recipe) && <div className="matter-draft-context-links">
      {url ? <a className="link-button" href={url} target="_blank" rel="noreferrer">{source?.externalKey}</a> : source && <span>{source.externalKey}</span>}
      {attached.map(resource => <span key={resource.id} title={resource.uriOrPath}>{resource.label}</span>)}
      {recipe?.toolkitBundleIds.map(name => <span key={name}>{name}</span>)}
    </div>}
    {excerpt && <p className="matter-draft-excerpt">{excerpt}</p>}
    {recipe?.note && <p className="matter-draft-excerpt">{recipe.note}</p>}
  </div>
}

export function withMatterSnapshot(text: string, matter: Matter | undefined): string {
  if (!matter) return text
  const source = matter.externalRef
  const body = matter.body || source?.snapshotMarkdown
  const context = [matter.title, source?.url, body].filter(Boolean).join('\n')
  const heading = `\n\n${t('MatterWorkspace.firstMessageContext')}\n`
  const budget = Math.min(25_000, 100_000 - text.length - heading.length)
  return budget > 0 ? text + heading + context.slice(0, budget) : text
}
