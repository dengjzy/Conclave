import { fileURLToPath } from 'node:url'
import { Rejection } from '../../rejection'
import type { AgentAdapter } from '../agent-adapter'
import { detectFreehand, freehandCatalog, freehandInstallation, freehandSignedIn, requireFreehand } from './freehand-cli'
import { FreehandDriver, FREEHAND_MODES } from './freehand-driver'
import { freehandNativeSessions } from './freehand-sessions'

// The archive builds the bridge as a separate entry beside Core's main.mjs.
export const freehandBridge = fileURLToPath(new URL('./freehand-stdio-bridge.mjs', import.meta.url))

export const freehand: AgentAdapter = {
  kind: 'freehand',
  contextDelivery: { conclaveMcp: false },
  createDriver: (stageId, options) => new FreehandDriver(stageId, options),
  command: () => ({ command: process.execPath, args: [freehandBridge], env: { ELECTRON_RUN_AS_NODE: '1' } }),
  permissionModes: FREEHAND_MODES,
  fallbackMode: 'ask',
  // The saved workdir is reused on resume. Freehand 0.1.3 only implements --fork in its interactive path.
  session: { preassignedId: false, folderBound: true, nativeFork: 'none' },
  nativeSessions: freehandNativeSessions(),
  mcpApproval: 'conclave',
  detect: detectFreehand,
  signedIn: freehandSignedIn,
  catalog: freehandCatalog,
  installation: freehandInstallation,
  installWithoutApplication: true,
  launch: {
    mcp: (server) => server,
    prepare: async (_stage, _mcp, launch) => {
      if (launch.planOnly || launch.readOnly || launch.references?.length) throw new Rejection('read-only-unsupported', 'Freehand 无法限制工具为只读')
      return { args: [await requireFreehand()] }
    },
    ready: async () => {}
  },
  discovery: { commands: ['freehand'], applications: {} },
  optionsFromState: true,
  turns: { serialized: true }
}
