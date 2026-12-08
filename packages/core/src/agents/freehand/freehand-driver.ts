import { z } from 'zod'
import type { ChatItem, ChatModel, ChatOption, ChatTurnActivity, ChatTurnState } from '@conclave/protocol'
import { messageText, type ChatDriver, type ChatImageFile, type ChatOutgoing, type ChatRecord, type ChatStageOptions, type StageMessage } from '../../chat-driver'
import { ChatItems, clip } from '../../chat-items'
import { ChatQueue } from '../../chat-queue'
import { StageState } from '../../chat-stage-state'
import { Rejection } from '../../rejection'
import { freehandModel, parseFreehandModels } from './freehand-cli'

export const FREEHAND_MODES = ['ask', 'bypass'] as const

const Effort = z.string().regex(/^[^-\0][^\0]*$/)
const Options = z.object({ model: z.string().nullish(), effort: Effort.nullish().catch(undefined) })
const Usage = z.object({
  model_calls: z.number().nonnegative().catch(0),
  input_tokens: z.number().nonnegative().catch(0),
  cached_tokens: z.number().nonnegative().catch(0),
  cache_write_tokens: z.number().nonnegative().catch(0),
  output_tokens: z.number().nonnegative().catch(0),
  cost_usd: z.number().nonnegative().nullish()
})
type Usage = z.infer<typeof Usage>
const Frame = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), sessionId: z.string().optional() }),
  z.object({ type: z.literal('models'), output: z.string() }),
  Options.extend({ type: z.literal('options') }),
  z.object({ type: z.literal('session'), id: z.string().min(1), resumed: z.boolean().optional() }),
  z.object({ type: z.literal('model_call') }),
  z.object({ type: z.literal(['text', 'reasoning']), delta: z.string() }),
  z.object({ type: z.literal('tool_start'), name: z.string(), args: z.record(z.string(), z.unknown()).optional() }),
  z.object({ type: z.literal('tool_output'), name: z.string(), chunk: z.string() }),
  z.object({ type: z.literal('tool_end'), name: z.string(), result: z.string() }),
  z.object({ type: z.literal('usage_base'), usage: Usage }),
  Options.extend({ type: z.literal('result'), status: z.string(), summary: z.string().nullish(), usage: Usage.nullish() }),
  z.object({ type: z.literal('error'), message: z.string() }),
  z.object({ type: z.literal('turn_end'), status: z.string(), error: z.string().nullish() })
])
const Command = z.discriminatedUnion('type', [
  Options.extend({ type: z.literal('init'), permissionMode: z.enum(FREEHAND_MODES).optional() }),
  z.object({ type: z.literal('prompt'), text: z.string() }),
  Options.extend({ type: z.literal('set_options') }),
  z.object({ type: z.literal('cancel') })
])

type MeteredTurn = Pick<Extract<ChatItem, { kind: 'turn' }>, 'usage' | 'metering'>

type Turn = {
  ref: string
  began: number
  error: string | null
  stopping: boolean
  resumed: boolean
  base: Usage | null
  calls: number
  toolSerial: number
  tools: Map<string, string[]>
  blocks: Set<string>
}

function metering(total: Usage | null | undefined, turn: Turn, model: string): MeteredTurn {
  if (!total || (turn.resumed && !turn.base)) return {}
  const base = turn.base
  const diff = (key: keyof Usage) => Math.max(0, (total[key] ?? 0) - (base?.[key] ?? 0))
  const costUsd = total.cost_usd == null ? null : Math.round(diff('cost_usd') * 1e6) / 1e6
  // Freehand already includes both cache counters in input_tokens.
  const usage = { input: diff('input_tokens'), output: diff('output_tokens') }
  const tokens = { model, ...usage, cacheRead: diff('cached_tokens'), cacheWrite: diff('cache_write_tokens'), cacheWrite1h: null, costUsd }
  return { usage, metering: { models: [tokens], calls: diff('model_calls'), callsEstimated: false, reportedCostUsd: costUsd } }
}

function turnState(status: string, stopping: boolean): ChatTurnState {
  if (status === 'done' || status === 'replied') return 'completed'
  return stopping || status === 'cancelled' || status === 'interrupted' ? 'interrupted' : 'failed'
}

