import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Brain, Check, ChevronsUpDown, Loader2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { MessagePart, ReasoningEffort } from '@shared/types'
import type { ModelInfo } from '@shared/api'
import { resolveProviderModel } from '@shared/models'
import { PRIMARY_AGENTS, getAgent, DEFAULT_AGENT_ID } from '@shared/agents'
import { buildSystemPrompt, useRoxyStore } from '../lib/store'
import {
  clampReasoningEffort,
  contextBudgetFor,
  DEFAULT_REASONING_EFFORT,
  effectiveContextMax,
  resolveSessionConfig,
  type SessionConfig
} from '@shared/session-config'
import { useMenuAnchor } from '../lib/useMenuAnchor'
import { cn } from '../lib/cn'

/**
 * Close-on-outside-click / Escape for a small popover, plus the geometry that
 * keeps it inside the window.
 *
 * These popovers open upward from the composer footer, which is a left-aligned
 * row inside a centered column — so the further right a control sits, the more
 * of its fixed-width menu hangs off the edge. The app root is `overflow:
 * hidden`, so "hangs off" means "is silently cut". `width` is the menu's width
 * in px and must match the class it renders with.
 */
export function usePopover(
  width: number,
  side: 'top' | 'bottom' = 'top'
): {
  open: boolean
  setOpen: (v: boolean) => void
  ref: React.RefObject<HTMLDivElement>
  anchor: React.CSSProperties
} {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const anchor = useMenuAnchor(ref, open, width, { gap: 8, side })
  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])
  return { open, setOpen, ref, anchor }
}

/**
 * The OPEN SESSION's resolved inference config. Subscribes to the pieces that
 * feed it (`chats`, `activeChatId`, `settings`) so every picker re-renders the
 * moment the session changes or another value is picked - reading it through
 * the store's getter alone would not re-render, since a getter isn't state.
 */
function useSessionConfig(): SessionConfig {
  const chats = useRoxyStore((s) => s.chats)
  const activeChatId = useRoxyStore((s) => s.activeChatId)
  const settings = useRoxyStore((s) => s.settings)
  return useMemo(
    () =>
      resolveSessionConfig(
        chats.find((c) => c.id === activeChatId),
        settings
      ),
    [chats, activeChatId, settings]
  )
}

/** Resolve the open session's model capabilities (reasoning + context window). */
function useActiveModelInfo(): ModelInfo | undefined {
  const providers = useRoxyStore((s) => s.providers)
  const modelCatalog = useRoxyStore((s) => s.modelCatalog)
  const ensureModels = useRoxyStore((s) => s.ensureModels)
  const config = useSessionConfig()
  const activeProvider =
    (config.providerId ? providers.find((p) => p.id === config.providerId) : providers[0]) ?? null
  useEffect(() => {
    if (activeProvider) void ensureModels(activeProvider.id)
  }, [activeProvider, ensureModels])
  if (!activeProvider) return undefined
  const catalog = modelCatalog[activeProvider.id] ?? []
  if (activeProvider.seedId === 'github-copilot') {
    const model = resolveProviderModel(
      activeProvider,
      catalog,
      config.providerId === activeProvider.id ? config.model : null
    )
    return catalog.find((m) => m.id === model)
  }
  if (!config.model) return undefined
  // Only match within the resolved provider, so a session pinned to a model
  // from another provider doesn't borrow its capabilities.
  if (config.providerId && config.providerId !== activeProvider.id) return undefined
  return modelCatalog[activeProvider.id]?.find((m) => m.id === config.model)
}

/**
 * The shared look for every control in the composer's footer row.
 *
 * Deliberately chrome-less. A bordered, filled pill per control turned one row
 * into five boxed objects competing with the caret directly above them — and
 * `bg-surface` on `bg-surface-2` is a 7-point step, just enough to read as a
 * seam without ever looking intentional. These are settings you set once and
 * then glance at, so they get the same grammar as the workstream strip below:
 * bare label, background only on hover.
 *
 * Exported so the model picker (own file, same row) cannot drift from it.
 */
export const triggerClass =
  'press-scale flex items-center gap-1.5 sq sq-md rounded-md px-1.5 py-1 text-xs text-text-muted hover:bg-white/5 hover:text-text'
/**
 * Width and horizontal offset are supplied by `usePopover`'s anchor, not by
 * classes — a fixed `left-0` is exactly what pushes these off the window edge.
 * `flex-col` + `overflow-y-auto` let the `maxHeight` the anchor computes turn a
 * tall list into a scrolling one instead of one that runs off the top.
 */
