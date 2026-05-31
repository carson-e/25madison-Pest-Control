import { useEffect, useMemo, useState } from 'react'

type QueueKey = 'handle_now' | 'today' | 'can_wait' | 'at_risk_followups' | 'backlog'
type WorkstreamTab = 'existing_clients' | 'new_clients' | 'bills' | 'spam'

type SortKey = 'priority_desc' | 'priority_asc' | 'newest' | 'oldest'

type QueueSummary = {
  queue: QueueKey
  label: string
  count: number
}

type DraftStatus = 'draft_ready' | 'sent_simulated'

type ScoreFactor = {
  factor: string
  points: number
  detail: string
}

type EmailItem = CommandCenterSnapshot['emails'][number]

type ClientWorkItem = {
  id: string
  from_name: string
  from_email: string
  queue: QueueKey
  urgency_level: 'high' | 'medium' | 'low'
  client_priority_score: number
  followup_risk: 'low' | 'medium' | 'high'
  at_risk_overdue: boolean
  focus_email: EmailItem
  latest_email: EmailItem
  intents: string[]
  relationship_signal: string
  email_count: number
  emails: EmailItem[]
}

type ReplyDraft = {
  subject: string
  body: string
  generatedAt: string
  sentAt?: string
  status: DraftStatus
}

type CommandCenterSnapshot = {
  generated_at: string
  summary_metrics: {
    total_emails: number
    emergency_count: number
    quote_request_count: number
    spam_count: number
    avg_priority_score: number
  }
  queues: QueueSummary[]
  followups: Array<{
    email_id: string
    hours_overdue: number
    reason: string
  }>
  emails: Array<{
    id: string
    from_name: string
    from_email: string
    subject: string
    body: string
    received_at: string
    intent_label: string
    intent_display?: string
    urgency_level: 'high' | 'medium' | 'low'
    priority_score: number
    queue: QueueKey
    legacy_queue: QueueKey
    policy_decision: string
    followup_risk: 'low' | 'medium' | 'high'
    intent_confidence: number
    score_factors: ScoreFactor[]
    thread_signals: {
      thread_depth: number
      followup_phrase_hits: string[]
      dissatisfaction_phrase_hits: string[]
      explicit_unanswered: boolean
      repeat_followup: boolean
      prior_appointment_signal: boolean
      ordinal_followup_count: number
    }
    sla_due_at: string
    quote_band: {
      service: string | null
      min_usd: number | null
      max_usd: number | null
    }
    client_status: 'existing_client' | 'former_client' | 'new_prospect'
    request_type: 'existing_client_request' | 'new_proposal' | 'other'
    prospect_fit_score: number
    is_ap: boolean
    ap_type: string | null
    amount_due: number | null
    days_overdue: number | null
    due_date: string | null
    ap_urgency: 'overdue' | 'past_due' | 'due_soon' | 'current' | null
    human_review_required: boolean
    vip_tier: string
    blocklist_flag: boolean
    relationship_signal: string
    next_best_action: string
  }>
}

const FALLBACK: CommandCenterSnapshot = {
  generated_at: new Date().toISOString(),
  summary_metrics: {
    total_emails: 0,
    emergency_count: 0,
    quote_request_count: 0,
    spam_count: 0,
    avg_priority_score: 0,
  },
  queues: [
    { queue: 'handle_now', label: 'Handle Now', count: 0 },
    { queue: 'today', label: 'Today', count: 0 },
    { queue: 'can_wait', label: 'Can Wait', count: 0 },
    { queue: 'at_risk_followups', label: 'At-Risk Follow-ups', count: 0 },
  ],
  followups: [],
  emails: [],
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatDateOnly(value: string): string {
  return new Date(value).toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
  })
}


function toQueueLabel(queue: QueueKey): string {
  return {
    handle_now: 'Handle Now',
    today: 'Today',
    can_wait: 'Can Wait',
    at_risk_followups: 'At-Risk',
    backlog: 'Backlog',
  }[queue]
}