export class FreehandDriver implements ChatDriver {
  readonly items: ChatItems
  private readonly state: StageState
  private readonly queue = new ChatQueue()
  private initialized = false
  private acknowledged = false
  private exited = false
  private startError: string | null = null
  private sessionId: string | null = null
  private models: ChatModel[] = []
  private model: string | null = null
  private effort: string | null = null
  private readonly observedEfforts = new Map<string, Set<string>>()
  private mode: (typeof FREEHAND_MODES)[number] = 'ask'
  private optionPending = false
  private lastUsage: Usage | null = null
  private serial = 0
  private turn: Turn | null = null
  private messages: StageMessage[] = []

  constructor(stageId: string, private readonly options: ChatStageOptions) {
    this.items = new ChatItems(stageId)
    this.state = new StageState(this.items)
  }

  due(): unknown[] {
    if (this.initialized || this.exited || this.startError) return []
    const preferred = this.options.preferred
    return [{
      type: 'init', cwd: this.options.cwd, resumeId: this.options.resume ?? undefined, listModels: true,
      model: preferred?.model, effort: Effort.safeParse(preferred?.effort).data,
      permissionMode: this.options.allowBypass && preferred?.permissionMode === 'bypass' ? 'bypass' : 'ask'
    }]
  }

  ready(): boolean { return this.acknowledged && !this.exited && this.startError === null }
  failure(): string | null { return this.startError }
  activity(): ChatTurnActivity { return this.turn || this.optionPending ? 'running' : 'idle' }
  activeTurnRef(): string | null { return this.turn?.ref ?? null }
  providerSessionId(): string | null { return this.sessionId }
  canSteer(): boolean { return false }
  queuedToSend() { return this.ready() && this.activity() === 'idle' ? this.queue.next() : null }
  takeMessages(): StageMessage[] { const messages = this.messages; this.messages = []; return messages }

  send(text: string, images: readonly ChatImageFile[] = []): ChatOutgoing {
    this.requireIdle()
    if (images.length) throw new Rejection('chat-images-unsupported', 'Freehand 不支持通过聊天发送图片')
    if (!text.trim()) throw new Rejection('chat-empty', 'Freehand 需要文字消息')
    const note = [this.options.instructions, this.options.extraDirs.length ? `Other project directories: ${this.options.extraDirs.join(', ')}` : ''].filter(Boolean).join('\n\n')
    const logged = { type: 'prompt', text }
    return { logged, wire: note && !this.sessionId ? { ...logged, text: `${note}\n\n${text}` } : logged }
  }

  steer(): never { throw new Rejection('chat-no-steer', 'Freehand 不支持向正在运行的回合追加消息') }
  respond(): never { throw new Rejection('chat-request-gone', 'Freehand 没有待处理的审批') }

  interrupt(): unknown[] {
    if (!this.turn) throw new Rejection('chat-idle', '没有正在执行的回合')
    return [{ type: 'cancel' }]
  }

  setOption(option: ChatOption, value: string): unknown[] {
    this.requireIdle()
    if (option === 'permissionMode' && this.state.current.permissionModes.includes(value)) return []
    if (option === 'model' && this.state.current.models.some((model) => model.id === value)) return [{ type: 'set_options', model: value, effort: null }]
    if (option === 'effort' && this.state.current.models.some((model) => model.id === this.model && model.efforts.includes(value))) return [{ type: 'set_options', effort: value }]
    throw new Rejection('chat-option-invalid', `Freehand 不支持此选项：${value}`)
  }

  optionResult(): { pending: boolean; error: string | null } {
    return { pending: this.optionPending, error: this.exited ? 'Freehand 进程已退出' : null }
  }

  // Unlike Pi, Freehand has no final frame that replaces its text and reasoning deltas.
  logged(frame: unknown): unknown | null { return Frame.safeParse(frame).data ?? null }

