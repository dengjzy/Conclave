import type { InboxEvent } from './workbench'

export const eventNames: Record<string, string> = {
  in_review: '待验收',
  review_completed: '审查完成',
  distill_completed: '提炼完成',
  draft_completed: '草稿已生成',
  council_completed: 'Council 发言完成',
  unblocked: '等待 Gate 放行',
  needs_approval: '请求授权',
  needs_question: '等待回答',
  run_failed: '运行失败',
  task_created: '任务已创建',
  external_imported: '已导入 CLI 会话',
  autopilot_disabled: '自动任务因连续失败已停用',
}

export const decisionLabels = {
  allow: '允许一次',
  allowForSession: '本次会话允许',
  deny: '拒绝',
} as const

type Decision = keyof typeof decisionLabels

interface Question {
  id: string
  question?: string
  text?: string
  options?: { id?: string; label: string; description?: string | null }[]
  multiSelect?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function eventData(event: InboxEvent) {
  let parsed: unknown
  try {
    parsed = JSON.parse(event.payload_json)
  } catch {
    parsed = null
  }
  const data = isRecord(parsed) ? parsed : {}
  const request = isRecord(data.request) ? data.request : {}
  return { data, request }
}

function stringValue(value: unknown) {
  return typeof value === 'string' ? value : ''
}

function questionsFrom(value: unknown): Question[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((q) => {
    if (!isRecord(q) || typeof q.id !== 'string') return []
    const options = Array.isArray(q.options)
      ? q.options
          .filter(isRecord)
          .flatMap((o) =>
            typeof o.label === 'string'
              ? [{ id: stringValue(o.id), label: o.label, description: stringValue(o.description) }]
              : [],
          )
      : []
    return [
      {
        id: q.id,
        question: stringValue(q.question),
        text: stringValue(q.text),
        multiSelect: q.multiSelect === true,
        options,
      },
    ]
  })
}

export function eventQuestions(event: InboxEvent) {
  const { data, request } = eventData(event)
  return questionsFrom(data.questions ?? request.questions)
}

export function approvalDescription(event: InboxEvent) {
  const { request } = eventData(event)
  return stringValue(request.detail) || stringValue(request.reason)
}

export function eventPreview(event: InboxEvent): string {
  const { data, request } = eventData(event)
  if (event.kind === 'needs_approval') {
    const title = stringValue(request.title)
    const detail = stringValue(request.detail)
    if (['plan', 'ExitPlanMode'].includes(stringValue(request.tool))) return detail || title || event.title
    return stringValue(request.command) || title || detail || event.title
  }
  if (event.kind === 'needs_question') {
    const question = questionsFrom(data.questions ?? request.questions)[0]
    return question?.question || question?.text || stringValue(request.title) || event.title
  }
  return (
    stringValue(data.error) ||
    stringValue(data.summaryPath) ||
    stringValue(data.description) ||
    (event.kind === 'unblocked' ? '上游节点已就绪，等待手动放行。' : '')
  )
}

export function approvalDecisions(event: InboxEvent): Decision[] {
  const { request } = eventData(event)
  const offered = Array.isArray(request.decisions) ? request.decisions : ['allow', 'deny']
  const ordered = ['allow', 'allowForSession', 'deny'] as const
  return ordered.filter((d) => offered.includes(d))
}
