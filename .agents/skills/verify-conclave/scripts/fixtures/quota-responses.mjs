// Only the external provider responses are fixtures. Core parses them and computes the forecasts.
const request = globalThis.fetch
const now = Date.now()
const hour = 3600_000
const upcoming = {
  kind: 'upcoming', announcedAt: new Date(now).toISOString(), text: 'Sandbox reset announcement',
  metadata: { scheduledFor: new Date(now + hour).toISOString() }
}
globalThis.fetch = async (input, options) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.origin === 'https://api.anthropic.com' && url.pathname === '/api/oauth/usage') {
    return Response.json({
      five_hour: { utilization: 64, resets_at: now + 3 * hour },
      seven_day: { utilization: 20, resets_at: now + 72 * hour },
      cedar_ember: { eligible: true, grants: [{ label: 'Sandbox credit', resets_left: 1, ends_at: now + 48 * hour, clears: ['five_hour'] }] }
    })
  }
  if (url.origin === 'https://limitreset.net' && url.pathname === '/api/v1/status') {
    return Response.json({ products: { claude: { upcomingEvent: upcoming } }, discovery: { lastSuccessAt: new Date(now).toISOString() } })
  }
  return request(input, options)
}