  apply(record: ChatRecord): false | void {
    switch (record.dir) {
      case 'out': {
        if (record.ref && record.references) this.items.rememberReferences(record.ref, record.references)
        if (this.sent(record) === false) return false
        break
      }
      case 'in': {
        const event = Frame.safeParse(record.frame)
        if (!event.success) return false
        this.receive(event.data, record.at)
        break
      }
      case 'queue': this.queue.apply(record); break
      case 'item': this.items.put(record.item, record.at); break
      case 'option':
        if (record.option === 'permissionMode' && (record.value === 'ask' || record.value === 'bypass')) this.mode = record.value
        break
      case 'note': this.items.notice(record.level, record.text, record.at, { id: record.id, action: record.action }); break
      case 'exit': {
        this.exited = true
        this.optionPending = false
        const error = record.stderr.trim() || 'Freehand 进程已退出'
        if (!this.acknowledged) this.startError ??= error
        this.finish(this.turn?.stopping ? 'interrupted' : 'failed', error, record.at)
        break
      }
    }
    const models = this.model && !this.models.some(({ id }) => id === this.model) ? [...this.models, freehandModel(this.model)] : this.models
    const offered = models.map((model) => ({ ...model, efforts: [...new Set([...model.efforts, ...(this.observedEfforts.get(model.id) ?? [])])] }))
    this.state.set({ permissionMode: this.mode, permissionModes: this.options.allowBypass ? [...FREEHAND_MODES] : ['ask'], model: this.model, models: offered, effort: this.effort, queued: this.queue.first, queue: this.queue.view })
    this.state.publish(record.at)
  }

  private requireIdle(): void {
    if (!this.ready()) throw new Rejection('chat-starting', 'Freehand 尚未就绪')
    if (this.turn) throw new Rejection('chat-busy', 'Freehand 正在处理上一条消息')
    if (this.optionPending) throw new Rejection('chat-option-changing', '请等待 Freehand 确认配置变更')
  }

  private sent(record: Extract<ChatRecord, { dir: 'out' }>): false | void {
    // Recordings of the CLI behind the bridge can carry the prompt directly on stdin.
    const frame = typeof record.frame === 'string' && record.frame.trim() ? { type: 'prompt', text: record.frame } : record.frame
    const command = Command.safeParse(frame).data
    if (!command) return false
    if (command.type === 'init') {
      this.initialized = true
      this.model = command.model ?? null
      this.observeEffort(command.effort ?? null)
      this.mode = command.permissionMode ?? 'ask'
    } else if (command.type === 'set_options') this.optionPending = true
    else if (command.type === 'cancel') { if (this.turn) this.turn.stopping = true }
    else {
      const ref = record.ref ?? `freehand:${++this.serial}`
      this.turn = { ref, began: record.at, error: null, stopping: false, resumed: this.sessionId !== null, base: this.lastUsage, calls: 0, toolSerial: 0, tools: new Map(), blocks: new Set() }
      const images = record.images ?? []
      this.queue.sent(record.ref)
      this.items.put({ id: `u:${ref}`, kind: 'user', text: command.text, images }, record.at)
      this.messages.push({ role: 'user', text: messageText(command.text, images), eventKey: `chat:${ref}:user`, complete: false })
    }
  }

  private observeEffort(effort: string | null): void {
    this.effort = effort
    if (this.model && effort) {
      const known = this.observedEfforts.get(this.model) ?? new Set<string>()
      known.add(effort)
      this.observedEfforts.set(this.model, known)
    }
  }

  private receive(event: z.infer<typeof Frame>, at: number): void {
    const turn = this.turn
    switch (event.type) {
      case 'ready': this.acknowledged = true; this.sessionId = event.sessionId ?? null; break
      case 'models': this.models = parseFreehandModels(event.output); break
      case 'options': this.model = event.model ?? null; this.observeEffort(event.effort ?? null); this.optionPending = false; break
      case 'session':
        if (turn && (event.id !== this.sessionId || event.resumed === false)) { turn.base = null; this.lastUsage = null }
        if (turn) turn.resumed = event.resumed ?? turn.resumed
        this.sessionId = event.id
        break
      case 'usage_base': if (turn) turn.base = event.usage; break
      case 'model_call':
        if (turn) { this.closeBlocks(turn, at); turn.calls++ }
        break
      case 'text': case 'reasoning':
        if (turn) this.delta(turn, event.type === 'text' ? 'assistant' : 'reasoning', event.delta, at)
        break
      case 'tool_start': case 'tool_output': case 'tool_end':
        if (turn) this.tool(turn, event, at)
        break
      case 'error':
        if (turn) turn.error = event.message
        else if (!this.acknowledged) this.startError = event.message
        else this.items.notice('error', event.message, at)
        break
      case 'result': {
        if (!turn) break
        if (event.model) this.model = event.model
        if (event.effort !== undefined) this.observeEffort(event.effort)
        const state = turnState(event.status, turn.stopping)
        if (state === 'completed' && event.summary && !this.reply(turn)) this.delta(turn, 'assistant', event.summary, at)
        const measured = metering(event.usage, turn, this.model ?? 'unknown')
        this.lastUsage = event.usage ?? null
        this.finish(state, turn.error || event.summary || `Freehand: ${event.status}`, at, measured)
        break
      }
      case 'turn_end':
        if (turn) {
          this.lastUsage = null
          this.finish(turnState(event.status, turn.stopping), turn.error || event.error || 'Freehand 未返回结果', at)
        }
        break
    }
  }

