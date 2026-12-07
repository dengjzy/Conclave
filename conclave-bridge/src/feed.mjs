const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function decode(text) {
  return text.replace(/&(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-f]+);/gi, (reference, name) => {
    if (name[0] !== '#') return entities[name] ?? reference
    const point = name[1].toLowerCase() === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1))
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point) : reference
  })
}

function attributes(tag) {
  const values = new Map()
  for (const [, name, , value] of tag.matchAll(/([\w:-]+)\s*=\s*(["'])([\s\S]*?)\2/g)) {
    values.set(name, decode(value))
  }
  return values
}

export function extractFeedItems(xml) {
  const items = []
  let item
  const stack = []
  // Tokenize CDATA and comments before tags so their contents can't close an item.
  const tokens = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<(\/?)(?:[\w.-]+:)?([\w.-]+)\b(?:[^<>"']|"[^"]*"|'[^']*')*>|[^<]+/g
  for (const [token, cdata, closing, tag] of xml.matchAll(tokens)) {
    if (!item) {
      if (!closing && (tag === 'item' || tag === 'entry') && !token.endsWith('/>')) {
        item = { kind: tag, text: new Map(), link: '' }
        stack.push(tag)
      }
      continue
    }
    if (!tag) {
      if (stack.length > 1 && (cdata !== undefined || !token.startsWith('<'))) {
        const field = stack[1]
        item.text.set(field, (item.text.get(field) ?? '') + (cdata ?? decode(token)))
      }
    } else if (closing) {
      if (tag !== stack.at(-1)) continue
      stack.pop()
      if (stack.length === 0) {
        const get = (name) => item.text.get(name)?.trim()
        items.push({
          title: get('title'),
          body: get('encoded') || get('description') || get('content') || get('summary') || '',
          url: item.link || get('link') || undefined,
          id: (item.kind === 'item' ? get('guid') : get('id')) || undefined,
        })
        item = undefined
      }
    } else {
      if (stack.length === 1 && item.kind === 'entry' && tag === 'link' && !item.link) {
        const attrs = attributes(token)
        if (!attrs.has('rel') || attrs.get('rel') === 'alternate') item.link = attrs.get('href') ?? ''
      }
      if (!token.endsWith('/>')) stack.push(tag)
    }
  }
  return items
}
