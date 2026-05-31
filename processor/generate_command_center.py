from __future__ import annotations

import argparse
import csv
import json
import math
import re
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any


INTENT_LABELS = {
    "emergency": "Emergency Dispatch",
    "quote_request": "Quote Request",
    "commercial_followup": "Commercial Follow-up",
    "vendor": "Vendor / Supplier",
    "community_message": "Community / Relationship",
    "spam": "Spam / Low Value",
    "general": "General Inquiry",
    "misdirected": "Misdirected / Not Pest Control",
}

# Signals that indicate an email is not meant for a pest control company at all.
MISDIRECTED_SIGNALS = [
    "bar mitzvah",
    "bat mitzvah",
    "cantor",
    "minute set",
    "60-minute",
    "90-minute",
    "wedding band",
    "live music",
    "perform at",
    "book your band",
    "booking your band",
]

# Referral signals — warm leads with higher conversion likelihood.
REFERRAL_SIGNALS = [
    "recommended by",
    "referred by",
    "recommended you",
    "referred me",
    "told me about you",
    "gave me your number",
    "gave us your number",
    "gave me your card",
    "heard about you from",
    "mentioned you",
    "suggested you",
    "your name came up",
]

# Recurring / contract signals — higher lifetime value prospects.
RECURRING_CONTRACT_SIGNALS = [
    "monthly",
    "quarterly",
    "annual",
    "contract",
    "recurring",
    "inspection plan",
    "service agreement",
    "retainer",
    "ongoing",
]

# Signals that a situation has escalated beyond pest control scope.
OUT_OF_SCOPE_SIGNALS = [
    "federal matter",
    "federal case",
    "police",
    "lawsuit",
    "attorney",
    "lawyer",
    "my ex-wife",
    "ex wife",
    "legal action",
]

FOLLOWUP_PHRASES = [
    "follow up",
    "following up",
    "still waiting",
    "checking in",
    "heard nothing",
    "haven't heard",
    "havent heard",
    "no response",
    "waiting on",
    "4th email",
    "third email",
    "second email",
]

DISSATISFACTION_PHRASES = [
    "frustrated",
    "disappointed",
    "really upset",
    "unacceptable",
    "heard nothing",
    "no response",
    "still waiting",
]

# Senders that are definitively external services/vendors, not clients.
# Add to these lists whenever a mis-classification is spotted.
VENDOR_DOMAINS: list[str] = [
    "allstate.com",
    "statefarm.com",
    "progressive.com",
    "libertymutual.com",
    "nationwide.com",
    "travelers.com",
    "chubb.com",
    "hiscox.com",
    "simply-business.com",
    "nextinsurance.com",
    "yellowpages.com",
    "yelp.com",
    "angi.com",
    "homeadvisor.com",
    "thumbtack.com",
    "quickbooks.com",
    "intuit.com",
    "gusto.com",
    "adp.com",
    "paychex.com",
    "servicemaster.com",
    "rollins.com",
    "pestroutes.com",
    "fieldroutes.com",
    "servicetitan.com",
    "jobber.com",
    "housecall.pro",
]

VENDOR_NAME_PATTERNS: list[str] = [
    "insurance",
    "allstate",
    "state farm",
    "progressive",
    "liberty mutual",
    "supply co",
    "supplies",
    "equipment",
    "distributor",
    "wholesale",
    "pest control supply",
    "yellow pages",
    "home advisor",
    "thumbtack",
    "quickbooks",
    "payroll",
]


@dataclass
class CustomerRecord:
    name: str
    email: str
    total_revenue_usd: float
    total_jobs: int
    notes: str