  private delta(turn: Turn, kind: 'assistant' | 'reasoning', text: string, at: number): void {
    if (!text) return
    const id = `${kind}:${turn.ref}:${turn.calls}`
    if (this.items.get(id)) this.items.append(id, text)
    else this.items.put({ id, kind, text, streaming: true }, at)
    turn.blocks.add(id)
  }

  private closeBlocks(turn: Turn, at: number): void {
    for (const id of turn.blocks) {
      const item = this.items.get(id)
      if ((item?.kind === 'assistant' || item?.kind === 'reasoning') && item.streaming) this.items.put({ ...item, streaming: false }, at)
    }
    turn.blocks.clear()
  }

  private reply(turn: Turn): string {
    const item = this.items.get(`assistant:${turn.ref}:${turn.calls}`)
    return item?.kind === 'assistant' ? item.text : ''
  }

  private tool(turn: Turn, event: Extract<z.infer<typeof Frame>, { type: 'tool_start' | 'tool_output' | 'tool_end' }>, at: number): void {
    const pending = turn.tools.get(event.name) ?? []
    if (event.type === 'tool_start') {
      const id = `tool:${turn.ref}:${++turn.toolSerial}`
      pending.push(id)
      turn.tools.set(event.name, pending)
      const args = event.args ?? {}
      const command = typeof args.command === 'string' ? args.command : null
      const title = command?.split('\n')[0] ?? (typeof args.path === 'string' ? args.path : event.name)
      const input = command ?? (Object.keys(args).length ? JSON.stringify(args, null, 2) : null)
      const description = typeof args.description === 'string' ? clip(args.description, 500) : null
      this.items.put({ id, kind: 'tool', name: event.name === 'bash' ? 'commandExecution' : event.name, title: clip(title, 500), description, input: input === null ? null : clip(input), output: null, status: 'running', diffs: [] }, at)
      return
    }
    const id = event.type === 'tool_end' ? pending.shift() : pending[0]
    const item = id ? this.items.get(id) : undefined
    if (item?.kind !== 'tool') return
    if (event.type === 'tool_output') {
      if ((item.output?.length ?? 0) <= 20_000) this.items.put({ ...item, output: clip((item.output ?? '') + event.chunk) }, at)
    } else {
      const exit = event.name === 'bash' ? /\[exit (-?\d+)[,\]]/.exec(event.result)?.[1] : undefined
      const exitCode = exit === undefined ? null : Number(exit)
      const failed = exitCode !== null && exitCode !== 0
      const execution = event.name === 'bash' ? { status: failed ? 'failed' as const : 'completed' as const, exitCode } : undefined
      this.items.put({ ...item, output: event.result ? clip(event.result) : item.output, status: failed ? 'failed' : 'done', ...(execution ? { execution } : {}) }, at)
    }
  }

  private finish(state: ChatTurnState, error: string, at: number, measured: MeteredTurn = {}): void {
    const turn = this.turn
    if (!turn) return
    this.closeBlocks(turn, at)
    this.items.settleTools(state === 'failed' ? 'failed' : 'interrupted', at)
    this.items.put({ id: `turn:${turn.ref}`, kind: 'turn', state, error: state === 'failed' ? error : null, durationMs: at - turn.began, ...measured }, at)
    const reply = this.reply(turn)
    if (reply) this.messages.push({ role: 'assistant', text: reply, eventKey: `chat:${turn.ref}:assistant`, complete: state === 'completed' })
    this.queue.turnEnded(state)
    this.turn = null
  }
}