export const popoverClass =
  'animate-pop-in absolute bottom-full z-50 mb-2 flex flex-col overflow-y-auto sq-frame sq-xl sq-fill-elevated sq-ring edge edge-strong edge-panel rounded-xl border border-border bg-elevated shadow-float origin-bottom-left'
/** The same menu, opening DOWNWARD — for pickers that sit in a side panel. */
const popoverDownClass =
  'animate-pop-in absolute top-full z-50 mt-2 flex flex-col overflow-y-auto sq-frame sq-xl sq-fill-elevated sq-ring edge edge-strong edge-panel rounded-xl border border-border bg-elevated shadow-float origin-top-left'
/** Menu widths in px, matching what each picker renders. */
const POPOVER_W = 288
/** Just wide enough for "Build"/"Plan" + the check, now that blurbs are gone. */
const AGENT_POPOVER_W = 160

interface BotPickerOption<T extends string> {
  value: T
  label: string
  icon?: ReactNode
  description?: string
  meta?: string
}

/** The bot pane uses one field and overlay treatment for all standing choices. */
function BotSettingsPicker<T extends string>({
  label,
  value,
  options,
  outsideRef,
  onChange
}: {
  label: string
  value: T
  options: readonly BotPickerOption<T>[]
  outsideRef: RefObject<HTMLElement>
  onChange: (value: T) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const anchor = useMenuAnchor(rootRef, open, 420, {
    gap: 8,
    side: 'bottom',
    maxHeight: 380,
    fixed: true,
    outsideRef
  })
  const selected = options.find((option) => option.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    const onClick = (event: MouseEvent): void => {
      const target = event.target as Node
      if (!rootRef.current?.contains(target) && !menuRef.current?.contains(target)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onClick)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onClick)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div
      ref={rootRef}
      className="relative w-full"
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.stopPropagation()
          setOpen(false)
        }
      }}
    >
      <button
        type="button"
        className={triggerClass}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        {selected?.icon}
        <span className="truncate">{selected?.label}</span>
        <ChevronsUpDown className="ml-auto h-3 w-3 shrink-0 opacity-60" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            aria-label={label}
            className="animate-pop-in fixed z-[100] flex flex-col overflow-hidden sq-frame sq-xl sq-fill-elevated sq-ring edge edge-strong edge-panel rounded-xl border border-border bg-elevated shadow-float origin-top-left"
            style={anchor}
          >
            <div className="shrink-0 border-b border-border/70 px-3 py-2 text-[11px] font-medium text-text-subtle">
              {label}
            </div>
            <div className="p-1.5">
              {options.map((option) => {
                const isSelected = option.value === value
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      onChange(option.value)
                      setOpen(false)
                    }}
                    className={cn(
                      'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition',
                      isSelected ? 'bg-accent/15' : 'hover:bg-white/5'
                    )}
                  >
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                      {option.icon}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs font-medium text-text">
                        {option.label}
                      </span>
                      {option.description && (
                        <span className="mt-0.5 block text-[11px] leading-4 text-text-subtle">
                          {option.description}
                        </span>
                      )}
                    </span>
                    {option.meta && (
                      <span className="text-[11px] text-text-subtle">{option.meta}</span>
                    )}
                    <Check
                      className={cn(
                        'h-3.5 w-3.5 shrink-0',
                        isSelected ? 'text-accent' : 'opacity-0'
                      )}
                    />
                  </button>
                )
              })}
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}

// ---- Thinking effort ---------------------------------------------------------

const EFFORTS = [
  { value: 'none', labelKey: 'common.none' },
  { value: 'low', labelKey: 'inference.effort.low' },
  { value: 'medium', labelKey: 'inference.effort.medium' },
  { value: 'high', labelKey: 'inference.effort.high' },
  { value: 'xhigh', labelKey: 'inference.effort.xhigh' },
  { value: 'max', labelKey: 'inference.effort.max' }
] as const satisfies readonly { value: ReasoningEffort; labelKey: string }[]

