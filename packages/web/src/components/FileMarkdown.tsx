import { t } from '../i18n'
import Markdown, { defaultUrlTransform, type Options, type UrlTransform } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import type { ResolvedFile } from '@conclave/protocol'
import { remarkPlugins } from '../markdown-syntax'
import { showChatFile, useFileImageSupported } from '../file-actions'
import type { FileScope } from '../file-tabs'
import { isAbsolutePath, isImagePath, linkTarget, previewUrl, urlPath, type FileReference } from '../file-links'

// Relative links and images belong to this document, including on Windows.
export function markdownFileReference(href: string, path: string): FileReference | null {
  const target = linkTarget(href)
  if (target?.kind !== 'file') return null
  if (isAbsolutePath(target.path)) return target
  const relative = target.path.split(/[\\/]/).map(encodeURIComponent).join('/')
  const resolved = linkTarget(new URL(relative, `file://${urlPath(path)}`).href)
  return resolved?.kind === 'file' ? { path: resolved.path, line: target.line } : null
}

const protocols = defaultSchema.protocols
const plugins: Options['rehypePlugins'] = [rehypeRaw, [rehypeSanitize, {
  protocols: { ...protocols, href: [...(protocols?.href ?? []), 'file'], src: [...(protocols?.src ?? []), 'file'] }
}], rehypeHighlight]

// Only the two renderers below may consume file URLs. Both replace them with a Core action.
const documentUrl: UrlTransform = (url, key, element) => {
  if (!/^file:\/\//i.test(url)) return defaultUrlTransform(url)
  const target = linkTarget(url)
  if (target?.kind !== 'file' || !isAbsolutePath(target.path) || target.path.includes('\0')) return undefined
  if (element.tagName === 'a' && key === 'href') return url
  if (element.tagName === 'img' && key === 'src' && isImagePath(target.path)) return url
  return undefined
}

export function FileMarkdown({ text, file, scope }: { text: string; file: ResolvedFile; scope: FileScope }) {
  const imagesSupported = useFileImageSupported(scope.nodeId)
  return <div className="chat-markdown file-markdown">
    <Markdown remarkPlugins={remarkPlugins} rehypePlugins={plugins} urlTransform={documentUrl} components={{
      a: ({ href, children, title }) => {
        const reference = href ? markdownFileReference(href, file.path) : null
        if (reference) return <button type="button" className="chat-link" title={reference.path} onClick={() => void showChatFile(scope, reference)}>{children}</button>
        return <a href={href} title={title} target={href?.startsWith('#') ? undefined : '_blank'} rel="noreferrer">{children}</a>
      },
      img: ({ src, alt, width, height }) => {
        const reference = typeof src === 'string' ? markdownFileReference(src, file.path) : null
        if (reference && isImagePath(reference.path)) return imagesSupported
          ? <img src={previewUrl(reference.path, undefined, scope)} alt={alt ?? ''} width={width} height={height} loading="lazy" />
          : <span>{alt || t('FileMarkdown.image')}</span>
        return <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noreferrer">{alt || t('FileMarkdown.image')}</a>
      }
    }}>{text}</Markdown>
  </div>
}