def parse_iso8601(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def normalize_name(name: str) -> str:
    cleaned = re.sub(r"\s+", " ", name.strip().lower())
    return re.sub(r"[^a-z0-9\s]", "", cleaned)


def load_inbox(path: Path) -> list[dict[str, Any]]:
    payload = json.loads(path.read_text(encoding="utf-8"))
    return payload.get("emails", [])


def load_customers(path: Path) -> tuple[dict[str, CustomerRecord], dict[str, CustomerRecord]]:
    by_email: dict[str, CustomerRecord] = {}
    by_name: dict[str, CustomerRecord] = {}

    with path.open("r", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            email = (row.get("email") or "").strip().lower()
            name = (row.get("name") or "").strip()
            notes = (row.get("notes") or "").strip()
            customer = CustomerRecord(
                name=name,
                email=email,
                total_revenue_usd=float(row.get("total_revenue_usd") or 0),
                total_jobs=int(float(row.get("total_jobs") or 0)),
                notes=notes,
            )
            if email:
                by_email[email] = customer
            if name:
                by_name[normalize_name(name)] = customer

    return by_email, by_name


def parse_service_ranges(path: Path) -> dict[str, tuple[int, int]]:
    ranges: dict[str, tuple[int, int]] = {}
    table_row = re.compile(r"^\|\s*(.*?)\s*\|\s*\$([0-9,]+)\s*[–-]\s*\$([0-9,]+)")

    for line in path.read_text(encoding="utf-8").splitlines():
        match = table_row.match(line.strip())
        if not match:
            continue
        service = match.group(1).lower()
        low = int(match.group(2).replace(",", ""))
        high = int(match.group(3).replace(",", ""))
        ranges[service] = (low, high)

    return ranges


def parse_notes(path: Path) -> tuple[set[str], set[str]]:
    text = path.read_text(encoding="utf-8")
    vip_names = {
        "dottie henderson",
        "pastor jim calloway",
        "lookout mountain grille",
        "linda krell",
        "dr wendy oyelaya",
    }
    blocklist_names = {"mike poteet", "michael poteet", "turtle"}

    for line in text.splitlines():
        lowered = line.strip().lower()
        if lowered.startswith("- ") and "blocklist" in lowered:
            blocklist_names.add(lowered.replace("- ", "").strip())

    return vip_names, blocklist_names


NEW_INQUIRY_PHRASES = [
    "first time",
    "new client",
    "new customer",
    "never used",
    "looking for someone",
    "referred by",
    "saw your",
    "found you",
    "reaching out",
    "new project",
    "proposal",
    "rfp",
    "get a quote",
    "interested in your services",
    "can you help",
]


def derive_client_status(
    customer: CustomerRecord | None,
    subject: str,
    body: str,
) -> str:
    """Return 'existing_client', 'former_client', or 'new_prospect'."""
    if customer is None:
        return "new_prospect"
    # Customer record exists — distinguish active vs lapsed by job count
    if customer.total_jobs >= 1:
        return "existing_client"
    return "former_client"


def detect_request_type(subject: str, body: str, client_status: str) -> str:
    """Classify the request as 'new_proposal', 'existing_client_request', or 'other'."""
    text = f"{subject} {body}".lower()
    if client_status == "new_prospect":
        return "new_proposal"
    if any(phrase in text for phrase in NEW_INQUIRY_PHRASES):
        return "new_proposal"
    return "existing_client_request"


def compute_prospect_fit_score(
    intent: str,
    body: str,
    service_match: str | None,
    quote_range: tuple[int, int] | None,
    thread_signals: dict[str, Any],
) -> int:
    """0-100 fit score for new prospects; existing clients always return 100."""
    score = 30
    text = body.lower()

    # Service clarity
    if service_match:
        score += 20

    # Estimated value signal
    if quote_range:
        midpoint = (quote_range[0] + quote_range[1]) / 2
        if midpoint >= 1500:
            score += 20
        elif midpoint >= 600:
            score += 10

    # Urgency / intent quality
    if intent == "emergency":
        score += 15
    elif intent in {"quote_request", "commercial_followup"}:
        score += 10

    # Engagement quality
    if len(text) > 200:
        score += 8
    if thread_signals.get("repeat_followup"):
        score += 5

    # Specific location or building detail
    if any(word in text for word in ["address", "property", "acres", "sq ft", "unit"]):
        score += 7

    # Warm referral — significantly higher conversion likelihood than cold inbound.
    if any(signal in text for signal in REFERRAL_SIGNALS):
        score += 25

    # Recurring / contract interest — higher lifetime value than one-off jobs.
    if any(signal in text for signal in RECURRING_CONTRACT_SIGNALS):
        score += 15

    return max(0, min(100, int(score)))


AP_SIGNALS = [
    "invoice",
    "past due",
    "overdue",
    "amount due",
    "payment due",
    "balance due",
    "net 30",
    "net 60",
    "please remit",
    "final notice",
    "renewal notice",
    "membership dues",
    "annual dues",
    "renewal fee",
    "renewal",
    "policy renew",
    "statement",
    "monthly statement",
    "account balance",
    "license renewal",
]

AP_CONTEXT_SIGNALS = [
    "due today",
    "due tomorrow",
    "remit",
    "owe",
    "owed",
    "pay by",
    "payment",
    "balance",
    "invoice",
    "renewal",
    "premium",
    "premium",
    "dues",
]


def is_ap_email(subject: str, body: str) -> bool:
    """Return True if this looks like an accounts-payable / bill-owed email."""
    text = f"{subject} {body}".lower()
    if is_spam_email(subject, body):
        return False
    hit_count = sum(1 for signal in AP_SIGNALS if signal in text)
    context_hit = any(signal in text for signal in AP_CONTEXT_SIGNALS)
    amount_hit = bool(re.search(r"\$\d", text))
    return hit_count >= 2 or (hit_count >= 1 and (context_hit or amount_hit))


SPAM_SIGNALS = [
    "free pdf",
    "free trial",
    "trial",
    "lead",
    "leads",
    "rankings",
    "processing fees",
    "save",
    "reduce",
    "discount",
    "pre-approved",
    "statement credit",
    "ai receptionist",
    "ai makeover",
    "marketing",
    "demo",
    "worth a chat",
    "worth a coffee",
    "reply yes",
    "limited time",
    "ad spend",
    "quote me whatever",
]


def is_spam_email(subject: str, body: str) -> bool:
    text = f"{subject} {body}".lower()
    return any(signal in text for signal in SPAM_SIGNALS)


MONTH_PATTERN = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|"
    r"jul(?:y)?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
)


def parse_explicit_due_date(text: str, received_at: datetime) -> datetime | None:
    """Extract an explicit due/renewal date like 'by July 15' or 'expires August 31, 2026'."""
    text_lower = text.lower()
    patterns = [
        rf"\b(?:by|due|expires?|renew(?:al)?(?:\s+due)?|submit.*?\bby)\s+(?:on\s+)?(?P<month>{MONTH_PATTERN})\s+(?P<day>\d{{1,2}})(?:,?\s*(?P<year>\d{{4}}))?\b",
        rf"\b(?P<month>{MONTH_PATTERN})\s+(?P<day>\d{{1,2}}),\s*(?P<year>\d{{4}})\b",
    ]

    for pattern in patterns:
        match = re.search(pattern, text_lower)
        if not match:
            continue

        month_text = match.group("month")
        day = int(match.group("day"))
        year_text = match.group("year")
        year = int(year_text) if year_text else received_at.year

        month_lookup = {
            "jan": 1, "january": 1,
            "feb": 2, "february": 2,
            "mar": 3, "march": 3,
            "apr": 4, "april": 4,
            "may": 5,
            "jun": 6, "june": 6,
            "jul": 7, "july": 7,
            "aug": 8, "august": 8,
            "sep": 9, "september": 9,
            "oct": 10, "october": 10,
            "nov": 11, "november": 11,
            "dec": 12, "december": 12,
        }

        month_key = month_text[:3] if len(month_text) > 3 else month_text
        month = month_lookup.get(month_key, month_lookup.get(month_text))
        if month is None:
            continue

        try:
            due_date = datetime(year, month, day, 23, 59, tzinfo=timezone.utc)
        except ValueError:
            continue

        if year_text is None and due_date < received_at - timedelta(days=1):
            try:
                due_date = datetime(year + 1, month, day, 23, 59, tzinfo=timezone.utc)
            except ValueError:
                continue

        return due_date

    return None


def extract_ap_details(subject: str, body: str, received_at: datetime) -> dict[str, Any]:
    """Pull amount_due, days_overdue, and ap_type from an AP email."""
    text = f"{subject} {body}"
    text_lower = text.lower()
    due_date = parse_explicit_due_date(text, received_at)

    # Try to parse a dollar amount — look for $1,234.56 or $1234 patterns
    amount: float | None = None
    amount_match = re.search(r"\$(\d{1,6}(?:,\d{3})*(?:\.\d{2})?)", text)
    if amount_match:
        amount = float(amount_match.group(1).replace(",", ""))

    # Try to infer days overdue from explicit mention (e.g. "18 days past due")
    days_overdue: int | None = None
    days_match = re.search(r"(\d+)\s+days?\s+(?:past\s+due|overdue|late)", text_lower)
    if days_match:
        days_overdue = int(days_match.group(1))
    elif due_date is not None and due_date < received_at:
        days_overdue = max(1, int(math.ceil((received_at - due_date).total_seconds() / 86400)))

    # AP type
    if any(w in text_lower for w in ["insurance", "policy", "premium", "coverage"]):
        ap_type = "insurance"
    elif any(w in text_lower for w in ["supply", "supplier", "equipment", "parts"]):
        ap_type = "supplies"
    elif any(w in text_lower for w in ["lease", "rent", "storage"]):
        ap_type = "rent_lease"
    elif any(w in text_lower for w in ["utility", "electric", "gas", "water", "internet"]):
        ap_type = "utilities"
    elif any(w in text_lower for w in ["subscription", "saas", "software"]):
        ap_type = "software"
    else:
        ap_type = "vendor_services"

    urgency: str
    if days_overdue is not None and days_overdue >= 30:
        urgency = "overdue"
    elif days_overdue is not None and days_overdue >= 1:
        urgency = "past_due"
    elif due_date is not None and due_date >= received_at:
        days_until_due = max(0, int((due_date - received_at).total_seconds() // 86400))
        urgency = "due_soon" if days_until_due <= 14 else "current"
    elif any(w in text_lower for w in ["due today", "due tomorrow", "due soon", "reminder"]):
        urgency = "due_soon"
    else:
        urgency = "current"

    return {
        "is_ap": True,
        "ap_type": ap_type,
        "amount_due": amount,
        "days_overdue": days_overdue,
        "due_date": due_date.isoformat().replace("+00:00", "Z") if due_date else None,
        "ap_urgency": urgency,
    }


def is_known_vendor_sender(from_email: str, from_name: str) -> bool:
    """Return True if this sender is definitively a vendor/external service, not a client."""
    email_lower = from_email.lower()
    name_lower = from_name.lower()
    if any(email_lower.endswith(domain) or f"@{domain}" in email_lower for domain in VENDOR_DOMAINS):
        return True
    if any(pattern in name_lower for pattern in VENDOR_NAME_PATTERNS):
        return True
    return False


def detect_intent(subject: str, body: str, customer: CustomerRecord | None, from_email: str = "", from_name: str = "") -> tuple[str, float]:
    # Hard-override: known vendor domains/names always classify as vendor.
    if from_email or from_name:
        if is_known_vendor_sender(from_email, from_name):
            return "vendor", 0.99

    text = f"{subject} {body}".lower()

    # Misdirected: email clearly not intended for a pest control company.
    if any(signal in text for signal in MISDIRECTED_SIGNALS):
        return "misdirected", 0.90

    if is_spam_email(subject, body):
        return "spam", 0.97

    emergency_words = ["urgent", "right now", "today", "help", "asap", "emergency"]
    spam_words = ["rankings", "free pdf", "leads", "crm", "processing fees", "trial", "save", "reduce", "discount", "demo", "pre-approved"]
    vendor_words = ["invoice", "net 30", "sales rep", "our rep", "supply co", "pest supply"]
    quote_words = ["quote", "estimate", "how much", "pricing", "proposal", "rfq", "bid", "bids", "specs"]
    commercial_words = ["restaurant", "business", "warehouse", "apartment", "commercial", "hoa", "subdivision", "property management", "multi-unit", "multi unit"]
    community_words = ["no rush", "dear", "bless", "lemonade", "thank you", "well wishes"]

    followup_hit = any(word in text for word in FOLLOWUP_PHRASES)

    if any(word in text for word in spam_words):
        return "spam", 0.97
    if any(word in text for word in emergency_words):
        if any(word in text for word in commercial_words):
            return "commercial_followup", 0.88
        return "emergency", 0.92
    if any(word in text for word in vendor_words):
        return "vendor", 0.84
    if any(word in text for word in quote_words):
        if any(word in text for word in commercial_words):
            return "commercial_followup", 0.82
        return "quote_request", 0.83
    if followup_hit and customer and (customer.total_jobs >= 2 or customer.total_revenue_usd >= 1500):
        return "commercial_followup", 0.72
    if followup_hit:
        return "quote_request", 0.64
    if any(word in text for word in commercial_words):
        return "commercial_followup", 0.75
    if any(word in text for word in community_words):
        return "community_message", 0.73
    return "general", 0.55


def extract_thread_signals(subject: str, body: str) -> dict[str, Any]:
    subject_lower = subject.lower()
    text = f"{subject} {body}".lower()

    thread_depth = len(re.findall(r"\bre:\s*", subject_lower))
    followup_phrase_hits = [phrase for phrase in FOLLOWUP_PHRASES if phrase in text]
    dissatisfaction_hits = [phrase for phrase in DISSATISFACTION_PHRASES if phrase in text]

    ordinal_match = re.search(r"\b(\d+)(?:st|nd|rd|th)\s+email\b", text)
    ordinal_followup_count = int(ordinal_match.group(1)) if ordinal_match else 0

    explicit_unanswered = any(
        token in text
        for token in [
            "heard nothing",
            "haven't heard",
            "havent heard",
            "no response",
            "still waiting",
            "waiting on",
        ]
    )

    prior_appointment_signal = any(
        token in text
        for token in [
            "appointment",
            "scheduled",
            "on the calendar",
            "you were coming",
            "coming out",
        ]
    )

    repeat_followup = bool(
        thread_depth >= 1
        or followup_phrase_hits
        or ordinal_followup_count >= 2
    )

    return {
        "thread_depth": thread_depth,
        "followup_phrase_hits": sorted(set(followup_phrase_hits)),
        "dissatisfaction_phrase_hits": sorted(set(dissatisfaction_hits)),
        "explicit_unanswered": explicit_unanswered,
        "repeat_followup": repeat_followup,
        "prior_appointment_signal": prior_appointment_signal,
        "ordinal_followup_count": ordinal_followup_count,
    }


def detect_animal(subject: str, body: str) -> str | None:
    text = f"{subject} {body}".lower()
    mapping = {
        "raccoon": "raccoon removal (attic / chimney)",
        "opossum": "opossum removal (under porch / shed)",
        "possum": "opossum removal (under porch / shed)",
        "squirrel": "squirrel removal",
        "bat": "bat removal",
        "snake": "snake removal (venomous)",
        "skunk": "skunk removal",
        "armadillo": "armadillo removal",
        "rat": "rat / mouse infestation",
        "mouse": "rat / mouse infestation",
        "dead animal": "dead animal removal",
        "bed bug": "bed bug treatment",
        "bedbug": "bed bug treatment",
        "chipmunk": "squirrel removal",
    }
    for keyword, service in mapping.items():
        if keyword in text:
            return service
    return None


def compute_priority_score(
    intent: str,
    subject: str,
    body: str,
    customer: CustomerRecord | None,
    vip: bool,
    blocklist: bool,
    thread_signals: dict[str, Any],
) -> tuple[int, list[dict[str, Any]]]:
    score = 20
    factors: list[dict[str, Any]] = [
        {"factor": "base", "points": 20, "detail": "Baseline triage score"}
    ]
    text = body.lower()

    intent_points = 0
    if intent == "emergency":
        intent_points = 45
    elif intent == "commercial_followup":
        intent_points = 35
    elif intent == "quote_request":
        intent_points = 25
    elif intent == "community_message":
        intent_points = 20
    elif intent == "vendor":
        intent_points = 10
    elif intent == "spam":
        intent_points = -30
    elif intent == "misdirected":
        intent_points = -20

    score += intent_points
    factors.append(
        {
            "factor": "intent_weight",
            "points": intent_points,
            "detail": f"Intent classified as {intent}",
        }
    )

    if any(word in text for word in ["health inspector", "wife is freaking out", "can you come today", "sprayed"]):
        score += 10
        factors.append(
            {
                "factor": "urgency_phrase",
                "points": 10,
                "detail": "Urgency phrase detected",
            }
        )

    if thread_signals["thread_depth"] >= 2:
        score += 12
        factors.append(
            {
                "factor": "thread_depth",
                "points": 12,
                "detail": f"Deep email thread (Re depth {thread_signals['thread_depth']})",
            }
        )
    elif thread_signals["thread_depth"] == 1:
        score += 6
        factors.append(
            {
                "factor": "thread_depth",
                "points": 6,
                "detail": "Reply thread detected",
            }
        )

    if thread_signals["explicit_unanswered"]:
        score += 18
        factors.append(
            {
                "factor": "unanswered_followup",
                "points": 18,
                "detail": "Customer indicates no response yet",
            }
        )

    if thread_signals["dissatisfaction_phrase_hits"]:
        score += 12
        factors.append(
            {
                "factor": "dissatisfaction_tone",
                "points": 12,
                "detail": "Frustration/disappointment language detected",
            }
        )

    if thread_signals["ordinal_followup_count"] >= 3:
        score += 12
        factors.append(
            {
                "factor": "multi_followup_count",
                "points": 12,
                "detail": f"Customer references {thread_signals['ordinal_followup_count']} emails",
            }
        )

    if thread_signals["prior_appointment_signal"]:
        score += 8
        factors.append(
            {
                "factor": "appointment_context",
                "points": 8,
                "detail": "Potential missed appointment/scheduling context",
            }
        )

    if vip:
        score += 12
        factors.append({"factor": "vip", "points": 12, "detail": "VIP relationship"})
    if customer:
        score += 6
        factors.append(
            {
                "factor": "known_customer",
                "points": 6,
                "detail": "Known customer record present",
            }
        )
    if customer and customer.total_revenue_usd >= 5000:
        score += 8
        factors.append(
            {
                "factor": "high_revenue_history",
                "points": 8,
                "detail": "High lifetime revenue customer",
            }
        )
    elif customer and customer.total_revenue_usd >= 2500:
        score += 4
        factors.append(
            {
                "factor": "mid_revenue_history",
                "points": 4,
                "detail": "Established revenue customer",
            }
        )
    if blocklist:
        score -= 50
        factors.append(
            {
                "factor": "blocklist",
                "points": -50,
                "detail": "Sender appears on blocklist",
            }
        )

    return max(0, min(100, int(score))), factors


def queue_for(score: int) -> str:
    if score >= 80:
        return "handle_now"
    if score >= 60:
        return "today"
    if score >= 35:
        return "can_wait"
    return "backlog"


def followup_risk_level(intent: str, thread_signals: dict[str, Any], customer: CustomerRecord | None) -> str:
    if intent == "emergency":
        return "high"

    risk_score = 0
    if thread_signals["repeat_followup"]:
        risk_score += 1
    if thread_signals["explicit_unanswered"]:
        risk_score += 1
    if thread_signals["dissatisfaction_phrase_hits"]:
        risk_score += 1
    if thread_signals["thread_depth"] >= 2:
        risk_score += 1
    if thread_signals["ordinal_followup_count"] >= 3:
        risk_score += 1
    if customer and (customer.total_revenue_usd >= 2500 or customer.total_jobs >= 4):
        risk_score += 1

    if risk_score >= 3:
        return "high"
    if risk_score >= 1:
        return "medium"
    return "low"


def promoted_queue(current_queue: str, floor_queue: str) -> str:
    order = {"backlog": 0, "can_wait": 1, "today": 2, "handle_now": 3}
    return current_queue if order[current_queue] >= order[floor_queue] else floor_queue


def queue_policy(
    *,
    legacy_queue: str,
    intent: str,
    blocklist: bool,
    customer: CustomerRecord | None,
    thread_signals: dict[str, Any],
    followup_risk: str,
    client_status: str = "new_prospect",
    prospect_fit_score: int = 50,
) -> tuple[str, str]:
    if blocklist:
        return "backlog", "blocklist_backlog_override"

    if intent in {"spam", "misdirected"}:
        return "backlog", f"{intent}_backlog_override"

    if intent == "emergency":
        return "handle_now", "emergency_hard_override"

    # Retention-first: existing clients get a priority floor of can_wait
    if client_status == "existing_client":
        legacy_queue = promoted_queue(legacy_queue, "can_wait")

    # Capacity gate: new prospects capped unless high fit or emergency
    if client_status == "new_prospect" and intent != "emergency":
        if prospect_fit_score < 50:
            return promoted_queue("backlog", "backlog"), "prospect_low_fit_deprioritized"
        if legacy_queue == "handle_now" and prospect_fit_score < 70:
            legacy_queue = "today"  # soften handle_now for low-confidence prospects

    if (
        customer
        and thread_signals["repeat_followup"]
        and (thread_signals["explicit_unanswered"] or thread_signals["dissatisfaction_phrase_hits"])
    ):
        return "handle_now", "known_customer_recovery_override"

    if followup_risk == "high":
        return promoted_queue(legacy_queue, "today"), "high_followup_risk_floor"

    if thread_signals["repeat_followup"] and thread_signals["thread_depth"] >= 2:
        return promoted_queue(legacy_queue, "today"), "repeat_thread_floor"

    return legacy_queue, "score_threshold"


def relationship_signal(intent: str, customer: CustomerRecord | None, vip: bool) -> str:
    if vip:
        return "vip_relationship"
    if intent == "commercial_followup" and customer and customer.total_revenue_usd > 3000:
        return "commercial_revenue_risk"
    if intent == "community_message":
        return "community_goodwill"
    return "standard"


def write_snapshot(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def generate_command_center(data_dir: Path, output_path: Path) -> dict[str, Any]:
    inbox_path = data_dir / "inbox.json"
    customers_path = data_dir / "customers.csv"
    services_path = data_dir / "services.md"
    notes_path = data_dir / "notes_from_marshall.txt"

    emails = load_inbox(inbox_path)
    customer_by_email, customer_by_name = load_customers(customers_path)
    service_ranges = parse_service_ranges(services_path)
    vip_names, blocklist_names = parse_notes(notes_path)

    received_times = [parse_iso8601(email["received_at"]) for email in emails if email.get("received_at")]
    reference_time = max(received_times) + timedelta(hours=2) if received_times else datetime.now(tz=timezone.utc)

    enriched: list[dict[str, Any]] = []
    followups: list[dict[str, Any]] = []

    for email in emails:
        sender_name = (email.get("from", {}).get("name") or "").strip()
        sender_email = (email.get("from", {}).get("email") or "").strip().lower()
        subject = email.get("subject", "")
        body = email.get("body", "")
        received_at = parse_iso8601(email["received_at"])

        customer = customer_by_email.get(sender_email) or customer_by_name.get(normalize_name(sender_name))

        lowered_name = normalize_name(sender_name)
        vip = any(name in lowered_name for name in vip_names)
        blocklist = any(name in lowered_name for name in blocklist_names)

        intent, intent_confidence = detect_intent(subject, body, customer, sender_email, sender_name)
        service_match = detect_animal(subject, body)
        quote_range = service_ranges.get(service_match or "")
        thread_signals = extract_thread_signals(subject, body)
        client_status = derive_client_status(customer, subject, body)
        request_type = detect_request_type(subject, body, client_status)
        ap_info: dict[str, Any] = (
            extract_ap_details(subject, body, received_at)
            if is_ap_email(subject, body)
            else {"is_ap": False, "ap_type": None, "amount_due": None, "days_overdue": None, "due_date": None, "ap_urgency": None}
        )

        score, score_factors = compute_priority_score(
            intent,
            subject,
            body,
            customer,
            vip=vip,
            blocklist=blocklist,
            thread_signals=thread_signals,
        )
        legacy_queue = queue_for(score)
        followup_risk = followup_risk_level(intent, thread_signals, customer)
        prospect_fit = (
            compute_prospect_fit_score(intent, body, service_match, quote_range, thread_signals)
            if client_status == "new_prospect"
            else 100
        )
        queue, policy_decision = queue_policy(
            legacy_queue=legacy_queue,
            intent=intent,
            blocklist=blocklist,
            customer=customer,
            thread_signals=thread_signals,
            followup_risk=followup_risk,
            client_status=client_status,
            prospect_fit_score=prospect_fit,
        )
        signal = relationship_signal(intent, customer, vip)

        email_text_lower = (subject + " " + body).lower()
        human_review_required = (
            "snake" in email_text_lower
            or blocklist
            or any(signal in email_text_lower for signal in OUT_OF_SCOPE_SIGNALS)
        )
        sla_hours = 2 if queue == "handle_now" else 8 if queue == "today" else 24 if queue == "can_wait" else 48
        sla_due = received_at + timedelta(hours=sla_hours)

        if reference_time > sla_due and (queue in {"handle_now", "today"} or followup_risk in {"high", "medium"}):
            followups.append(
                {
                    "email_id": email["id"],
                    "hours_overdue": round((reference_time - sla_due).total_seconds() / 3600, 1),
                    "reason": f"SLA missed ({policy_decision})",
                }
            )

        enriched.append(
            {
                "id": email["id"],
                "from_name": sender_name,
                "from_email": sender_email,
                "subject": subject,
                "body": body,
                "received_at": email["received_at"],
                "intent_label": intent,
                "intent_display": INTENT_LABELS[intent],
                "urgency_level": "high" if score >= 80 else "medium" if score >= 60 else "low",
                "priority_score": score,
                "queue": queue,
                "legacy_queue": legacy_queue,
                "policy_decision": policy_decision,
                "followup_risk": followup_risk,
                "intent_confidence": round(intent_confidence, 2),
                "score_factors": score_factors,
                "thread_signals": thread_signals,
                "sla_due_at": sla_due.isoformat().replace("+00:00", "Z"),
                "quote_band": {
                    "service": service_match,
                    "min_usd": quote_range[0] if quote_range else None,
                    "max_usd": quote_range[1] if quote_range else None,
                },
                "client_status": client_status,
                "request_type": request_type,
                "prospect_fit_score": prospect_fit,
                "is_ap": ap_info["is_ap"],
                "ap_type": ap_info["ap_type"],
                "amount_due": ap_info["amount_due"],
                "days_overdue": ap_info["days_overdue"],
                "due_date": ap_info["due_date"],
                "ap_urgency": ap_info["ap_urgency"],
                "human_review_required": human_review_required,
                "vip_tier": "vip" if vip else "standard",
                "blocklist_flag": blocklist,
                "relationship_signal": signal,
                "next_best_action": (
                    "[Call immediately and dispatch]"
                    if queue == "handle_now"
                    else "[Send same-day quote response]"
                    if queue == "today"
                    else "[Draft response and schedule]"
                ),
                "customer": {
                    "known_customer": customer is not None,
                    "total_revenue_usd": customer.total_revenue_usd if customer else 0,
                    "total_jobs": customer.total_jobs if customer else 0,
                },
            }
        )

    enriched.sort(key=lambda item: item["priority_score"], reverse=True)

    queue_counts = {
        "handle_now": sum(1 for item in enriched if item["queue"] == "handle_now"),
        "today": sum(1 for item in enriched if item["queue"] == "today"),
        "can_wait": sum(1 for item in enriched if item["queue"] == "can_wait"),
        "at_risk_followups": len(followups),
    }

    result = {
        "generated_at": reference_time.isoformat().replace("+00:00", "Z"),
        "summary_metrics": {
            "total_emails": len(enriched),
            "emergency_count": sum(1 for item in enriched if item["intent_label"] == "emergency"),
            "quote_request_count": sum(1 for item in enriched if item["intent_label"] == "quote_request"),
            "spam_count": sum(1 for item in enriched if item["intent_label"] == "spam"),
            "avg_priority_score": round(sum(item["priority_score"] for item in enriched) / max(1, len(enriched))),
        },
        "queues": [
            {"queue": "handle_now", "label": "Handle Now", "count": queue_counts["handle_now"]},
            {"queue": "today", "label": "Today", "count": queue_counts["today"]},
            {"queue": "can_wait", "label": "Can Wait", "count": queue_counts["can_wait"]},
            {
                "queue": "at_risk_followups",
                "label": "At-Risk Follow-ups",
                "count": queue_counts["at_risk_followups"],
            },
        ],
        "emails": enriched,
        "followups": followups,
        "assumptions": {
            "data_sources": [
                str(inbox_path),
                str(customers_path),
                str(services_path),
                str(notes_path),
            ],
            "priority_score_scale": "0-100 integer",
            "queue_thresholds": {
                "handle_now": ">=80",
                "today": "60-79",
                "can_wait": "35-59",
                "backlog": "<35",
            },
            "policy_overrides": {
                "known_customer_recovery": "Known customer + repeated unanswered follow-up => handle_now",
                "high_followup_risk": "High follow-up risk floor => today",
                "emergency": "Emergency always handle_now",
            },
            "queue_policy_version": "2026-05-31-v2",
            "note": "Reference time is max(received_at) + 2h for deterministic demo behavior.",
        },
    }

    write_snapshot(output_path, result)
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate command center snapshot from local data files.")
    parser.add_argument("--data-dir", type=Path, default=Path(__file__).resolve().parents[1] / "data")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "output" / "command_center.json")
    parser.add_argument(
        "--frontend-output",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "frontend" / "public" / "command_center.json",
    )

    args = parser.parse_args()
    result = generate_command_center(args.data_dir, args.output)
    write_snapshot(args.frontend_output, result)
    print(
        f"Generated snapshots: {args.output} and {args.frontend_output} "
        f"with {len(result['emails'])} emails."
    )


if __name__ == "__main__":
    main()