export function ThinkingPicker(): JSX.Element | null {
  const info = useActiveModelInfo()
  const config = useSessionConfig()
  const setReasoningEffort = useRoxyStore((s) => s.setReasoningEffort)
  return <ThinkingPickerView {...{ info, config, setReasoningEffort }} />
}
export function ThinkingPickerView({
  info,
  config,
  setReasoningEffort
}: {
  info?: ModelInfo
  config: SessionConfig
  setReasoningEffort: (level: ReasoningEffort) => void
}): JSX.Element | null {
  const { t } = useTranslation()
  const { open, setOpen, ref, anchor } = usePopover(POPOVER_W)

  if (!info?.reasoning) return null
  // Offer only the rungs this model accepts, when the provider says which.
  // A gateway like roxy.gg reports a per-model ladder, and several models
  // expose just one level - listing Max there would render a choice that 400s.
  const efforts = info.reasoningEfforts
    ? EFFORTS.filter((e) => info.reasoningEfforts!.includes(e.value))
    : EFFORTS.filter((e) => e.value !== 'none')
  if (!efforts.length) return null
  // What the session is SET to may not be what this model will run: a session
  // left on Max that switches to a high-only model sends `high`. Show the level
  // that will actually be used, so the footer never states a comfortable lie.
  const current = clampReasoningEffort(config.reasoningEffort, info.reasoningEfforts)
  const currentKey = efforts.find((e) => e.value === current)?.labelKey
  const currentLabel = currentKey ? t(currentKey) : t('inference.effort.high')
  // "Default" marks the level a session starts on — clamped too, so a model
  // without `high` still marks one row instead of none.
  const defaultEffort = clampReasoningEffort(DEFAULT_REASONING_EFFORT, info.reasoningEfforts)

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={triggerClass}
        title={t('inference.thinkingTitle')}
        aria-label={`${t('inference.thinkingTitle')}: ${currentLabel}`}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        <Brain className="h-3.5 w-3.5 shrink-0 text-accent" />
        <span>{currentLabel}</span>
      </button>
      {open && (
        <div
          className={popoverClass}
          style={anchor}
          role="listbox"
          aria-label={t('inference.thinkingTitle')}
        >
          <div className="shrink-0 border-b border-border px-3 py-2 text-[11px] font-medium text-text-subtle">
            {t('inference.thinkingHeader')}
          </div>
          <div className="py-1">
            {efforts.map((e) => {
              const selected = e.value === current
              return (
                <button
                  key={e.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    void setReasoningEffort(e.value)
                    setOpen(false)
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 px-3 py-1.5 text-left transition',
                    selected ? 'bg-accent/15' : 'hover:bg-white/5'
                  )}
                >
                  <Check
                    className={cn('h-3.5 w-3.5 shrink-0', selected ? 'text-accent' : 'opacity-0')}
                  />
                  <span className="text-xs font-medium text-text">{t(e.labelKey)}</span>
                  <span className="ml-auto text-[11px] text-text-subtle">
                    {e.value === defaultEffort ? t('inference.default') : ''}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="shrink-0 border-t border-border px-3 py-1.5 text-[11px] text-text-subtle">
            {t('inference.thinkingNote')}
          </div>
        </div>
      )}
    </div>
  )
}

// ---- Agent (Build vs Plan) ---------------------------------------------------

/**
 * Primary-agent selector. Switching to Plan makes the next turn read-only: the
 * harness resolves this agent id, layers its `plan.txt` reminder onto the system
 * prompt, and narrows the tool allowlist (no write/edit). Build is the default.
 */
export function AgentPicker({
  side = 'top'
}: {
  side?: 'top' | 'bottom'
} = {}): JSX.Element {
  const activeAgentId = useRoxyStore((s) => s.activeAgentId)
  const setActiveAgent = useRoxyStore((s) => s.setActiveAgent)
  return <AgentPickerView {...{ activeAgentId, setActiveAgent, side }} />
}
export function AgentPickerView({
  activeAgentId,
  setActiveAgent,
  side = 'top'
}: {
  activeAgentId: string
  setActiveAgent: (id: string) => void
  side?: 'top' | 'bottom'
}): JSX.Element {
  const { t } = useTranslation()
  const { open, setOpen, ref, anchor } = usePopover(AGENT_POPOVER_W, side)

  const active = getAgent(activeAgentId) ?? getAgent(DEFAULT_AGENT_ID)!

  return (
    <div
      ref={ref}
      className="relative"
      // Same reason as ModelPicker: this picker also renders inside the bot
      // settings pane, which closes itself on Escape. Dismissing the menu must
      // not take the unsaved form behind it along with it.
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          e.stopPropagation()
          setOpen(false)
        }
      }}
    >
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={triggerClass}
        title={t('inference.agentMode')}
      >
        <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: active.color }} />
        <span>{active.name}</span>
      </button>
      {open && (
        <div className={side === 'bottom' ? popoverDownClass : popoverClass} style={anchor}>
          <div className="p-1">
            {PRIMARY_AGENTS.map((a) => {
              const selected = a.id === active.id
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    void setActiveAgent(a.id)
                    setOpen(false)
                  }}
                  className={cn(
                    'flex w-full items-center gap-2.5 sq sq-lg rounded-lg px-2.5 py-1.5 text-left transition',
                    selected ? 'bg-accent/15' : 'hover:bg-white/5'
                  )}
                  title={a.description}
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: a.color }}
                  />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-text">
                    {a.name}
                  </span>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-accent" />}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

// ---- Context window ----------------------------------------------------------

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${Number((n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0))}M`
  if (n >= 1000) return `${Math.round(n / 1000)}K`
  return String(n)
}

/** Sensible context stops ≤ the model's max, always including the true max. */
function contextOptions(max: number): number[] {
  const stops = [32_000, 64_000, 128_000, 200_000, 400_000, 1_000_000, 2_000_000]
  const opts = stops.filter((s) => s < max)
  opts.push(max)
  return Array.from(new Set(opts))
}

export function ContextPicker(): JSX.Element | null {
  const info = useActiveModelInfo()
  const config = useSessionConfig()
  const setContextLimit = useRoxyStore((s) => s.setContextLimit)
  return <ContextPickerView {...{ info, config, setContextLimit }} />
}
export function ContextPickerView({
  info,
  config,
  setContextLimit
}: {
  info?: ModelInfo
  config: SessionConfig
  setContextLimit: (limit: number) => void
}): JSX.Element | null {
  const { t } = useTranslation()
  const { open, setOpen, ref, anchor } = usePopover(POPOVER_W)

  const max = info ? effectiveContextMax(info) : 0
  if (!max) return null
  const options = info?.contextOptions ?? contextOptions(max)
  const defaultBudget = contextBudgetFor(null, max, info?.defaultContextLimit)
  const current = contextBudgetFor(config.contextLimit, max, info?.defaultContextLimit)

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={triggerClass}
        title={t('inference.contextTitle')}
      >
        <span>{formatTokens(current)}</span>
      </button>
      {open && (
        <div className={popoverClass} style={anchor}>
          <div className="shrink-0 border-b border-border px-3 py-2 text-[11px] font-medium text-text-subtle">
            {t('inference.contextHeader')}
          </div>
          <div className="py-1">
            {options.map((value) => {
              const selected = value === current
              return (
                <button
                  key={value}
                  type="button"
                  onClick={() => {
                    void setContextLimit(value)
                    setOpen(false)
                  }}
                  className={cn(
                    'flex w-full items-center gap-2 px-3 py-1.5 text-left transition',
                    selected ? 'bg-accent/15' : 'hover:bg-white/5'
                  )}
                >
                  <Check
                    className={cn('h-3.5 w-3.5 shrink-0', selected ? 'text-accent' : 'opacity-0')}
                  />
                  <span className="text-xs font-medium text-text">{formatTokens(value)}</span>
                  <span className="ml-auto text-[11px] text-text-subtle">
                    {value === defaultBudget
                      ? t('inference.default')
                      : value === max
                        ? t('inference.contextLonger')
                        : ''}
                  </span>
                </button>
              )
            })}
          </div>
          <div className="shrink-0 border-t border-border px-3 py-1.5 text-[11px] text-text-subtle">
            {t('inference.contextNote')}
          </div>
        </div>
      )}
    </div>
  )
}

// ---- Bot inference fields ----------------------------------------------------

/**
 * Thinking effort + context budget for a BOT, as plain form fields.
 *
 * Model and effort are also available from the bot composer. Both locations
 * edit the same standing chat configuration used by direct and scheduled runs.
 *
 * It still writes through the same session actions: the pane only renders for
 * the bot whose chat is open, so "the active session" IS this bot's chat.
 *
 * `modelPicker` is injected rather than imported: `ModelPicker` takes
 * `triggerClass` from this module, so importing it back would close a cycle.
 */
export function BotInferenceFields({
  modelPicker,
  outsideRef
}: {
  modelPicker: ReactNode
  outsideRef: RefObject<HTMLElement>
}): JSX.Element {
  const { t } = useTranslation()
  const info = useActiveModelInfo()
  const config = useSessionConfig()
  const setReasoningEffort = useRoxyStore((s) => s.setReasoningEffort)
  const setContextLimit = useRoxyStore((s) => s.setContextLimit)
  const activeAgentId = useRoxyStore((s) => s.activeAgentId)
  const setActiveAgent = useRoxyStore((s) => s.setActiveAgent)

  const efforts = info?.reasoning
    ? info.reasoningEfforts
      ? EFFORTS.filter((e) => info.reasoningEfforts!.includes(e.value))
      : EFFORTS.filter((e) => e.value !== 'none')
    : []
  const max = info ? effectiveContextMax(info) : 0
  const activeAgent = getAgent(activeAgentId) ?? getAgent(DEFAULT_AGENT_ID)!
  const defaultEffort = clampReasoningEffort(DEFAULT_REASONING_EFFORT, info?.reasoningEfforts)
  const currentEffort = clampReasoningEffort(config.reasoningEffort, info?.reasoningEfforts)

  const fieldClass = 'flex flex-col gap-1.5 text-xs text-text-muted'
  const selectClass =
    'h-9 w-full rounded-lg border border-border bg-surface-2 px-2 text-sm text-text outline-none focus:border-accent'
  // The trigger controls are sized for the composer's dense footer row; in a
  // labelled column they read as fields, so they get a bordered box each.
  const controlClass =
    'flex h-9 items-center rounded-lg border border-border bg-surface-2 px-1.5 [&>div>button]:w-full [&>div>button]:justify-start'

  return (
    <section className="border-t border-border pt-4">
      <h3 className="mb-3 text-sm font-medium">{t('bots.inference')}</h3>
      <div className="flex flex-col gap-3">
        {/* Model keeps the composer's full picker; mode and effort share the
            same trigger and outside-overlay treatment in this settings pane.

            Plain divs, not <label>s: a label forwards a click anywhere inside
            it to its first labelable descendant, so picking an option can
            re-fire the trigger button and reopen the menu. */}
        <div className={fieldClass}>
          {t('bots.model')}
          <div className={controlClass}>{modelPicker}</div>
        </div>
        <div className={fieldClass}>
          {t('inference.agentMode')}
          <div className={controlClass}>
            <BotSettingsPicker
              label={t('inference.agentMode')}
              value={activeAgent.id}
              outsideRef={outsideRef}
              options={PRIMARY_AGENTS.map((agent) => ({
                value: agent.id,
                label: agent.name,
                description: agent.description,
                icon: (
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ backgroundColor: agent.color }}
                  />
                )
              }))}
              onChange={(agentId) => void setActiveAgent(agentId)}
            />
          </div>
        </div>
        {efforts.length > 0 && (
          <div className={fieldClass}>
            {t('inference.thinkingTitle')}
            <div className={controlClass}>
              <BotSettingsPicker
                label={t('inference.thinkingTitle')}
                value={currentEffort}
                outsideRef={outsideRef}
                options={efforts.map((effort) => ({
                  value: effort.value,
                  label: t(effort.labelKey),
                  meta: effort.value === defaultEffort ? t('inference.default') : undefined,
                  icon: <Brain className="h-3.5 w-3.5 shrink-0 text-accent" />
                }))}
                onChange={(effort) => void setReasoningEffort(effort)}
              />
            </div>
          </div>
        )}
        {max > 0 && (
          <label className={fieldClass}>
            {t('inference.contextTitle')}
            <select
              className={selectClass}
              value={contextBudgetFor(config.contextLimit, max, info?.defaultContextLimit)}
              onChange={(e) => void setContextLimit(Number(e.target.value))}
            >
              {(info?.contextOptions ?? contextOptions(max)).map((value) => (
                <option key={value} value={value}>
                  {formatTokens(value)}
                </option>
              ))}
            </select>
          </label>
        )}
        <p className="text-[11px] text-text-subtle">{t('bots.inferenceHint')}</p>
      </div>
    </section>
  )
}

// ---- Context usage meter -----------------------------------------------------

interface Category {
  label: string
  tokens: number
}

/**
 * VS Code-style context meter: a slim used/total bar that, on hover, opens a
 * categorized breakdown (system instructions, tool definitions, messages, tool
 * results, other) with a reserved-for-response segment + a Compact button.
 */
export function ContextMeter(): JSX.Element {
  const info = useActiveModelInfo()
  const config = useSessionConfig()
  const messages = useRoxyStore((s) => s.messages)
  const activeChatId = useRoxyStore((s) => s.activeChatId)
  const streaming = useRoxyStore((s) =>
    s.activeChatId ? s.streamingChats[s.activeChatId] : undefined
  )
  const chats = useRoxyStore((s) => s.chats)
  const activeAgentId = useRoxyStore((s) => s.activeAgentId)
  const projectInstructions = useRoxyStore((s) => s.projectInstructions)
  const ensureProjectInstructions = useRoxyStore((s) => s.ensureProjectInstructions)
  const compactConversation = useRoxyStore((s) => s.compactConversation)
  const compacting = useRoxyStore((s) => (activeChatId ? !!s.compactingChats[activeChatId] : false))
  const chat = chats.find((c) => c.id === activeChatId)
  // Load the workspace's instruction files so systemTokens counts them; the
  // subscription above re-renders the meter once they resolve.
  useEffect(() => {
    if (chat?.workspacePath) void ensureProjectInstructions(chat.workspacePath)
  }, [chat?.workspacePath, ensureProjectInstructions])
  const since = chat?.contextSummaryAt ?? 0
  // Count only what actually goes to the model: turns after the compaction point.
  const counted = messages.filter((m) => m.createdAt > since)

  let messagesTokens = 0
  let toolTokens = 0
  let otherTokens = 0
  const countPart = (p: MessagePart): void => {
    if (p.type === 'text' || p.type === 'reasoning') messagesTokens += Math.ceil(p.text.length / 4)
    else if (p.type === 'tool') toolTokens += Math.ceil((p.output?.length ?? 0) / 4)
    else if (p.type === 'image') otherTokens += 800
  }
  for (const m of counted) for (const p of m.parts) countPart(p)
  // Fold in the in-flight assistant turn so the meter fills live as the agent's
  // text, reasoning, and tool results stream in — not only after the turn ends.
  if (streaming) for (const p of streaming) countPart(p)
  // Recomputes when the workspace's instructions resolve (projectInstructions dep),
  // so the meter reflects AGENTS.md/CLAUDE.md size once loaded.
  const systemTokens = useMemo(
    () => Math.ceil(buildSystemPrompt(chat, info?.id, activeAgentId).length / 4),
    [chat, info?.id, activeAgentId, projectInstructions]
  )
  const toolDefsTokens = chat?.workspacePath ? 1100 : 0
  return (
    <ContextMeterView
      {...{
        info,
        config,
        messagesTokens,
        toolTokens,
        otherTokens,
        systemTokens,
        toolDefsTokens,
        compactConversation,
        compacting
      }}
      empty={!counted.length}
    />
  )
}

export function ContextMeterView({
  info,
  config,
  messagesTokens,
  toolTokens,
  otherTokens,
  systemTokens,
  toolDefsTokens,
  compactConversation,
  compacting,
  empty
}: {
  info?: ModelInfo
  config: SessionConfig
  messagesTokens: number
  toolTokens: number
  otherTokens: number
  systemTokens: number
  toolDefsTokens: number
  compactConversation: () => void
  compacting: boolean
  empty: boolean
}): JSX.Element {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const anchor = useMenuAnchor(ref, open, POPOVER_W)
  const used = messagesTokens + toolTokens + otherTokens + systemTokens + toolDefsTokens

  const modelCtx = info ? effectiveContextMax(info) : undefined
  const total = modelCtx
    ? contextBudgetFor(config.contextLimit, modelCtx, info?.defaultContextLimit)
    : null
  const reserve = total ? Math.min(info?.outputLimit ?? 4096, Math.round(total * 0.25)) : 0
  const pct = total ? Math.min(100, Math.round((used / total) * 100)) : 0
  const reservePct = total ? Math.min(100 - pct, Math.round((reserve / total) * 100)) : 0
  // Parameter renamed off `t`: this scope now has the translator.
  const fmtShare = (n: number): string =>
    total ? `${((n / total) * 100).toFixed(1)}%` : formatTokens(n)

  const groups: { id: string; group: string; items: (Category & { id: string })[] }[] = [
    {
      id: 'system',
      group: t('inference.groupSystem'),
      items: [
        {
          id: 'systemInstructions',
          label: t('inference.itemSystemInstructions'),
          tokens: systemTokens
        },
        ...(toolDefsTokens
          ? [{ id: 'toolDefs', label: t('inference.itemToolDefinitions'), tokens: toolDefsTokens }]
          : [])
      ]
    },
    {
      id: 'userContext',
      group: t('inference.groupUserContext'),
      items: [
        { id: 'messages', label: t('inference.itemMessages'), tokens: messagesTokens },
        ...(toolTokens
          ? [{ id: 'toolResults', label: t('inference.itemToolResults'), tokens: toolTokens }]
          : [])
      ]
    },
    ...(otherTokens
      ? [
          {
            id: 'uncategorized',
            group: t('inference.groupUncategorized'),
            items: [{ id: 'other', label: t('inference.itemOther'), tokens: otherTokens }]
          }
        ]
      : [])
  ]

  const hatch =
    'repeating-linear-gradient(45deg, transparent, transparent 2px, rgba(255,255,255,0.16) 2px, rgba(255,255,255,0.16) 4px)'

  return (
    <div
      ref={ref}
      className="relative"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      {open && (
        <div className="absolute bottom-full z-50 flex flex-col pb-1.5" style={anchor}>
          <div className="animate-pop-in min-h-0 origin-bottom-left overflow-y-auto sq-frame sq-xl sq-fill-elevated sq-ring edge edge-strong edge-panel rounded-xl border border-border bg-elevated p-3 shadow-float">
            <div className="mb-1.5 text-xs font-medium text-text">{t('inference.meterTitle')}</div>
            <div className="mb-1 flex items-baseline justify-between text-[11px] text-text-subtle">
              <span className="tabular-nums">
                {total
                  ? t('inference.meterTokensOf', {
                      used: formatTokens(used),
                      total: formatTokens(total)
                    })
                  : t('inference.meterTokens', { used: formatTokens(used) })}
              </span>
              {total ? <span className="tabular-nums">{pct}%</span> : null}
            </div>
            <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
              <span
                className={cn('h-full', pct >= 90 ? 'bg-danger' : 'bg-accent')}
                style={{ width: `${pct}%` }}
              />
              <span
                className="h-full bg-accent/30"
                style={{ width: `${reservePct}%`, backgroundImage: hatch }}
              />
            </div>
            {reserve > 0 && (
              <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-text-subtle">
                <span
                  className="h-2.5 w-2.5 sq sq-sm rounded-sm bg-accent/30"
                  style={{ backgroundImage: hatch }}
                />
                {t('inference.reservedForResponse')}
              </div>
            )}

            {groups.map((g) => (
              <div key={g.id} className="mt-2.5">
                <div className="mb-0.5 text-[11px] font-medium text-text-muted">{g.group}</div>
                {g.items.map((it) => (
                  <div
                    key={it.id}
                    className="flex items-center justify-between py-0.5 text-[11px] text-text-subtle"
                  >
                    <span>{it.label}</span>
                    <span className="tabular-nums">{fmtShare(it.tokens)}</span>
                  </div>
                ))}
              </div>
            ))}

            {total && pct >= 75 && (
              <div className="mt-2 text-[11px] text-danger/90">{t('inference.qualityWarning')}</div>
            )}

            <button
              type="button"
              onClick={() => void compactConversation()}
              disabled={compacting || empty}
              className="press-scale mt-2.5 flex w-full items-center justify-center gap-1.5 sq sq-lg sq-ring rounded-lg border border-border bg-surface-2 px-3 py-1.5 text-xs text-text hover:border-border-strong hover:bg-elevated disabled:opacity-40"
            >
              {compacting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> {t('inference.compacting')}
                </>
              ) : (
                t('inference.compact')
              )}
            </button>
          </div>
        </div>
      )}

      <div className="flex items-center gap-1.5 sq sq-md rounded-md px-1.5 py-1 text-xs text-text-muted transition-colors hover:bg-white/5 hover:text-text">
        {total ? (
          <>
            <span className="h-1 w-8 overflow-hidden rounded-full bg-white/10">
              <span
                className={cn(
                  'block h-full rounded-full',
                  pct >= 90 ? 'bg-danger' : 'bg-accent/70'
                )}
                style={{ width: `${pct}%` }}
              />
            </span>
            <span className="tabular-nums">{pct}%</span>
          </>
        ) : (
          <span className="tabular-nums">{formatTokens(used)}</span>
        )}
      </div>
    </div>
  )
}
