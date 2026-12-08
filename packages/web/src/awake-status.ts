import type { ComputerAwakeStatus } from '@conclave/protocol'
import { t } from './i18n'

export function awakeProblem(status: ComputerAwakeStatus | null): string | null {
  return status?.problem || (status?.supported === false ? t('SettingsPage.keepAwakeUnavailable') : null)
}
