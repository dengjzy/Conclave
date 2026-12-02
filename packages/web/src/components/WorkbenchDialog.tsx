import { closeWorkbenchDialog, useCore } from '../core-store'
import { t } from '../i18n'
import { SpaceFormDialog } from './MatterBoard'
import { WorkbenchForm } from './WorkbenchForm'

export function WorkbenchDialog() {
  const existing = useCore(s => s.spaces.find(space => space.id === s.editingSpaceId))
  return (
    <SpaceFormDialog title={existing ? t('Workbench.configureSpace') : t('Workbench.newSpace')} close={closeWorkbenchDialog}>
      <WorkbenchForm key={existing?.id} existing={existing} />
    </SpaceFormDialog>
  )
}
