import { randomUUID } from 'node:crypto'
import { type Context, type Exporter, Logger, LoggerLevel, type Message } from 'cordis'
import { lifecycleMessage } from '@auto-mas/plugin-sdk/server/lifecycle-logs'
import { cleanText, maskText, safeArguments } from '@auto-mas/plugin-sdk/server/logging'
import type { Input } from '@auto-mas/plugin-sdk/server/ui'

type LogEntry = { id: number; time: string; level: Message['type']; source: string; text: string; ansiText?: string }
const limit = 3_000
const ansiLimit = limit * 4
const levels = new Set(['debug', 'info', 'warn', 'error'])
const sgr = /((?:\u001b\[|\u009b)[0-9;:]*m)/gu

/** Trims around the text while keeping the color codes. */
function trimAnsi(value: string) {
  const parts = value.split(sgr)
  for (let index = 0; index < parts.length; index += 2) {
    parts[index] = parts[index].trimStart()
    if (parts[index]) break
  }
  for (let index = parts.length - 1; index >= 0; index -= 2) {
    parts[index] = parts[index].trimEnd()
    if (parts[index]) break
  }
  return parts.join('')
}

export class SystemLogs implements Exporter {
  readonly colors = false as const
  readonly maxLength = limit
  readonly levels = { default: LoggerLevel.DEBUG }
  readonly formatters = { o: String, O: String }
  private readonly ansiFormatter: Exporter = {
    colors: 2, maxLength: ansiLimit, formatters: this.formatters, export: message => this.export(message),
  }
  private readonly entries: LogEntry[] = []
  private readonly capacity: number
  private readonly changed: () => void
  private readonly instance = randomUUID()
  private cursor = 0
  private discarded = 0

  constructor(changed: () => void, capacity = 1_000) {
    this.changed = changed
    this.capacity = capacity
  }

  attach(ctx: Context) {
    ctx.logger.exporter(this)
    for (const message of ctx.logger.buffer) this.record(message)
  }

  export(message: Message) {
    if (this.record(message)) this.changed()
  }

  read(input: Input) {
    const after = typeof input.after === 'number' && Number.isSafeInteger(input.after) && input.after >= 0 ? input.after : undefined
    const reset = after !== undefined && (after < this.discarded || after > this.cursor || (input.instance !== undefined && input.instance !== this.instance))
    const level = typeof input.level === 'string' && levels.has(input.level) ? input.level : undefined
    const search = typeof input.search === 'string' ? input.search.trim().slice(0, 200).toLowerCase() : ''
    const entries = this.entries.filter(entry =>
      (after === undefined || reset || after < entry.id) && (!level || entry.level === level) &&
      (!search || entry.source.toLowerCase().includes(search) || entry.text.toLowerCase().includes(search)))
    return { entries, cursor: this.cursor, reset, instance: this.instance }
  }

  private record(raw: Message) {
    if (!Number.isSafeInteger(raw.sn) || raw.sn <= this.cursor || !levels.has(raw.type)) return false
    const message = lifecycleMessage(raw)
    if (!message) return false
    try {
      const text = maskText(Logger.format(this, { ...message, args: safeArguments(message.args) })).trim().slice(0, limit)
      if (!text) return false
      const source = maskText(cleanText(message.name.slice(0, 100))).replace(/\s+/g, ' ').trim() || 'cordis'
      const entry: LogEntry = { id: message.sn, time: new Date(message.ts).toISOString(), source, level: message.type, text }
      const ansiText = trimAnsi(cleanText(Logger.format(this.ansiFormatter, { ...message, args: safeArguments(message.args, { colors: true }) }), true))
      // Color is only included when its visible content matches the redacted text.
      if (ansiText !== text && ansiText.length <= ansiLimit && cleanText(ansiText) === text) entry.ansiText = ansiText
      this.entries.push(entry)
      this.cursor = entry.id
      if (this.entries.length > this.capacity) this.discarded = this.entries.shift()!.id
      return true
    } catch {
      // Exporters must not propagate malformed records back to the logging plugin.
      return false
    }
  }
}