function toFriendlyLabel(value: string): string {
  return value
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

function explainScore(email: CommandCenterSnapshot['emails'][number]): string[] {
  const notes = email.score_factors.map((factor) => {
    const sign = factor.points > 0 ? '+' : ''
    return `${sign}${factor.points}: ${factor.detail}`
  })

  if (email.legacy_queue !== email.queue) {
    notes.unshift(
      `Queue override: ${toQueueLabel(email.legacy_queue)} → ${toQueueLabel(email.queue)} (${toFriendlyLabel(email.policy_decision)})`,
    )
  } else {
    notes.unshift(`Queue decision: ${toFriendlyLabel(email.policy_decision)}`)
  }

  notes.push(`Intent confidence: ${Math.round(email.intent_confidence * 100)}%`)
  notes.push(`Final priority score: ${email.priority_score} / 100`)
  return notes
}

function queueRank(queue: QueueKey): number {
  return {
    backlog: 0,
    can_wait: 1,
    at_risk_followups: 1,
    today: 2,
    handle_now: 3,
  }[queue]
}

function higherQueue(left: QueueKey, right: QueueKey): QueueKey {
  return queueRank(left) >= queueRank(right) ? left : right
}

function riskRank(risk: 'low' | 'medium' | 'high'): number {
  return { low: 0, medium: 1, high: 2 }[risk]
}

function higherRisk(left: 'low' | 'medium' | 'high', right: 'low' | 'medium' | 'high'): 'low' | 'medium' | 'high' {
  return riskRank(left) >= riskRank(right) ? left : right
}

// Domains that are always low-value vendor noise, never jobs.
// Mirror of VENDOR_DOMAINS in generate_command_center.py — keep in sync.
const VENDOR_DOMAINS = new Set([
  'allstate.com', 'statefarm.com', 'progressive.com', 'libertymutual.com',
  'nationwide.com', 'travelers.com', 'chubb.com', 'hiscox.com',
  'simply-business.com', 'nextinsurance.com', 'yellowpages.com', 'yelp.com',
  'angi.com', 'homeadvisor.com', 'thumbtack.com', 'quickbooks.com',
  'intuit.com', 'gusto.com', 'adp.com', 'paychex.com',
  'pestroutes.com', 'fieldroutes.com', 'servicetitan.com', 'jobber.com', 'housecall.pro',
])

const VENDOR_NAME_PATTERNS = [
  'insurance', 'allstate', 'state farm', 'progressive', 'liberty mutual',
  'supply co', 'supplies', 'equipment', 'distributor', 'wholesale',
  'yellow pages', 'home advisor', 'thumbtack', 'quickbooks', 'payroll',
]

function isSpamLikeEmail(email: CommandCenterSnapshot['emails'][number]): boolean {
  if (email.is_ap) return false  // bills get their own tab
  if (email.intent_label === 'spam' || email.intent_label === 'vendor') return true

  // Domain / name hard-override — catches mis-classified vendor emails
  const domain = email.from_email.toLowerCase().split('@')[1] ?? ''
  if (VENDOR_DOMAINS.has(domain)) return true
  const nameLower = email.from_name.toLowerCase()
  if (VENDOR_NAME_PATTERNS.some((p) => nameLower.includes(p))) return true

  const text = `${email.subject} ${email.body} ${email.from_email}`.toLowerCase()
  const spamSignals = [
    'invoice',
    'net 30',
    'yellowpages',
    'processing fees',
    'crm',
    'leads',
    'trial',
    'directory listing',
    'ad spend',
  ]
  return spamSignals.some((signal) => text.includes(signal))
}

function buildGreeting(name: string): string {
  const cleaned = name.trim()
  if (!cleaned) return 'Hi there,'
  if (cleaned.toLowerCase().includes('family')) return `Hi ${cleaned},`
  const first = cleaned.split(/[\s(]/)[0]
  return `Hi ${first},`
}

function formatQuote(email: CommandCenterSnapshot['emails'][number]): string | null {
  if (email.quote_band.min_usd === null || email.quote_band.max_usd === null) {
    return null
  }
  return `$${email.quote_band.min_usd.toLocaleString()}–$${email.quote_band.max_usd.toLocaleString()}`
}

function getEmailBody(email: CommandCenterSnapshot['emails'][number]): string {
  const body = email.body?.trim()
  if (body) {
    return body
  }
  return 'Original message body is missing in the current snapshot. Run `python3 processor/generate_command_center.py` to refresh data.'
}

function generateReplyDraft(email: CommandCenterSnapshot['emails'][number]): ReplyDraft {
  const greeting = buildGreeting(email.from_name)
  const quote = formatQuote(email)

  let bodyLines = [greeting, '']

  if (email.intent_label === 'emergency') {
    bodyLines.push(
      'Thanks for reaching out — I saw your message and understand this is urgent.',
      'I can help you get this handled as quickly as possible.',
    )
  } else if (email.intent_label === 'commercial_followup') {
    bodyLines.push(
      'Thanks for reaching out. I reviewed your note and this looks like a priority commercial issue.',
      'I want to make sure we get you a fast next step and the right documentation if needed.',
    )
  } else if (email.intent_label === 'quote_request') {
    bodyLines.push(
      'Thanks for reaching out and for the details.',
      'Based on what you shared, here is a preliminary estimate and next step.',
    )
  } else if (email.intent_label === 'community_message') {
    bodyLines.push(
      'Thank you for the kind note and for reaching out.',
      'I really appreciate it.',
    )
  } else {
    bodyLines.push('Thanks for reaching out to Possum Patrol.')
  }

  if (quote) {
    bodyLines.push('', `Typical pricing for this kind of job is usually in the ${quote} range.`)
  }

  if (email.human_review_required) {
    bodyLines.push(
      '',
      'Before I lock in pricing, I need a little more info and may ask for photos so I can confirm the safest next step.'
    )
  }

  bodyLines.push('', email.next_best_action + '.')
  bodyLines.push('If it helps, you can reply here with any extra details or photos and I’ll follow up from there.')
  bodyLines.push('', 'Thanks,', 'Skye', 'Possum Patrol')

  return {
    subject: email.subject.toLowerCase().startsWith('re:') ? email.subject : `Re: ${email.subject}`,
    body: bodyLines.join('\n'),
    generatedAt: new Date().toISOString(),
    status: 'draft_ready',
  }
}

export default function App() {
  const [snapshot, setSnapshot] = useState<CommandCenterSnapshot>(FALLBACK)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [lastFetchedAt, setLastFetchedAt] = useState<string | null>(null)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [regenerating, setRegenerating] = useState(false)
  const [searchTerm, setSearchTerm] = useState('')
  const [activeTab, setActiveTab] = useState<WorkstreamTab>('existing_clients')
  const [queueFilter, setQueueFilter] = useState<QueueKey | 'all'>('all')
  const [intentFilter, setIntentFilter] = useState<string>('all')
  const [sortBy, setSortBy] = useState<SortKey>('priority_desc')
  const [selectedClientId, setSelectedClientId] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, ReplyDraft>>({})
  const [draftModalEmailId, setDraftModalEmailId] = useState<string | null>(null)
  const [originalModalEmailId, setOriginalModalEmailId] = useState<string | null>(null)
  const [completedIds, setCompletedIds] = useState<Set<string>>(new Set())
  const [dismissedBillIds, setDismissedBillIds] = useState<Set<string>>(new Set())

  async function triggerAndLoad() {
    setRegenerating(true)
    try {
      await fetch('/api/trigger')
    } catch {
      // trigger server not running — fall through to fetch existing snapshot
    } finally {
      setRegenerating(false)
    }
    await loadSnapshot()
  }

  async function loadSnapshot() {
    setLoading(true)
    setError(null)
    try {
      const response = await fetch(`/command_center.json?t=${Date.now()}`)
      if (!response.ok) throw new Error(`Snapshot fetch failed: ${response.status}`)
      const data = (await response.json()) as CommandCenterSnapshot
      setSnapshot(data)
      setSelectedClientId((existing) => existing ?? null)
      setLastFetchedAt(new Date().toISOString())
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Unknown error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void loadSnapshot() }, [])

  useEffect(() => {
    if (!autoRefresh) return
    const timer = window.setInterval(() => { void loadSnapshot() }, 20000)
    return () => window.clearInterval(timer)
  }, [autoRefresh])

  useEffect(() => {
    setQueueFilter('all')
    setIntentFilter('all')
    setSelectedClientId(null)
  }, [activeTab])

  const segmentedEmails = useMemo(() => {
    const bills = snapshot.emails.filter((email) => email.is_ap)
    const billIds = new Set(bills.map((e) => e.id))
    const spam = snapshot.emails.filter((email) => !billIds.has(email.id) && isSpamLikeEmail(email))
    const spamIds = new Set(spam.map((e) => e.id))
    const actionable = snapshot.emails.filter((email) => !billIds.has(email.id) && !spamIds.has(email.id))
    const existing_clients = actionable.filter((email) => email.client_status === 'existing_client' || email.client_status === 'former_client')
    const new_clients = actionable.filter((email) => email.client_status === 'new_prospect')
    return { existing_clients, new_clients, bills, spam }
  }, [snapshot.emails])

  const activeEmails = activeTab === 'existing_clients'
    ? segmentedEmails.existing_clients
    : activeTab === 'new_clients'
      ? segmentedEmails.new_clients
      : activeTab === 'bills'
        ? segmentedEmails.bills
        : segmentedEmails.spam

  const apItems = useMemo(() => {
    return [...segmentedEmails.bills].sort((a, b) => {
      const urgencyRank = { overdue: 3, past_due: 2, due_soon: 1, current: 0 }
      const aRank = urgencyRank[a.ap_urgency ?? 'current'] ?? 0
      const bRank = urgencyRank[b.ap_urgency ?? 'current'] ?? 0
      if (bRank !== aRank) return bRank - aRank

      const aDue = a.due_date ? new Date(a.due_date).getTime() : Number.POSITIVE_INFINITY
      const bDue = b.due_date ? new Date(b.due_date).getTime() : Number.POSITIVE_INFINITY
      if (aDue !== bDue) return aDue - bDue

      return (b.days_overdue ?? -1) - (a.days_overdue ?? -1)
    })
  }, [segmentedEmails.bills])

  const spamItems = useMemo(() => {
    const q = searchTerm.trim().toLowerCase()
    return [...segmentedEmails.spam]
      .filter((email) => {
        if (q.length === 0) return true
        return (
          email.from_name.toLowerCase().includes(q) ||
          email.from_email.toLowerCase().includes(q) ||
          email.subject.toLowerCase().includes(q) ||
          email.body.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => {
        if (b.priority_score !== a.priority_score) return b.priority_score - a.priority_score
        return new Date(b.received_at).getTime() - new Date(a.received_at).getTime()
      })
  }, [segmentedEmails.spam, searchTerm])

  const followupIds = useMemo(
    () => new Set(snapshot.followups.map((f) => f.email_id).filter((id) => segmentedEmails.existing_clients.some((email) => email.id === id))),
    [snapshot.followups, segmentedEmails.existing_clients],
  )

  const visibleFollowups = useMemo(
    () => snapshot.followups.filter((f) => followupIds.has(f.email_id)),
    [snapshot.followups, followupIds],
  )

  const clientItems = useMemo(() => {
    const grouped = new Map<string, ClientWorkItem>()

    for (const email of activeEmails) {
      const clientId = email.from_email || `${email.from_name.toLowerCase().trim()}::${email.id}`
      const existing = grouped.get(clientId)

      if (!existing) {
        grouped.set(clientId, {
          id: clientId,
          from_name: email.from_name,
          from_email: email.from_email,
          queue: email.queue,
          urgency_level: email.urgency_level,
          client_priority_score: email.priority_score,
          followup_risk: email.followup_risk,
          at_risk_overdue: followupIds.has(email.id),
          focus_email: email,
          latest_email: email,
          intents: [email.intent_label],
          relationship_signal: email.relationship_signal,
          email_count: 1,
          emails: [email],
        })
        continue
      }

      existing.emails.push(email)
      existing.email_count += 1
      existing.queue = higherQueue(existing.queue, email.queue)
      existing.followup_risk = higherRisk(existing.followup_risk, email.followup_risk)
      existing.at_risk_overdue = existing.at_risk_overdue || followupIds.has(email.id)
      existing.intents = Array.from(new Set([...existing.intents, email.intent_label]))

      if (
        email.priority_score > existing.focus_email.priority_score ||
        (email.priority_score === existing.focus_email.priority_score &&
          new Date(email.received_at).getTime() > new Date(existing.focus_email.received_at).getTime())
      ) {
        existing.focus_email = email
      }

      if (new Date(email.received_at).getTime() > new Date(existing.latest_email.received_at).getTime()) {
        existing.latest_email = email
      }
    }

    return Array.from(grouped.values())
      .map((client) => {
        const recoveryBoost = activeTab === 'existing_clients' && client.email_count >= 2 ? 4 : 0
        const riskBoost = activeTab === 'existing_clients' || activeTab === 'new_clients' ? (client.followup_risk === 'high' ? 8 : client.followup_risk === 'medium' ? 3 : 0) : 0
        const overdueBoost = (activeTab === 'existing_clients' || activeTab === 'new_clients') && client.at_risk_overdue ? 8 : 0
        const clientPriority = Math.min(100, client.focus_email.priority_score + recoveryBoost + riskBoost + overdueBoost)
        const emails = [...client.emails].sort(
          (a, b) => new Date(b.received_at).getTime() - new Date(a.received_at).getTime(),
        )

        return {
          ...client,
          client_priority_score: clientPriority,
          urgency_level: clientPriority >= 80 ? 'high' : clientPriority >= 60 ? 'medium' : 'low',
          emails,
        }
      })
      .sort((a, b) => {
        if (b.client_priority_score !== a.client_priority_score) {
          return b.client_priority_score - a.client_priority_score
        }
        return new Date(b.latest_email.received_at).getTime() - new Date(a.latest_email.received_at).getTime()
      })
  }, [activeEmails, followupIds, activeTab])

  const intentOptions = useMemo(() => {
    const unique = new Set(clientItems.flatMap((client) => client.intents))
    return ['all', ...Array.from(unique).sort()]
  }, [clientItems])

  const filteredClients = useMemo(() => {
    const q = searchTerm.trim().toLowerCase()
    const working = clientItems.filter((client) => {
      const searchMatch =
        q.length === 0 ||
        client.from_name.toLowerCase().includes(q) ||
        client.from_email.toLowerCase().includes(q) ||
        client.emails.some((email) => email.subject.toLowerCase().includes(q))
      const queueMatch =
        queueFilter === 'all'
          ? true
          : queueFilter === 'at_risk_followups'
            ? client.at_risk_overdue
            : client.queue === queueFilter
      const intentMatch = intentFilter === 'all' || client.intents.includes(intentFilter)
      return searchMatch && queueMatch && intentMatch
    })

    working.sort((a, b) => {
      switch (sortBy) {
        case 'priority_asc': return a.client_priority_score - b.client_priority_score
        case 'newest': return new Date(b.latest_email.received_at).getTime() - new Date(a.latest_email.received_at).getTime()
        case 'oldest': return new Date(a.latest_email.received_at).getTime() - new Date(b.latest_email.received_at).getTime()
        default: return b.client_priority_score - a.client_priority_score
      }
    })

    return working.filter((c) => !completedIds.has(c.id))
  }, [clientItems, searchTerm, queueFilter, intentFilter, sortBy, completedIds])

  useEffect(() => {
    if (filteredClients.length === 0) { setSelectedClientId(null); return }
    if (!selectedClientId || !filteredClients.some((client) => client.id === selectedClientId)) {
      setSelectedClientId(filteredClients[0].id)
    }
  }, [filteredClients, selectedClientId])

  function handleCompleteJob(clientId: string) {
    const idx = filteredClients.findIndex((c) => c.id === clientId)
    const next = filteredClients[idx + 1] ?? filteredClients[idx - 1] ?? null
    setCompletedIds((prev) => new Set([...prev, clientId]))
    setSelectedClientId(next?.id ?? null)
  }

  const selectedClient = useMemo(
    () => filteredClients.find((client) => client.id === selectedClientId) ?? null,
    [filteredClients, selectedClientId],
  )

  const selectedEmail = selectedClient?.focus_email ?? null

  const queueCards = useMemo(() => {
    const byQueue: Record<QueueKey, number> = {
      handle_now: 0,
      today: 0,
      can_wait: 0,
      at_risk_followups: 0,
      backlog: 0,
    }

    for (const client of clientItems) {
      byQueue[client.queue] += 1
      if (client.at_risk_overdue) {
        byQueue.at_risk_followups += 1
      }
    }

    return [
      { queue: 'handle_now' as QueueKey, label: 'Handle Now', count: byQueue.handle_now },
      { queue: 'today' as QueueKey, label: 'Today', count: byQueue.today },
      { queue: 'can_wait' as QueueKey, label: 'Can Wait', count: byQueue.can_wait },
      { queue: 'at_risk_followups' as QueueKey, label: 'At-Risk Follow-ups', count: byQueue.at_risk_followups },
    ]
  }, [clientItems])

  const blocklistedClients = useMemo(
    () => (activeTab === 'existing_clients' || activeTab === 'new_clients'
      ? clientItems.filter((c) => c.emails.some((e) => e.blocklist_flag))
      : []),
    [activeTab, clientItems],
  )

  const selectedDraft = selectedEmail ? drafts[selectedEmail.id] ?? null : null
  const draftModalEmail = useMemo(
    () => snapshot.emails.find((email) => email.id === draftModalEmailId) ?? null,
    [snapshot.emails, draftModalEmailId],
  )
  const draftModalDraft = draftModalEmail ? drafts[draftModalEmail.id] ?? null : null
  const originalModalEmail = useMemo(
    () => snapshot.emails.find((email) => email.id === originalModalEmailId) ?? null,
    [snapshot.emails, originalModalEmailId],
  )

  function handleGenerateDraft(email: CommandCenterSnapshot['emails'][number]) {
    setDrafts((current) => ({
      ...current,
      [email.id]: generateReplyDraft(email),
    }))
  }

  function handleDraftChange(email: CommandCenterSnapshot['emails'][number], field: 'subject' | 'body', value: string) {
    setDrafts((current) => {
      const existing = current[email.id] ?? generateReplyDraft(email)
      return {
        ...current,
        [email.id]: {
          ...existing,
          [field]: value,
        },
      }
    })
  }

  function handleSimulatedSend(email: CommandCenterSnapshot['emails'][number]) {
    setDrafts((current) => {
      const existing = current[email.id] ?? generateReplyDraft(email)
      return {
        ...current,
        [email.id]: {
          ...existing,
          status: 'sent_simulated',
          sentAt: new Date().toISOString(),
        },
      }
    })
  }

  function openDraftModal(email: CommandCenterSnapshot['emails'][number]) {
    setDraftModalEmailId(email.id)
    handleGenerateDraft(email)
  }

  function closeDraftModal() {
    setDraftModalEmailId(null)
  }

  function openOriginalModal(email: CommandCenterSnapshot['emails'][number]) {
    setOriginalModalEmailId(email.id)
  }

  function closeOriginalModal() {
    setOriginalModalEmailId(null)
  }

  function toggleQueueFilter(queue: QueueKey) {
    setQueueFilter((current) => (current === queue ? 'all' : queue))
  }

  return (
    <>
      {/* ── Header ── */}
      <header className="header-band">
        <h1 className="header-title">
          Possum Patrol <span className="subtitle">Command Center</span>
        </h1>
        <div className="header-controls">
          <button className="btn-refresh" onClick={() => void triggerAndLoad()} disabled={loading || regenerating}>
            {regenerating ? '⚙ Generating…' : loading ? 'Fetching…' : '↻ Refresh'}
          </button>
          <label className="auto-label">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh(e.target.checked)}
            />
            Auto (20s)
          </label>
        </div>
      </header>

      <div className="header-meta">
        <span>
          <span className="live-dot" />
          Snapshot: {formatDateTime(snapshot.generated_at)}
        </span>
        <span>Fetched: {lastFetchedAt ? formatDateTime(lastFetchedAt) : '—'}</span>
          <span>
            {activeTab === 'existing_clients'
              ? `${snapshot.summary_metrics.emergency_count} emergencies · ${snapshot.summary_metrics.quote_request_count} quotes · avg score ${snapshot.summary_metrics.avg_priority_score}`
              : activeTab === 'new_clients'
                ? `${segmentedEmails.new_clients.length} new prospects · ${visibleFollowups.length} follow-ups need replies`
                : activeTab === 'spam'
                  ? `${segmentedEmails.spam.length} spam emails isolated`
                  : `${segmentedEmails.bills.length} bills and renewals`}
          </span>
      </div>

      {error && <div className="error-bar">Error loading snapshot: {error}</div>}

      <main className="page">
        <div className="workstream-tabs">
          <button
            className={`workstream-tab ${activeTab === 'existing_clients' ? 'active' : ''}`}
            onClick={() => setActiveTab('existing_clients')}
          >
            Existing Clients ({segmentedEmails.existing_clients.length})
          </button>
          <button
            className={`workstream-tab ${activeTab === 'new_clients' ? 'active' : ''}`}
            onClick={() => setActiveTab('new_clients')}
          >
            New Clients ({segmentedEmails.new_clients.length})
          </button>
          <button
            className={`workstream-tab ${activeTab === 'bills' ? 'active' : ''}`}
            onClick={() => setActiveTab('bills')}
          >
            Bills{segmentedEmails.bills.some((e) => e.ap_urgency === 'overdue' || e.ap_urgency === 'past_due') ? ' ⚠' : ''} ({segmentedEmails.bills.length})
          </button>
          <button
            className={`workstream-tab ${activeTab === 'spam' ? 'active' : ''}`}
            onClick={() => setActiveTab('spam')}
          >
            Spam ({segmentedEmails.spam.length})
          </button>
        </div>

        {/* ── Queue filter cards (client tabs) ── */}
        {(activeTab === 'existing_clients' || activeTab === 'new_clients') && (
          <div className="queue-row">
            <button
              className={`queue-card q-all ${queueFilter === 'all' ? 'active' : ''}`}
              onClick={() => setQueueFilter('all')}
            >
              <div className="q-count">{clientItems.length}</div>
              <div className="q-label">All Clients</div>
            </button>

            {queueCards.map((q) => (
              <button
                key={q.queue}
                className={`queue-card q-${q.queue} ${queueFilter === q.queue ? 'active' : ''}`}
                onClick={() => toggleQueueFilter(q.queue)}
              >
                <div className="q-count">{q.count}</div>
                <div className="q-label">{q.label}</div>
              </button>
            ))}
          </div>
        )}

        {activeTab === 'bills' ? (
          /* ── Bills & Payables view ── */
          <div className="bills-section">
            <div className="bills-summary">
              <span className="bills-summary-item bills-overdue">
                {apItems.filter((e) => e.ap_urgency === 'overdue').length} overdue
              </span>
              <span className="bills-summary-item bills-pastdue">
                {apItems.filter((e) => e.ap_urgency === 'past_due').length} past due
              </span>
              <span className="bills-summary-item bills-soon">
                {apItems.filter((e) => e.ap_urgency === 'due_soon').length} due soon
              </span>
              {apItems.some((e) => e.amount_due !== null) && (
                <span className="bills-summary-item bills-total">
                  ${apItems.reduce((sum, e) => sum + (e.amount_due ?? 0), 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} total identified
                </span>
              )}
            </div>
            <div className="table-wrap">
              <table className="email-table">
                <colgroup>
                  <col style={{ width: '110px' }} />
                  <col style={{ width: '120px' }} />
                  <col style={{ width: '110px' }} />
                  <col style={{ width: '18%' }} />
                  <col style={{ width: '120px' }} />
                  <col />
                    <col style={{ width: '165px' }} />
                    <col style={{ width: '190px' }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Due / Overdue</th>
                    <th>Days Overdue</th>
                    <th>From</th>
                    <th>Amount Due</th>
                    <th>Subject</th>
                      <th>Received</th>
                      <th></th>
                  </tr>
                </thead>
                <tbody>
                    {apItems.filter((b) => !dismissedBillIds.has(b.id)).length === 0 ? (
                      <tr><td colSpan={8} className="empty-cell">No bills found in current snapshot.</td></tr>
                  ) : (
                      apItems.filter((b) => !dismissedBillIds.has(b.id)).map((bill) => (
                      <tr
                        key={bill.id}
                        className={`ap-row ap-${bill.ap_urgency ?? 'current'}`}
                        onClick={() => openOriginalModal(bill)}
                        style={{ cursor: 'pointer' }}
                      >
                        <td>
                          <span className={`ap-badge ap-badge-${bill.ap_urgency ?? 'current'}`}>
                            {bill.ap_urgency === 'overdue' ? 'Overdue'
                              : bill.ap_urgency === 'past_due' ? 'Past Due'
                              : bill.ap_urgency === 'due_soon' ? 'Due Soon'
                              : 'Current'}
                          </span>
                        </td>
                        <td className="td-muted">
                          {bill.due_date
                            ? `Due ${formatDateOnly(bill.due_date)}`
                            : bill.days_overdue !== null
                              ? `Due ${bill.days_overdue}d ago`
                              : '—'}
                        </td>
                        <td className="td-muted">{bill.days_overdue !== null ? `${bill.days_overdue}d` : '—'}</td>
                        <td>{bill.from_name}</td>
                        <td style={{ fontWeight: 700 }}>
                          {bill.amount_due !== null
                            ? `$${bill.amount_due.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                            : '—'}
                        </td>
                        <td>{bill.subject}</td>
                        <td className="td-muted">{formatDateTime(bill.received_at)}</td>
                          <td className="bill-actions-cell" onClick={(e) => e.stopPropagation()}>
                            <button className="bill-action-btn bill-paid" onClick={() => setDismissedBillIds((p) => new Set([...p, bill.id]))}>Paid</button>
                            <button className="bill-action-btn bill-ignore" onClick={() => setDismissedBillIds((p) => new Set([...p, bill.id]))}>Ignore</button>
                          </td>
                      </tr>
                        ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : activeTab === 'spam' ? (
          <div className="spam-section">
            <div className="section-header">
              Spam / Low Value — {spamItems.length}
            </div>
            <div className="table-wrap">
              <table className="email-table">
                <colgroup>
                  <col style={{ width: '72px' }} />
                  <col style={{ width: '18%' }} />
                  <col />
                  <col style={{ width: '170px' }} />
                  <col style={{ width: '165px' }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Score</th>
                    <th>From</th>
                    <th>Subject</th>
                    <th>Intent</th>
                    <th>Received</th>
                  </tr>
                </thead>
                <tbody>
                  {spamItems.length === 0 ? (
                    <tr><td colSpan={5} className="empty-cell">No spam found in current snapshot.</td></tr>
                  ) : (
                    spamItems.map((email) => (
                      <tr
                        key={email.id}
                        className="spam-row"
                        onClick={() => openOriginalModal(email)}
                        style={{ cursor: 'pointer' }}
                      >
                        <td>
                          <span className="score-chip low">{email.priority_score}</span>
                        </td>
                        <td>{email.from_name}</td>
                        <td>{email.subject}</td>
                        <td className="td-muted">{email.intent_display ?? email.intent_label}</td>
                        <td className="td-muted">{formatDateTime(email.received_at)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
        <>
        {/* ── Controls ── */}
        <div className="controls-bar">
          <input
            className="search-input"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={activeTab === 'existing_clients' || activeTab === 'new_clients' ? 'Search client, email, subject…' : activeTab === 'bills' ? 'Search bill, issuer, subject…' : 'Search spam sender, subject…'}
          />
          <select
            className="filter-select"
            value={intentFilter}
            onChange={(e) => setIntentFilter(e.target.value)}
          >
            {intentOptions.map((intent) => (
              <option key={intent} value={intent}>
                {intent === 'all' ? 'All intents' : intent}
              </option>
            ))}
          </select>
          <select
            className="filter-select"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
          >
            <option value="priority_desc">Priority ↓</option>
            <option value="priority_asc">Priority ↑</option>
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
          </select>
          <span className="showing-label">
            {filteredClients.length} of {clientItems.length} {activeTab === 'existing_clients' ? 'existing clients' : 'new clients'}
          </span>
        </div>

        {/* ── Triage: table + detail ── */}
        <div className="triage-layout">
          <div className="table-wrap">
            <table className="email-table">
              <colgroup>
                <col style={{ width: '72px' }} />
                <col style={{ width: '108px' }} />
                <col style={{ width: '18%' }} />
                <col />
                <col style={{ width: '190px' }} />
              </colgroup>
              <thead>
                <tr>
                  <th>Score</th>
                  <th>Queue</th>
                  <th>Job</th>
                  <th>Latest Topic</th>
                  <th>Activity</th>
                </tr>
              </thead>
              <tbody>
                {filteredClients.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="empty-cell">
                      {activeTab === 'existing_clients' ? 'No existing clients match current filters.' : 'No new clients match current filters.'}
                    </td>
                  </tr>
                ) : (
                  filteredClients.map((client) => (
                    <tr
                      key={client.id}
                      className={`row-${client.urgency_level}${selectedClientId === client.id ? ' selected' : ''}`}
                      onClick={() => setSelectedClientId(client.id)}
                    >
                      <td>
                        <span className={`score-chip ${client.urgency_level}`}>
                          {client.client_priority_score}
                        </span>
                      </td>
                      <td>
                        <span className={`q-pill ${client.queue}`}>{toQueueLabel(client.queue)}</span>
                      </td>
                      <td>{client.from_name}</td>
                      <td>{client.latest_email.subject}</td>
                      <td className="td-muted">{client.email_count} msg · {formatDateTime(client.latest_email.received_at)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* ── Detail pane ── */}
          <aside className="detail-pane">
            {selectedClient && selectedEmail ? (
              <>
                <div className="detail-action">
                  <div className="detail-action-eyebrow">Next Action</div>
                  <div className="detail-action-text">{selectedEmail.next_best_action}</div>
                </div>

                <div className="detail-body">
                  <p className="detail-subject">{selectedClient.from_name}</p>
                  <p className="detail-from">
                    {selectedClient.from_name} · {selectedClient.from_email} · {selectedClient.email_count} messages
                  </p>

                  <div className="badge-row">
                    <span className={`q-pill ${selectedEmail.queue}`}>
                      {toQueueLabel(selectedClient.queue)}
                    </span>
                    <span className="badge">
                      {selectedEmail.intent_display ?? selectedEmail.intent_label}
                    </span>
                    {selectedEmail.vip_tier === 'vip' && <span className="badge vip">VIP</span>}
                    {selectedEmail.blocklist_flag && <span className="badge danger">Blocklist</span>}
                    {selectedEmail.followup_risk === 'high' && <span className="badge warning">Recovery Risk</span>}
                    {selectedEmail.human_review_required && <span className="badge warning">Review</span>}
                  </div>

                  <div className="client-conversation-list">
                    {selectedClient.emails.map((email) => (
                      <button
                        key={email.id}
                        className={`client-convo-row${email.id === selectedEmail.id ? ' active' : ''}`}
                        onClick={() => openOriginalModal(email)}
                      >
                        <span className="client-convo-time">{formatDateTime(email.received_at)}</span>
                        <span className="client-convo-subject">{email.subject}</span>
                        <span className="client-convo-score">{email.priority_score}</span>
                      </button>
                    ))}
                  </div>

                  <div className="detail-stats">
                    <div>
                      <div className="ds-label">Client Priority</div>
                      <div className="ds-value">{selectedClient.client_priority_score} / 100</div>
                    </div>
                    <div>
                      <div className="ds-label">SLA Due</div>
                      <div className="ds-value">{formatDateTime(selectedEmail.sla_due_at)}</div>
                    </div>
                    <div>
                      <div className="ds-label">Latest Activity</div>
                      <div className="ds-value">{formatDateTime(selectedClient.latest_email.received_at)}</div>
                    </div>
                    <div>
                      <div className="ds-label">Signal</div>
                      <div className="ds-value">
                        {selectedEmail.relationship_signal.replace(/_/g, ' ')}
                      </div>
                    </div>
                    <div>
                      <div className="ds-label">Follow-up Risk</div>
                      <div className="ds-value">{toFriendlyLabel(selectedEmail.followup_risk)}</div>
                    </div>
                    <div>
                      <div className="ds-label">Intent Confidence</div>
                      <div className="ds-value">{Math.round(selectedEmail.intent_confidence * 100)}%</div>
                    </div>
                  </div>

                  {selectedEmail.quote_band.min_usd !== null && (
                    <div className="quote-box">
                      <div className="quote-eyebrow">Estimated Quote</div>
                      <div className="quote-amount">
                        ${selectedEmail.quote_band.min_usd.toLocaleString()} –{' '}
                        ${selectedEmail.quote_band.max_usd?.toLocaleString()}
                      </div>
                      {selectedEmail.quote_band.service && (
                        <div className="quote-service">{selectedEmail.quote_band.service}</div>
                      )}
                    </div>
                  )}

                  <div className="score-section">
                    <div className="score-section-title">Decision Breakdown</div>
                    <ul>
                      {explainScore(selectedEmail).map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </div>

                  <div className="composer-launch">
                    <button className="primary-button" onClick={() => selectedEmail && openDraftModal(selectedEmail)}>
                      {selectedDraft ? 'Open Reply Draft Window' : 'Generate + Open Draft Window'}
                    </button>
                    <button
                      className="complete-job-button"
                      onClick={() => selectedClient && handleCompleteJob(selectedClient.id)}
                    >
                      Job Completed
                    </button>
                    {selectedDraft && (
                      <div className="composer-status-inline">
                        <span className={`badge ${selectedDraft.status === 'sent_simulated' ? 'vip' : ''}`}>
                          {selectedDraft.status === 'sent_simulated' ? 'Sent (Simulated)' : 'Draft Ready'}
                        </span>
                        <span>
                          {selectedDraft.sentAt
                            ? `Last sent ${formatDateTime(selectedDraft.sentAt)}`
                            : `Draft generated ${formatDateTime(selectedDraft.generatedAt)}`}
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="detail-empty">Select a client to view conversation details.</div>
            )}
          </aside>
        </div>

        {activeTab === 'existing_clients' && blocklistedClients.length > 0 && (
          <div className="blocklist-section">
            <div className="section-header blocklist-header">
              Blocked Contacts — {blocklistedClients.length} suppressed · review before dismissing
            </div>
            {blocklistedClients.map((client) => (
              <div
                key={client.id}
                className="followup-row"
                onClick={() => setSelectedClientId(client.id)}
              >
                <span className="blocklist-flag-label">Blocked</span>
                <div className="followup-info">
                  <div className="followup-subject">{client.focus_email.subject}</div>
                  <div className="followup-sender">{client.from_name} · {client.from_email}</div>
                </div>
                <span className="followup-reason">{client.focus_email.body.slice(0, 80).trimEnd()}…</span>
              </div>
            ))}
          </div>
        )}
        </>
        )}

      </main>

      {draftModalEmail && (
        <div className="modal-overlay" onClick={closeDraftModal}>
          <div className="modal-window" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <div className="score-section-title">Reply Draft Window</div>
                <div className="composer-subtitle">
                  {draftModalEmail.from_name} · {draftModalEmail.from_email}
                </div>
              </div>
              <button className="secondary-button" onClick={closeDraftModal}>Close</button>
            </div>

            <p className="detail-subject modal-subject">{draftModalEmail.subject}</p>

            <div className="composer-header">
              <div className="composer-subtitle">Generate, edit, and simulate sending a reply.</div>
              <button className="secondary-button" onClick={() => handleGenerateDraft(draftModalEmail!)}>
                {draftModalDraft ? 'Regenerate Draft' : 'Generate Draft'}
              </button>
            </div>

            {draftModalDraft ? (
              <>
                <label className="composer-label">
                  Subject
                  <input
                    className="composer-input"
                    value={draftModalDraft.subject}
                    onChange={(event) => handleDraftChange(draftModalEmail!, 'subject', event.target.value)}
                  />
                </label>

                <label className="composer-label">
                  Body
                  <textarea
                    className="composer-textarea"
                    value={draftModalDraft.body}
                    placeholder="Draft reply goes here"
                    onChange={(event) => handleDraftChange(draftModalEmail!, 'body', event.target.value)}
                  />
                </label>

                <div className="composer-footer">
                  <div className="composer-status">
                    <span className={`badge ${draftModalDraft.status === 'sent_simulated' ? 'vip' : ''}`}>
                      {draftModalDraft.status === 'sent_simulated' ? 'Sent (Simulated)' : 'Draft Ready'}
                    </span>
                    <span>
                      Generated {formatDateTime(draftModalDraft.generatedAt)}
                      {draftModalDraft.sentAt ? ` · Sent ${formatDateTime(draftModalDraft.sentAt)}` : ''}
                    </span>
                  </div>
                  <button className="primary-button" onClick={() => handleSimulatedSend(draftModalEmail!)}>
                    Send Reply (Simulated)
                  </button>
                </div>
              </>
            ) : (
              <p className="composer-empty">No draft yet. Generate one to start the reply workflow.</p>
            )}
          </div>
        </div>
      )}

      {originalModalEmail && (
        <div className="modal-overlay" onClick={closeOriginalModal}>
          <div className="modal-window" onClick={(event) => event.stopPropagation()}>
            <div className="modal-header">
              <div>
                <div className="score-section-title">Original Email</div>
                <div className="composer-subtitle">
                  {originalModalEmail.from_name} · {originalModalEmail.from_email}
                </div>
              </div>
              <button className="secondary-button" onClick={closeOriginalModal}>Close</button>
            </div>

            <p className="detail-subject modal-subject">{originalModalEmail.subject}</p>
            <div className="original-email-meta">
              Received: {formatDateTime(originalModalEmail.received_at)} · Queue: {toQueueLabel(originalModalEmail.queue)}
            </div>
            <div className="modal-message-body">{getEmailBody(originalModalEmail)}</div>
          </div>
        </div>
      )}
    </>
  )
}
