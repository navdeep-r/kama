"""Indian currency, spoken-text, redaction, and safe output formatting helpers."""

from __future__ import annotations

import re
from decimal import ROUND_HALF_UP, Decimal

HTML_TAG_RE = re.compile(r"<[^>]+>")
ACCOUNT_NUM_RE = re.compile(r"\b(?:acct?|account|a/c)\s*(?:no\.?|#|:)?\s*\d{6,18}\b", re.I)
OTP_PIN_RE = re.compile(r"\b(?:otp|pin|password|passcode|cvv|mpin)\s*(?:is|:|=)?\s*\d{4,8}\b", re.I)
CARD_LONG_DIGITS_RE = re.compile(r"\b(?:\d[ -]*?){12,19}\b")
LONG_REF_RE = re.compile(r"\b(?:utr|rrn|ref(?:erence)?|txn)\s*[:#-]?\s*([A-Z0-9]{8,24})\b", re.I)
NVIDIA_KEY_RE = re.compile(r"\bnvapi-[A-Za-z0-9_-]+\b")


def format_indian_integer(value: int) -> str:
    sign = "-" if value < 0 else ""
    s = str(abs(int(value)))
    if len(s) > 3:
        last3 = s[-3:]
        rest = s[:-3]
        groups: list[str] = []
        while len(rest) > 2:
            groups.append(rest[-2:])
            rest = rest[:-2]
        if rest:
            groups.append(rest)
        grouped = ",".join(reversed(groups)) + "," + last3
    else:
        grouped = s
    return f"{sign}{grouped}"


def format_paise_inr(paise: int) -> str:
    """Format integer paise using Indian numbering without floating-point drift."""
    sign = "-" if paise < 0 else ""
    abs_val = abs(int(paise))
    rupees, rem = divmod(abs_val, 100)
    return f"{sign}₹{format_indian_integer(rupees)}.{rem:02d}"


def format_whole_rupees_inr(paise: int) -> str:
    """Round paise half-up to whole rupees using Indian comma grouping."""
    rounded = int(
        (Decimal(int(paise)) / Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
    )
    return f"{'-' if rounded < 0 else ''}₹{format_indian_integer(abs(rounded))}"


def format_spoken_inr(paise: int) -> str:
    """Format an INR paise figure for natural Indian English/Hinglish speech output."""
    sign = "minus " if paise < 0 else ""
    abs_paise = abs(int(paise))
    rupees, rem = divmod(abs_paise, 100)
    if rem == 0:
        if rupees >= 10_000_000:
            crore = Decimal(rupees) / Decimal(10_000_000)
            if crore == int(crore):
                return f"{sign}{int(crore)} crore rupees"
            return f"{sign}{crore.quantize(Decimal('0.01')).normalize()} crore rupees"
        if rupees >= 100_000 and rupees % 1000 == 0:
            lakh = Decimal(rupees) / Decimal(100_000)
            if lakh == int(lakh):
                return f"{sign}{int(lakh)} lakh rupees"
            return f"{sign}{lakh.quantize(Decimal('0.01')).normalize()} lakh rupees"
        return f"{sign}{format_indian_integer(rupees)} rupees"
    if abs_paise >= 1_000_000:
        rounded_rupees = int(
            (Decimal(abs_paise) / Decimal(100)).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
        )
        return f"{sign}about {format_indian_integer(rounded_rupees)} rupees"
    return f"{sign}{format_indian_integer(rupees)} rupees and {rem} paise"


def format_percent(bps_or_pct: Decimal | float | int, *, places: int = 1) -> str:
    q = Decimal("1") if places == 0 else Decimal("1." + "0" * places)
    d = Decimal(str(bps_or_pct)).quantize(q, rounding=ROUND_HALF_UP)
    txt = f"{d}".rstrip("0").rstrip(".") if "." in f"{d}" else f"{d}"
    return f"{txt}%"


def redact_sensitive_text(text: str) -> str:
    """Redact credentials, account numbers, OTPs, card numbers, and long refs before logging or LLM calls."""
    cleaned = HTML_TAG_RE.sub(" ", text or "")
    cleaned = NVIDIA_KEY_RE.sub("[redacted-api-key]", cleaned)
    cleaned = OTP_PIN_RE.sub("[redacted-code]", cleaned)
    cleaned = ACCOUNT_NUM_RE.sub("[redacted-account]", cleaned)
    cleaned = CARD_LONG_DIGITS_RE.sub(
        lambda m: "[redacted-number]" if sum(c.isdigit() for c in m.group(0)) >= 12 else m.group(0),
        cleaned,
    )
    cleaned = LONG_REF_RE.sub(
        lambda m: f"ref XXXX{m.group(1)[-4:]}",
        cleaned,
    )
    return " ".join(cleaned.split())


def sanitize_plain_text(text: str) -> str:
    """Strip HTML tags and untrusted script/link markup from model or data strings."""
    no_html = HTML_TAG_RE.sub("", text or "")
    no_urls = re.sub(r"https?://\S+", "[link removed]", no_html, flags=re.I)
    no_urls = re.sub(r"javascript:\S*", "", no_urls, flags=re.I)
    return no_urls.strip()
