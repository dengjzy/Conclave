import path from 'node:path'

// CLI discovery must not import the developer's accounts, local sessions or API keys into evidence.
export function sandboxEnvironment(home) {
  const profile = path.join(home, 'profile')
  const env = { HOME: profile, USERPROFILE: profile, CONCLAVE_HOME: home }
  for (const key of [
    'PATH', 'Path', 'SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ',
    'CONCLAVE_VERIFY_BRIDGE_TOKEN',
    // Let a verifier simulate a newer build landing on disk without touching the checkout.
    'CONCLAVE_BUILD_INFO', 'CONCLAVE_SELF_RELOAD', 'CONCLAVE_SELF_RELOAD_MS',
    'CARGO_TARGET_DIR', 'CONCLAVE_DAEMON_BINARY', 'CONCLAVE_DAEMON_BACKEND', 'CONCLAVE_IO_BINARY', 'CONCLAVE_IO_BACKEND'
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  return env
}
