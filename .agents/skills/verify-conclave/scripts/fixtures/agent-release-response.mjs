const request = globalThis.fetch
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.href === 'https://api.github.com/repos/anomalyco/opencode/releases/latest') return Response.json({ tag_name: 'v2.0.30' })
  return request(input, options)
}
