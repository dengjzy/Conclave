import { useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import {
  AgentKind,
  DEFAULT_INSTANCE,
  DEFAULT_SPACE_ID,
  GENERAL_TEMPLATE_ID,
  McpServerName,
  accountsSupported,
  type AgentAccount
} from '@conclave/protocol'
import { askConfirm } from '../confirm-dialog'
import { closeWorkbenchDialog, dismissError, perform, switchSpace, useCore } from '../core-store'
import { getLocale, t } from '../i18n'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { CloseIcon, TrashIcon } from './icons'
import { ProjectPicker } from './ProjectPicker'

function formatAccountLabel(account: AgentAccount): string {
  const parts = [account.label || account.id]
  if (account.email) parts.push(account.email)
  if (account.plan) parts.push(account.plan)
  return parts.join(' · ')
}

export function WorkbenchDialog() {
  const ids = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const nameInput = useRef<HTMLInputElement>(null)
  const editingSpaceId = useCore((s) => s.editingSpaceId)
  const spaces = useCore((s) => s.spaces)
  const templates = useCore((s) => s.templates)
  const extensions = useCore((s) => s.extensions)
  const extensionsSupported = useCore((s) => s.rpc?.features.includes('workbench-extensions') ?? false)
  const accounts = useCore((s) => s.accounts)
  const modelProviders = useCore((s) => s.modelProviders)
  const sources = useCore((s) => s.sources) ?? []
  const mcpServers = useCore((s) => s.mcpServers)
  const error = useCore((s) => s.error)
  const installedAgents = useInstalledAgents()

  const existing = editingSpaceId ? spaces.find((s) => s.id === editingSpaceId) ?? null : null
  const [name, setName] = useState(existing?.name ?? '')
  const [templateId, setTemplateId] = useState(existing?.templateId ?? GENERAL_TEMPLATE_ID)
  const [extensionIds, setExtensionIds] = useState<string[]>(() => existing?.extensionIds ?? [])
  const missingExtensions = extensionIds.filter((id) => !extensions.some((entry) => entry.pluginId === id))
  const [defaultAgent, setDefaultAgent] = useState<AgentKind | null>(existing?.defaultAgent ?? null)
  const [agentAccounts, setAgentAccounts] = useState<Partial<Record<AgentKind, string>>>(
    () => ({ ...(existing?.agentAccounts ?? {}) })
  )
  const [modelProvider, setModelProvider] = useState<string | null>(existing?.modelProvider ?? null)
  const [projectPaths, setProjectPaths] = useState<string[]>(() => [...(existing?.projectPaths ?? [])])
  const [sourceMode, setSourceMode] = useState<'all' | 'custom' | 'none'>(() => {
    if (!existing || existing.sourceBindings === null) return 'all'
    return existing.sourceBindings.length === 0 ? 'none' : 'custom'
  })
  const [sourceBindings, setSourceBindings] = useState<string[]>(() => [...(existing?.sourceBindings ?? [])])
  const [mcpMode, setMcpMode] = useState<'all' | 'custom'>(() =>
    existing && existing.mcpServers !== null ? 'custom' : 'all'
  )
  const [selectedMcp, setSelectedMcp] = useState<string[]>(() => [...(existing?.mcpServers ?? [])])
  const [mcpDraft, setMcpDraft] = useState('')
  const [privacyBadgeOnly, setPrivacyBadgeOnly] = useState(Boolean(existing?.privacyBadgeOnly))
  const [busy, setBusy] = useState(false)

  const inboxSources = sources.filter((src) => src.inbox !== false)
  const activeTemplate = templates.find((item) => item.templateId === templateId) ?? null

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open && typeof element.showModal === 'function') {
      element.showModal()
    }
    nameInput.current?.focus()
    dismissError()
    return () => element?.close()
  }, [])

  const onTemplateChange = (nextId: string) => {
    setTemplateId(nextId)
    if (!existing) {
      const tmpl = templates.find((item) => item.templateId === nextId)
      if (tmpl?.recommendedSources !== undefined) {
        if (tmpl.recommendedSources === null) {
          setSourceMode('all')
          setSourceBindings([])
        } else if (tmpl.recommendedSources.length === 0) {
          setSourceMode('none')
          setSourceBindings([])
        } else {
          setSourceMode('custom')
          setSourceBindings([...tmpl.recommendedSources])
        }
      } else {
        const matchedProviders = (tmpl?.urlMatchers ?? [])
          .map((m) => m.provider)
          .filter((p): p is string => Boolean(p))
          .filter((p) => sources.find((src) => src.provider === p)?.inbox !== false)
        if (matchedProviders.length > 0) {
          setSourceMode('custom')
          setSourceBindings([...new Set(matchedProviders)])
        } else if (nextId === GENERAL_TEMPLATE_ID) {
          setSourceMode('all')
          setSourceBindings([])
        }
      }
      if (tmpl?.recommendedMcpServers !== undefined) {
        if (tmpl.recommendedMcpServers === null) {
          setMcpMode('all')
          setSelectedMcp([])
        } else {
          setMcpMode('custom')
          setSelectedMcp([...tmpl.recommendedMcpServers])
        }
      }
    }
  }

  const toggleSource = (binding: string) => {
    setSourceBindings((current) =>
      current.includes(binding) ? current.filter((each) => each !== binding) : [...current, binding]
    )
  }

  const toggleMcp = (serverName: string) => {
    setSelectedMcp((current) =>
      current.includes(serverName) ? current.filter((each) => each !== serverName) : [...current, serverName]
    )
  }

  const addCustomMcp = () => {
    const trimmed = mcpDraft.trim().toLowerCase()
    if (!trimmed) return
    const parsed = McpServerName.safeParse(trimmed)
    if (!parsed.success) return
    if (!selectedMcp.includes(parsed.data)) {
      setSelectedMcp((current) => [...current, parsed.data])
    }
    setMcpDraft('')
  }

  const submit = async () => {
    if (!name.trim() || busy) return
    setBusy(true)
    const cleanedAccounts: Partial<Record<AgentKind, string>> = {}
    for (const [kind, accId] of Object.entries(agentAccounts)) {
      const parsed = AgentKind.safeParse(kind)
      if (parsed.success && accId) {
        cleanedAccounts[parsed.data] = accId
      }
    }
    const effectiveSources =
      sourceMode === 'all' ? null : sourceMode === 'none' ? [] : sourceBindings
    const effectiveMcp = mcpMode === 'all' ? null : selectedMcp
    const saved = await perform((rpc) =>
      rpc.call('workbenches.save', {
        ...(existing ? { id: existing.id } : {}),
        name: name.trim(),
        templateId,
        ...(extensionsSupported ? { extensionIds } : {}),
        defaultAgent,
        agentAccounts: cleanedAccounts,
        modelProvider,
        projectPaths,
        sourceBindings: effectiveSources,
        mcpServers: effectiveMcp,
        privacyBadgeOnly
      })
    )
    setBusy(false)
    if (!saved) return
    switchSpace(saved.id)
    closeWorkbenchDialog()
  }

  const handleDelete = async () => {
    if (!existing || existing.id === DEFAULT_SPACE_ID || busy) return
    const ok = await askConfirm({
      title: t('Workbench.delete'),
      message: t('Workbench.deleteConfirm', { name: existing.name }),
      confirmLabel: t('ConfirmDialog.delete'),
      cancelLabel: t('ConfirmDialog.cancel'),
      danger: true
    })
    if (!ok) return
    setBusy(true)
    const deleted = await perform((rpc) => rpc.call('workbenches.delete', { id: existing.id }))
    setBusy(false)
    if (deleted) {
      switchSpace(DEFAULT_SPACE_ID)
      closeWorkbenchDialog()
    }
  }

  const onBackdrop = (event: MouseEvent) => {
    if (event.target === dialog.current) closeWorkbenchDialog()
  }

  const multiAccountAgents = installedAgents.filter((kind) => {
    if (!accountsSupported(kind)) return false
    const list = accounts?.accounts.filter((acc) => acc.agent === kind) ?? []
    return list.length > 0
  })

  return (
    <dialog
      ref={dialog}
      className="modal workbench-dialog"
      aria-labelledby={`${ids}-heading`}
      onCancel={(event) => {
        event.preventDefault()
        closeWorkbenchDialog()
      }}
      onClick={onBackdrop}
    >
      <div className="modal-body workbench-dialog-body">
        <header className="new-task-header">
          <div className="new-task-breadcrumb">
            <span>Conclave</span>
            <span className="new-task-breadcrumb-separator" aria-hidden="true">›</span>
            <h2 id={`${ids}-heading`}>
              {existing ? t('Workbench.editTitle', { name: existing.name }) : t('Workbench.createTitle')}
            </h2>
          </div>
          <div className="new-task-window-actions">
            <button
              type="button"
              className="icon-button"
              aria-label={t('BackdropPicker.close')}
              onClick={closeWorkbenchDialog}
            >
              <CloseIcon />
            </button>
          </div>
        </header>

        <div className="workbench-dialog-content">
          <div className="settings-field">
            <label className="settings-field-label" htmlFor={`${ids}-name`}>
              {t('Workbench.spaceName')}
            </label>
            <input
              ref={nameInput}
              id={`${ids}-name`}
              className="input"
              value={name}
              required
              maxLength={80}
              disabled={busy}
              placeholder={t('Workbench.spaceNamePlaceholder')}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />
          </div>

          <div className="settings-field">
            <label className="settings-field-label" htmlFor={`${ids}-template`}>
              {t('Workbench.template')}
            </label>
            <select
              id={`${ids}-template`}
              className="input"
              value={templateId}
              disabled={busy}
              onChange={(e) => onTemplateChange(e.target.value)}
            >
              {templates.map((tmpl) => {
                const label = getLocale() === 'en' && tmpl.nameEn ? tmpl.nameEn : tmpl.name
                return (
                  <option key={tmpl.templateId} value={tmpl.templateId}>
                    {label}
                  </option>
                )
              })}
            </select>
            <p className="settings-note">{t('Workbench.templateHint')}</p>
          </div>

          {extensionsSupported && (
            <fieldset className="settings-field workbench-extensions">
              <legend className="settings-field-label">{t('Workbench.extensions')}</legend>
              {!extensions.length && !extensionIds.length && <p className="settings-note">{t('Workbench.extensionsEmpty')}</p>}
              {extensions.map(({ pluginId, contribution }) => (
                <label className="workbench-privacy-check" key={pluginId}>
                  <input type="checkbox" disabled={busy} checked={extensionIds.includes(pluginId)}
                    onChange={(e) => setExtensionIds(e.target.checked ? [...extensionIds, pluginId] : extensionIds.filter((id) => id !== pluginId))} />
                  {getLocale() === 'en' ? contribution.nameEn ?? contribution.name : contribution.name}
                </label>
              ))}
              {missingExtensions.map((id) => (
                <label className="workbench-privacy-check" key={id}>
                  <input type="checkbox" checked disabled={busy} onChange={() => setExtensionIds(extensionIds.filter((value) => value !== id))} />
                  {id} · {t('Workbench.extensionUnavailable')}
                </label>
              ))}
            </fieldset>
          )}

          <div className="workbench-dialog-grid">
            <div className="settings-field">
              <label className="settings-field-label" htmlFor={`${ids}-agent`}>
                {t('Workbench.defaultAgent')}
              </label>
              <select
                id={`${ids}-agent`}
                className="input"
                value={defaultAgent ?? ''}
                disabled={busy}
                onChange={(e) => {
                  const parsed = AgentKind.safeParse(e.target.value)
                  setDefaultAgent(parsed.success ? parsed.data : null)
                }}
              >
                <option value="">{t('Workbench.followGlobalAgent')}</option>
                {installedAgents.map((kind) => (
                  <option key={kind} value={kind}>
                    {agentLabel(kind)}
                  </option>
                ))}
              </select>
            </div>

            {modelProviders.length > 0 && (
              <div className="settings-field">
                <label className="settings-field-label" htmlFor={`${ids}-provider`}>
                  {t('Workbench.modelProvider')}
                </label>
                <select
                  id={`${ids}-provider`}
                  className="input"
                  value={modelProvider ?? ''}
                  disabled={busy}
                  onChange={(e) => setModelProvider(e.target.value || null)}
                >
                  <option value="">{t('Workbench.officialAccount')}</option>
                  {modelProviders.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {multiAccountAgents.length > 0 && (
            <div className="settings-field">
              <span className="settings-field-label">{t('Workbench.agentAccounts')}</span>
              <p className="settings-note">{t('Workbench.agentAccountsHint')}</p>
              <div className="workbench-account-grid">
                {multiAccountAgents.map((kind) => {
                  const list = accounts?.accounts.filter((acc) => acc.agent === kind) ?? []
                  return (
                    <label key={kind} className="workbench-account-row">
                      <span className="workbench-account-agent">{agentLabel(kind)}</span>
                      <select
                        className="input"
                        value={agentAccounts[kind] ?? ''}
                        disabled={busy}
                        onChange={(e) =>
                          setAgentAccounts((prev) => ({
                            ...prev,
                            [kind]: e.target.value || undefined
                          }))
                        }
                      >
                        <option value="">{t('Workbench.followActiveAccount')}</option>
                        {list.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {formatAccountLabel(acc)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )
                })}
              </div>
            </div>
          )}

          <div className="settings-field">
            <span className="settings-field-label">{t('Workbench.defaultProjects')}</span>
            <ProjectPicker
              projects={projectPaths.map((p) => ({ path: p, worktreePath: null }))}
              onChange={setProjectPaths}
            />
          </div>

          <div className="settings-field">
            <span className="settings-field-label">{t('Workbench.sourceBindings')}</span>
            <div className="workbench-mode-pills" role="radiogroup" aria-label={t('Workbench.sourceBindings')}>
              <button
                type="button"
                className="workbench-mode-pill"
                aria-pressed={sourceMode === 'all'}
                disabled={busy}
                onClick={() => setSourceMode('all')}
              >
                {t('Workbench.sourcesAll')}
              </button>
              <button
                type="button"
                className="workbench-mode-pill"
                aria-pressed={sourceMode === 'custom'}
                disabled={busy}
                onClick={() => setSourceMode('custom')}
              >
                {t('Workbench.sourcesCustom')}
              </button>
              <button
                type="button"
                className="workbench-mode-pill"
                aria-pressed={sourceMode === 'none'}
                disabled={busy}
                onClick={() => setSourceMode('none')}
              >
                {t('Workbench.sourcesNone')}
              </button>
            </div>
            {sourceMode === 'none' && <p className="settings-note">{t('Workbench.sourcesNoneHint')}</p>}
            {sourceMode === 'custom' && inboxSources.length > 0 && (
              <div className="workbench-chip-checks">
                {inboxSources.map((src) => {
                  const key = src.provider
                  const checked =
                    sourceBindings.includes(key) || sourceBindings.includes(`${src.provider}/${DEFAULT_INSTANCE}`)
                  return (
                    <label key={src.provider} className="workbench-check-pill" data-checked={checked || undefined}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={busy}
                        onChange={() => toggleSource(key)}
                      />
                      <span>{src.name}</span>
                    </label>
                  )
                })}
              </div>
            )}
          </div>

          <div className="settings-field">
            <span className="settings-field-label">{t('Workbench.mcpServers')}</span>
            <div className="workbench-mode-pills" role="radiogroup" aria-label={t('Workbench.mcpServers')}>
              <button
                type="button"
                className="workbench-mode-pill"
                aria-pressed={mcpMode === 'all'}
                disabled={busy}
                onClick={() => setMcpMode('all')}
              >
                {t('Workbench.mcpAll')}
              </button>
              <button
                type="button"
                className="workbench-mode-pill"
                aria-pressed={mcpMode === 'custom'}
                disabled={busy}
                onClick={() => setMcpMode('custom')}
              >
                {t('Workbench.mcpCustom')}
              </button>
            </div>
            {mcpMode === 'custom' && (
              <>
                {mcpServers.length === 0 && <p className="settings-note">{t('Workbench.mcpEmptyHint')}</p>}
                {(() => {
                  const registered = new Set(mcpServers.map((s) => s.name))
                  const allNames = [
                    ...new Set([
                      ...mcpServers.map((s) => s.name),
                      ...(activeTemplate?.recommendedMcpServers ?? []),
                      ...selectedMcp
                    ])
                  ]
                  return (
                    <>
                      {allNames.length > 0 && (
                        <div className="workbench-chip-checks">
                          {allNames.map((serverName) => {
                            const checked = selectedMcp.includes(serverName)
                            const isKnown = registered.has(serverName)
                            return (
                              <label
                                key={serverName}
                                className="workbench-check-pill"
                                data-checked={checked || undefined}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={busy}
                                  onChange={() => toggleMcp(serverName)}
                                />
                                <span>{serverName}</span>
                                {!isKnown && (
                                  <span className="workbench-mcp-unregistered">
                                    ({t('Workbench.mcpUnregistered')})
                                  </span>
                                )}
                              </label>
                            )
                          })}
                        </div>
                      )}
                      <div className="workbench-mcp-add-row">
                        <input
                          className="input"
                          value={mcpDraft}
                          disabled={busy}
                          placeholder={t('Workbench.mcpAddPlaceholder')}
                          onChange={(e) => setMcpDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault()
                              addCustomMcp()
                            }
                          }}
                        />
                      </div>
                    </>
                  )
                })()}
              </>
            )}
          </div>

          <label className="plugin-trust workbench-privacy-check">
            <input
              type="checkbox"
              checked={privacyBadgeOnly}
              disabled={busy}
              onChange={(e) => setPrivacyBadgeOnly(e.target.checked)}
            />
            <span>{t('Workbench.privacyBadgeOnly')}</span>
          </label>

          {error && (
            <p className="modal-error" role="alert">
              {error}
            </p>
          )}
        </div>

        <footer className="modal-footer new-task-footer">
          {existing && existing.id !== DEFAULT_SPACE_ID && (
            <button
              type="button"
              className="button ghost danger-text"
              disabled={busy}
              onClick={() => void handleDelete()}
            >
              <TrashIcon />
              {t('Workbench.delete')}
            </button>
          )}
          <span className="new-task-footer-spacer" />
          <button type="button" className="button ghost" disabled={busy} onClick={closeWorkbenchDialog}>
            {t('ConfirmDialog.cancel')}
          </button>
          <button type="button" className="button primary" disabled={busy || !name.trim()} onClick={() => void submit()}>
            {existing ? t('Workbench.save') : t('Workbench.create')}
          </button>
        </footer>
      </div>
    </dialog>
  )
}
