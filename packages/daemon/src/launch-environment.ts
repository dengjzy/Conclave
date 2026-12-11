// Core and the daemon may inherit different spellings of a Windows variable.
export function launchEnvironment(inherited: NodeJS.ProcessEnv, overrides: Record<string, string>, unset: readonly string[] = [], platform = process.platform): NodeJS.ProcessEnv {
  const key = (name: string) => platform === 'win32' ? name.toUpperCase() : name
  const entries = [...Object.entries(inherited), ...Object.entries(overrides)]
  const env = Object.fromEntries(entries.map(([name, value]) => [key(name), value]))
  for (const name of unset) delete env[key(name)]
  return env
}
