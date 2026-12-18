"""Server-owned allowlist of read-only authorized financial tools for Ask Kama."""

from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.controllers.banking import ledger
from app.controllers.dashboard import entry_totals
from app.models import (
    Account,
    BillPayment,
    Entry,
    PaymentMandate,
    PaymentRequest,
)
from app.models.income import IncomeTransaction, TransactionObservation
from app.services.assistant.formatting import (
    format_paise_inr,
    format_percent,
    format_whole_rupees_inr,
    sanitize_plain_text,
)
from app.services.assistant.loan_math import compute_loan_scenario_with_comparisons
from app.services.assistant.periods import ResolvedPeriod, _build_month_period, shift_month_str
from app.services.income_calculation import (
    get_income_graph,
    get_transaction_detail,
    resolve_ist_month_bounds,
)
from app.services.income_reconciliation import IST, sync_simulator_entries
from app.views.assistant import CoverageInfo, SourceLink

logger = logging.getLogger("kama.assistant.tools")


class StrictToolArgs(BaseModel):
    model_config = ConfigDict(extra="forbid")


class GetBalanceArgs(StrictToolArgs):
    pass


class FindTransactionsArgs(StrictToolArgs):
    scope: Literal["auto", "kama_account", "combined"] = "auto"
    month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    start_iso: str | None = Field(default=None, max_length=40)
    end_iso: str | None = Field(default=None, max_length=40)
    direction: Literal["all", "credit", "debit"] = "all"
    min_amount_paise: int | None = Field(default=None, ge=0, le=1_000_000_000_000)
    max_amount_paise: int | None = Field(default=None, ge=0, le=1_000_000_000_000)
    category: str | None = Field(default=None, max_length=64)
    payment_method: str | None = Field(default=None, max_length=32)
    query: str | None = Field(default=None, max_length=80)
    sort: Literal["recent", "largest"] = "recent"
    limit: int = Field(default=5, ge=1, le=25)
    offset: int = Field(default=0, ge=0, le=200)


class GetSpendingArgs(StrictToolArgs):
    scope: Literal["auto", "kama_account", "combined"] = "auto"
    month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    start_iso: str | None = Field(default=None, max_length=40)
    end_iso: str | None = Field(default=None, max_length=40)
    group_by: Literal["category", "day", "week", "month"] = "category"
    cost_filter: str | None = Field(default=None, max_length=40)
    limit_examples: int = Field(default=5, ge=1, le=15)


class GetCashflowArgs(StrictToolArgs):
    month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    start_iso: str | None = Field(default=None, max_length=40)
    end_iso: str | None = Field(default=None, max_length=40)
    months_count: int = Field(default=1, ge=1, le=12)


class GetIncomeArgs(StrictToolArgs):
    month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    months_count: int = Field(default=1, ge=1, le=6)
    cost_filter: str | None = Field(default=None, max_length=40)


class ExplainTransactionArgs(StrictToolArgs):
    transaction_id: int | None = Field(default=None, gt=0)
    kind: Literal["income_tx", "bank_entry"] | None = None
    month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")


class GetCommitmentsArgs(StrictToolArgs):
    month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")


class CalculateLoanScenarioArgs(StrictToolArgs):
    principal_paise: int = Field(gt=0, le=100_000_000_000_000)
    annual_rate_percent: float = Field(default=9.0, ge=0.0, le=60.0)
    tenure_months: int = Field(default=240, ge=1, le=600)
    budget_share_percent: float = Field(default=40.0, gt=0.0, le=100.0)
    existing_monthly_emis_paise: int = Field(default=0, ge=0, le=1_000_000_000_000)
    existing_emi_known: bool = False
    existing_emi_source: Literal["assumed_zero", "user_declared", "recorded_debt"] = "assumed_zero"
    alternative_tenures_months: list[int] = Field(
        default_factory=lambda: [180, 240, 300], max_length=5
    )
    compare_personal_income: bool = True


class ComparePeriodsArgs(StrictToolArgs):
    metric: Literal["spending", "cashflow", "income"] = "spending"
    scope: Literal["auto", "kama_account", "combined"] = "auto"
    current_month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    prior_month: str | None = Field(default=None, pattern=r"^\d{4}-\d{2}$")
    current_start_iso: str | None = Field(default=None, max_length=40)
    current_end_iso: str | None = Field(default=None, max_length=40)
    prior_start_iso: str | None = Field(default=None, max_length=40)
    prior_end_iso: str | None = Field(default=None, max_length=40)


class CalculateGoalGapArgs(StrictToolArgs):
    target_paise: int = Field(gt=0, le=100_000_000_000_000)
    horizon_days: int = Field(default=7, ge=1, le=365)
    target_kind: Literal["earnings", "savings"] = "earnings"
    baseline_months: int = Field(default=1, ge=1, le=6)


TOOL_ARG_MODELS: dict[str, type[StrictToolArgs]] = {
    "get_balance": GetBalanceArgs,
    "find_transactions": FindTransactionsArgs,
    "get_spending": GetSpendingArgs,
    "get_cashflow": GetCashflowArgs,
    "get_income": GetIncomeArgs,
    "explain_transaction": ExplainTransactionArgs,
    "get_commitments": GetCommitmentsArgs,
    "calculate_loan_scenario": CalculateLoanScenarioArgs,
    "compare_periods": ComparePeriodsArgs,
    "calculate_goal_gap": CalculateGoalGapArgs,
}


TOOL_DECLARATIONS: list[dict[str, Any]] = [
    {
        "name": "get_balance",
        "description": "Get the user's current authenticated Kama INR account status and live balance.",
        "parameters": {"type": "object", "properties": {}},
    },
    {
        "name": "find_transactions",
        "description": "Find transactions sorted by 'recent' (timestamp desc) or 'largest' (amount desc), filtered by date, direction, amount, category, payment method, or text query.",
        "parameters": {
            "type": "object",
            "properties": {
                "scope": {"type": "string", "enum": ["auto", "kama_account", "combined"]},
                "month": {"type": "string", "description": "YYYY-MM in Asia/Kolkata"},
                "start_iso": {"type": "string"},
                "end_iso": {"type": "string"},
                "direction": {"type": "string", "enum": ["all", "credit", "debit"]},
                "category": {"type": "string"},
                "min_amount_paise": {"type": "integer"},
                "max_amount_paise": {"type": "integer"},
                "query": {"type": "string"},
                "sort": {"type": "string", "enum": ["recent", "largest"]},
                "limit": {"type": "integer"},
                "offset": {"type": "integer"},
            },
        },
    },
    {
        "name": "get_spending",
        "description": "Get outgoing spending totals, category shares, or documented business costs like fuel for the period.",
        "parameters": {
            "type": "object",
            "properties": {
                "scope": {"type": "string", "enum": ["auto", "kama_account", "combined"]},
                "month": {"type": "string"},
                "start_iso": {"type": "string"},
                "end_iso": {"type": "string"},
                "group_by": {"type": "string", "enum": ["category", "day", "week", "month"]},
                "cost_filter": {"type": "string"},
                "limit_examples": {"type": "integer"},
            },
        },
    },
    {
        "name": "get_cashflow",
        "description": "Get money in, simulated deposits, money out, net change, and multi-month trend series.",
        "parameters": {
            "type": "object",
            "properties": {
                "month": {"type": "string"},
                "start_iso": {"type": "string"},
                "end_iso": {"type": "string"},
                "months_count": {"type": "integer"},
            },
        },
    },
    {
        "name": "get_income",
        "description": "Get gross earnings, supported earnings, business costs, estimated net earnings, other movement, and review items in Asia/Kolkata months.",
        "parameters": {
            "type": "object",
            "properties": {
                "month": {"type": "string"},
                "months_count": {"type": "integer"},
                "cost_filter": {"type": "string"},
            },
        },
    },
    {
        "name": "explain_transaction",
        "description": "Explain a specific income transaction, bank entry, or current items under review / circular flows.",
        "parameters": {
            "type": "object",
            "properties": {
                "transaction_id": {"type": "integer"},
                "kind": {"type": "string", "enum": ["income_tx", "bank_entry"]},
                "month": {"type": "string"},
            },
        },
    },
    {
        "name": "get_commitments",
        "description": "Read active mandates, recorded debt payments, recent paid bills, and pending payment requests.",
        "parameters": {
            "type": "object",
            "properties": {"month": {"type": "string"}},
        },
    },
    {
        "name": "calculate_loan_scenario",
        "description": "Compute reducing-balance monthly EMI, total interest, total repayment, tenure alternatives, and illustrative monthly income target.",
        "parameters": {
            "type": "object",
            "properties": {
                "principal_paise": {"type": "integer"},
                "annual_rate_percent": {"type": "number"},
                "tenure_months": {"type": "integer"},
                "budget_share_percent": {"type": "number"},
                "existing_monthly_emis_paise": {"type": "integer"},
                "existing_emi_known": {"type": "boolean"},
                "existing_emi_source": {
                    "type": "string", "enum": ["assumed_zero", "user_declared", "recorded_debt"]
                },
                "alternative_tenures_months": {"type": "array", "items": {"type": "integer"}},
                "compare_personal_income": {"type": "boolean"},
            },
            "required": ["principal_paise"],
        },
    },
    {
        "name": "compare_periods",
        "description": "Compare spending, cash flow, or earned income across two periods (defaults to equivalent windows).",
        "parameters": {
            "type": "object",
            "properties": {
                "metric": {"type": "string", "enum": ["spending", "cashflow", "income"]},
                "scope": {"type": "string", "enum": ["auto", "kama_account", "combined"]},
                "current_month": {"type": "string"},
                "prior_month": {"type": "string"},
                "current_start_iso": {"type": "string"},
                "current_end_iso": {"type": "string"},
                "prior_start_iso": {"type": "string"},
                "prior_end_iso": {"type": "string"},
            },
        },
    },
    {
        "name": "calculate_goal_gap",
        "description": "Compute an earnings or savings gap against a defined rupee target and horizon using historical baseline.",
        "parameters": {
            "type": "object",
            "properties": {
                "target_paise": {"type": "integer"},
                "horizon_days": {"type": "integer"},
                "target_kind": {"type": "string", "enum": ["earnings", "savings"]},
                "baseline_months": {"type": "integer"},
            },
            "required": ["target_paise"],
        },
    },
]


@dataclass
class ToolTraceItem:
    tool_name: str
    duration_ms: int
    result_count: int
    ok: bool
    error: str | None = None


@dataclass
class ToolExecutionContext:
    owner: str
    now_utc: datetime = field(default_factory=lambda: datetime.now(UTC))
    allowed_amounts_paise: set[int] = field(default_factory=lambda: {0})
    allowed_percents: set[str] = field(default_factory=set)
    label_metrics: dict[str, int] = field(default_factory=dict)
    source_links: dict[str, SourceLink] = field(default_factory=dict)
    ordered_source_ids: list[str] = field(default_factory=list)
    categories: list[dict[str, Any]] = field(default_factory=list)
    results_by_tool: dict[str, Any] = field(default_factory=dict)
    traces: list[ToolTraceItem] = field(default_factory=list)
    cache: dict[str, Any] = field(default_factory=dict)
    coverage: CoverageInfo | None = None
    income_synced: bool = False

    def register_amount(self, paise: int | None, *, label: str | None = None) -> None:
        if paise is None:
            return
        val = int(paise)
        self.allowed_amounts_paise.add(val)
        self.allowed_amounts_paise.add(abs(val))
        # Also allow whole-rupee rounded value in natural prose (e.g., ₹89,972.59 -> ₹89,973)
        whole_rounded = ((abs(val) + 50) // 100) * 100
        self.allowed_amounts_paise.add(whole_rounded)
        if label:
            self.label_metrics[label] = val

    def add_source(self, link: SourceLink) -> None:
        if link.id not in self.source_links:
            self.source_links[link.id] = link
            self.ordered_source_ids.append(link.id)
        self.register_amount(link.amount)


def _parse_iso_dt(raw: str | None, fallback: datetime) -> datetime:
    if not raw:
        return fallback
    try:
        dt = datetime.fromisoformat(raw.replace("Z", "+00:00"))
        return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)
    except ValueError:
        return fallback


def _resolve_bounds(
    month: str | None,
    start_iso: str | None,
    end_iso: str | None,
    default_period: ResolvedPeriod | None,
) -> tuple[str, datetime, datetime, str, bool]:
    if start_iso and end_iso:
        s = _parse_iso_dt(start_iso, datetime.now(UTC) - timedelta(days=30))
        e = _parse_iso_dt(end_iso, datetime.now(UTC))
        if s > e:
            s, e = e, s
        m = e.astimezone(IST).strftime("%Y-%m")
        return m, s, e, f"{s.astimezone(IST).date()} to {e.astimezone(IST).date()} (IST)", False
    if month:
        m_str, s_utc, _, next_utc = resolve_ist_month_bounds(month)
        now_m = datetime.now(IST).strftime("%Y-%m")
        return m_str, s_utc, next_utc, f"{m_str} (Asia/Kolkata)", m_str == now_m
    if default_period is not None:
        return (
            default_period.month_str,
            default_period.start_utc,
            default_period.end_utc,
            default_period.label,
            default_period.is_partial,
        )
    now_m = datetime.now(IST).strftime("%Y-%m")
    m_str, s_utc, _, next_utc = resolve_ist_month_bounds(now_m)
    return m_str, s_utc, next_utc, f"{m_str} (month-to-date, Asia/Kolkata)", True


async def compute_coverage(
    db: AsyncSession,
    owner: str,
    period: ResolvedPeriod,
    *,
    has_incomplete_trail: bool = False,
    partial_evidence_paise: int = 0,
    missing_cost_coverage: bool = False,
) -> CoverageInfo:
    """Compute source coverage strictly aware of both period-level and account-level connected data."""
    all_rows = (
        await db.execute(
            select(TransactionObservation.source_type, func.count(TransactionObservation.id))
            .where(TransactionObservation.owner == owner)
            .group_by(TransactionObservation.source_type)
        )
    ).all()
    all_by_src = {s: int(c) for s, c in all_rows}

    period_rows = (
        await db.execute(
            select(TransactionObservation.source_type, func.count(TransactionObservation.id))
            .where(
                TransactionObservation.owner == owner,
                func.coalesce(TransactionObservation.transaction_at, TransactionObservation.observed_at)
                >= period.start_utc,
                func.coalesce(TransactionObservation.transaction_at, TransactionObservation.observed_at)
                < period.end_utc,
            )
            .group_by(TransactionObservation.source_type)
        )
    ).all()
    period_by_src = {s: int(c) for s, c in period_rows}

    account_exists = (
        await db.scalar(
            select(Account.id).where(Account.owner == owner, Account.currency == "INR").limit(1)
        )
    ) is not None

    connected: list[str] = []
    missing: list[str] = []
    if account_exists or all_by_src.get("bank_simulator", 0) > 0:
        connected.append("kama_ledger")
    if all_by_src.get("bank_sms", 0) > 0:
        connected.append("bank_sms")
    else:
        missing.append("bank_sms")
    if all_by_src.get("gpay_notification", 0) > 0:
        connected.append("gpay_notification")
    else:
        missing.append("gpay_notification")

    parts: list[str] = []
    if "kama_ledger" in connected:
        parts.append("Kama ledger (simulator)")
    if "bank_sms" in connected and "gpay_notification" in connected:
        parts.append("bank SMS & GPay notifications synced")
    elif "bank_sms" in connected:
        parts.append("bank SMS synced (GPay not connected)")
    elif "gpay_notification" in connected:
        parts.append("GPay notifications synced (bank SMS not connected)")
    else:
        parts.append("SMS and GPay imports not connected yet")

    if period_by_src and not (period_by_src.get("bank_sms") or period_by_src.get("gpay_notification")):
        parts.append(f"no SMS/GPay records inside {period.month_str}")
    if partial_evidence_paise > 0:
        parts.append(f"{format_paise_inr(partial_evidence_paise)} notification-only")
    if missing_cost_coverage:
        parts.append("no documented business costs")
    if has_incomplete_trail:
        parts.append("incomplete transfer trail")

    return CoverageInfo(
        sources_connected=connected,
        missing_sources=missing,
        partial_evidence_paise=partial_evidence_paise,
        missing_cost_coverage=missing_cost_coverage,
        has_simulator_data="kama_ledger" in connected,
        has_incomplete_trail=has_incomplete_trail,
        period_label=period.label,
        is_partial_period=period.is_partial,
        summary="; ".join(parts).capitalize() + ".",
    )


async def execute_tool(
    db: AsyncSession,
    ctx: ToolExecutionContext,
    tool_name: str,
    raw_args: dict[str, Any] | None,
    *,
    default_period: ResolvedPeriod | None = None,
) -> dict[str, Any]:
    """Validate tool name + args strictly via Pydantic, check cache, and execute owner-scoped reads."""
    if tool_name not in TOOL_ARG_MODELS:
        raise ValueError(f"Tool '{tool_name}' is not in the authorized read allowlist.")

    model_cls = TOOL_ARG_MODELS[tool_name]
    args = model_cls.model_validate(raw_args or {})
    cache_key = f"{tool_name}:{args.model_dump_json()}"
    if cache_key in ctx.cache:
        return ctx.cache[cache_key]

    t0 = time.perf_counter()
    count = 0
    try:
        needs_income = (
            tool_name in ("get_income", "explain_transaction", "calculate_goal_gap")
            or (isinstance(args, ComparePeriodsArgs) and args.metric == "income")
            or (isinstance(args, CalculateLoanScenarioArgs) and args.compare_personal_income)
        )
        if needs_income and not ctx.income_synced:
            # Refresh the derived records before reading them. Commit the projection
            # so source links remain available after the tool session closes.
            await sync_simulator_entries(db, ctx.owner)
            await db.commit()
            ctx.income_synced = True

        if tool_name == "get_balance":
            res = await _tool_get_balance(db, ctx)
            count = res["account_count"]
        elif tool_name == "find_transactions":
            res = await _tool_find_transactions(db, ctx, args, default_period)  # type: ignore[arg-type]
            count = len(res["items"])
        elif tool_name == "get_spending":
            res = await _tool_get_spending(db, ctx, args, default_period)  # type: ignore[arg-type]
            count = res["item_count"]
        elif tool_name == "get_cashflow":
            res = await _tool_get_cashflow(db, ctx, args, default_period)  # type: ignore[arg-type]
            count = len(res["series"])
        elif tool_name == "get_income":
            res = await _tool_get_income(db, ctx, args, default_period)  # type: ignore[arg-type]
            count = len(res["months"])
        elif tool_name == "explain_transaction":
            res = await _tool_explain_transaction(db, ctx, args, default_period)  # type: ignore[arg-type]
            count = res["item_count"]
        elif tool_name == "get_commitments":
            res = await _tool_get_commitments(db, ctx, args, default_period)  # type: ignore[arg-type]
            count = (
                len(res["mandates"])
                + len(res["debt_payments"])
                + len(res["paid_bills"])
                + len(res["open_requests"])
            )
        elif tool_name == "calculate_loan_scenario":
            res = await _tool_calculate_loan_scenario(db, ctx, args, default_period)  # type: ignore[arg-type]
            count = len(res["tenure_comparisons"])
        elif tool_name == "compare_periods":
            res = await _tool_compare_periods(db, ctx, args, default_period)  # type: ignore[arg-type]
            count = 2
        elif tool_name == "calculate_goal_gap":
            res = await _tool_calculate_goal_gap(db, ctx, args, default_period)  # type: ignore[arg-type]
            count = 1
        else:
            raise ValueError(f"Unsupported tool: {tool_name}")

        dur_ms = int((time.perf_counter() - t0) * 1000)
        ctx.cache[cache_key] = res
        ctx.results_by_tool[tool_name] = res
        ctx.traces.append(ToolTraceItem(tool_name=tool_name, duration_ms=dur_ms, result_count=count, ok=True))
        return res
    except Exception as exc:
        dur_ms = int((time.perf_counter() - t0) * 1000)
        ctx.traces.append(
            ToolTraceItem(
                tool_name=tool_name,
                duration_ms=dur_ms,
                result_count=0,
                ok=False,
                error=type(exc).__name__,
            )
        )
        return {"ok": False, "error": str(exc)}


async def _tool_get_balance(db: AsyncSession, ctx: ToolExecutionContext) -> dict[str, Any]:
    accounts = (
        await db.scalars(
            select(Account)
            .where(Account.owner == ctx.owner, Account.currency == "INR")
            .order_by(Account.id.asc())
        )
    ).all()
    if not accounts:
        return {
            "ok": True,
            "has_account": False,
            "account_count": 0,
            "total_balance_paise": None,
            "as_of": ctx.now_utc.isoformat(),
            "source": "kama_ledger",
            "accounts": [],
        }

    total = sum(int(a.balance) for a in accounts)
    ctx.register_amount(total, label="total_balance")
    acct_list = []
    for a in accounts:
        ctx.register_amount(a.balance)
        acct_list.append(
            {
                "id": a.id,
                "nickname": sanitize_plain_text(a.nickname or "Kama INR"),
                "masked_number": f"•••• {str(a.account_number)[-4:]}",
                "status": a.status,
                "balance_paise": int(a.balance),
                "formatted_balance": format_paise_inr(int(a.balance)),
            }
        )
    return {
        "ok": True,
        "has_account": True,
        "account_count": len(accounts),
        "total_balance_paise": total,
        "formatted_total_balance": format_paise_inr(total),
        "as_of": ctx.now_utc.isoformat(),
        "source": "kama_ledger",
        "accounts": acct_list,
    }


async def _tool_find_transactions(
    db: AsyncSession,
    ctx: ToolExecutionContext,
    args: FindTransactionsArgs,
    default_period: ResolvedPeriod | None,
) -> dict[str, Any]:
    month_str, start_utc, end_utc, period_label, is_partial = _resolve_bounds(
        args.month, args.start_iso, args.end_iso, default_period
    )

    items: list[dict[str, Any]] = []
    if args.scope in ("auto", "kama_account"):
        stmt = ledger(ctx.owner).where(Entry.created_at >= start_utc, Entry.created_at < end_utc)
        if args.direction == "credit":
            stmt = stmt.where(Entry.amount > 0)
        elif args.direction == "debit":
            stmt = stmt.where(Entry.amount < 0)
        if args.category:
            stmt = stmt.where(func.lower(Entry.category) == args.category.strip().lower())
        if args.min_amount_paise is not None:
            stmt = stmt.where(func.abs(Entry.amount) >= args.min_amount_paise)
        if args.max_amount_paise is not None:
            stmt = stmt.where(func.abs(Entry.amount) <= args.max_amount_paise)
        if args.query:
            q = f"%{args.query.strip()}%"
            stmt = stmt.where(Entry.description.ilike(q) | Entry.category.ilike(q))

        rows = (
            await db.execute(
                stmt.order_by(Entry.created_at.desc(), Entry.id.desc()).limit(250)
            )
        ).all()
        for entry, _ref in rows:
            amt = abs(int(entry.amount))
            direction: Literal["credit", "debit"] = "credit" if entry.amount > 0 else "debit"
            lbl = sanitize_plain_text(entry.description or entry.category.replace("_", " ").title())
            items.append(
                {
                    "id": f"bank_entry:{entry.id}",
                    "kind": "bank_entry",
                    "target_id": entry.id,
                    "label": lbl,
                    "category": entry.category,
                    "amount_paise": amt,
                    "formatted_amount": format_paise_inr(amt),
                    "direction": direction,
                    "timestamp": entry.created_at,
                    "source": "kama_ledger",
                }
            )

    if args.scope in ("auto", "combined") and not args.category:
        # Include non-simulator reconciled income transactions (avoid duplicating ledger Entry rows)
        inc_stmt = select(IncomeTransaction).where(
            IncomeTransaction.owner == ctx.owner,
            IncomeTransaction.transaction_at >= start_utc,
            IncomeTransaction.transaction_at < end_utc,
            IncomeTransaction.primary_source != "bank_simulator",
        )
        if args.direction != "all":
            inc_stmt = inc_stmt.where(IncomeTransaction.direction == args.direction)
        if args.min_amount_paise is not None:
            inc_stmt = inc_stmt.where(IncomeTransaction.amount >= args.min_amount_paise)
        if args.max_amount_paise is not None:
            inc_stmt = inc_stmt.where(IncomeTransaction.amount <= args.max_amount_paise)
        if args.query:
            q = f"%{args.query.strip()}%"
            inc_stmt = inc_stmt.where(
                IncomeTransaction.earning_source_label.ilike(q)
                | IncomeTransaction.counterparty_hint.ilike(q)
                | IncomeTransaction.purpose.ilike(q)
            )
        inc_rows = (
            await db.scalars(
                inc_stmt.order_by(IncomeTransaction.transaction_at.desc(), IncomeTransaction.id.desc()).limit(250)
            )
        ).all()
        for tx in inc_rows:
            lbl = sanitize_plain_text(
                tx.earning_source_label or tx.counterparty_hint or tx.purpose.replace("_", " ").title()
            )
            items.append(
                {
                    "id": f"income_tx:{tx.id}",
                    "kind": "income_tx",
                    "target_id": tx.id,
                    "label": lbl,
                    "category": tx.purpose,
                    "amount_paise": int(tx.amount),
                    "formatted_amount": format_paise_inr(int(tx.amount)),
                    "direction": tx.direction,
                    "timestamp": tx.transaction_at,
                    "source": tx.evidence_status,
                }
            )

    if args.sort == "largest":
        items.sort(key=lambda x: (x["amount_paise"], x["timestamp"].timestamp(), x["target_id"]), reverse=True)
    else:
        items.sort(key=lambda x: (x["timestamp"].timestamp(), x["target_id"]), reverse=True)

    total_count = len(items)
    total_paise = sum(x["amount_paise"] for x in items)
    ctx.register_amount(total_paise, label="matching_transactions_total")

    page = items[args.offset : args.offset + args.limit]
    for row in page:
        link = SourceLink(
            id=row["id"],
            kind=row["kind"],
            target_id=row["target_id"],
            label=row["label"],
            amount=row["amount_paise"],
            direction=row["direction"],
            created_at=row["timestamp"],
        )
        ctx.add_source(link)

    return {
        "ok": True,
        "scope": args.scope,
        "sort": args.sort,
        "month": month_str,
        "period_label": period_label,
        "is_partial": is_partial,
        "total_count": total_count,
        "total_amount_paise": total_paise,
        "formatted_total_amount": format_paise_inr(total_paise),
        "items": [
            {
                **{k: v for k, v in r.items() if k != "timestamp"},
                "created_at": r["timestamp"].isoformat(),
            }
            for r in page
        ],
    }


async def _tool_get_spending(
    db: AsyncSession,
    ctx: ToolExecutionContext,
    args: GetSpendingArgs,
    default_period: ResolvedPeriod | None,
) -> dict[str, Any]:
    month_str, start_utc, end_utc, period_label, is_partial = _resolve_bounds(
        args.month, args.start_iso, args.end_iso, default_period
    )
    end_inclusive = end_utc - timedelta(microseconds=1)
    bank_rows = await entry_totals(db, ctx.owner, start_utc, end_inclusive)
    ledger_cats = {cat: int(debit) for cat, _, debit in bank_rows if debit > 0}
    ledger_total = sum(ledger_cats.values())

    # Combined view also captures bank_sms / gpay_notification debits not in ledger
    sms_gpay_debits: list[IncomeTransaction] = []
    if args.scope in ("auto", "combined"):
        sms_gpay_debits = list(
            (
                await db.scalars(
                    select(IncomeTransaction).where(
                        IncomeTransaction.owner == ctx.owner,
                        IncomeTransaction.direction == "debit",
                        IncomeTransaction.transaction_at >= start_utc,
                        IncomeTransaction.transaction_at < end_utc,
                        IncomeTransaction.primary_source != "bank_simulator",
                    )
                )
            ).all()
        )

    categories: dict[str, int] = dict(ledger_cats)
    if sms_gpay_debits and args.scope in ("auto", "combined"):
        for tx in sms_gpay_debits:
            key = tx.earning_source_label or tx.purpose
            categories[key] = categories.get(key, 0) + int(tx.amount)

    total_spending = sum(categories.values())
    ctx.register_amount(total_spending, label="money_out")
    ctx.register_amount(ledger_total, label="ledger_money_out")

    sorted_cats = sorted(categories.items(), key=lambda kv: kv[1], reverse=True)
    ctx.categories = []
    category_rows: list[dict[str, Any]] = []
    for cat_key, val in sorted_cats:
        ctx.register_amount(val)
        share_bps = round((val * 10_000) / total_spending) if total_spending > 0 else 0
        pct_str = format_percent(share_bps / 100, places=1)
        ctx.allowed_percents.add(pct_str)
        ctx.allowed_percents.add(f"{round(share_bps / 100)}%")
        entry_cat = {
            "key": cat_key,
            "label": cat_key.replace("_", " ").title(),
            "value_paise": val,
            "formatted_value": format_paise_inr(val),
            "share_bps": share_bps,
            "share_percent": pct_str,
        }
        ctx.categories.append(entry_cat)
        category_rows.append(entry_cat)

    # Fetch top debit examples
    ex_rows = (
        await db.execute(
            ledger(ctx.owner)
            .where(Entry.amount < 0, Entry.created_at >= start_utc, Entry.created_at < end_utc)
            .order_by(func.abs(Entry.amount).desc(), Entry.created_at.desc(), Entry.id.desc())
            .limit(args.limit_examples)
        )
    ).all()
    for entry, _ref in ex_rows:
        ctx.add_source(
            SourceLink(
                id=f"bank_entry:{entry.id}",
                kind="bank_entry",
                target_id=entry.id,
                label=sanitize_plain_text(entry.description or entry.category.capitalize()),
                amount=abs(int(entry.amount)),
                direction="debit",
                created_at=entry.created_at,
            )
        )
    for tx in sorted(sms_gpay_debits, key=lambda t: t.amount, reverse=True)[: args.limit_examples]:
        ctx.add_source(
            SourceLink(
                id=f"income_tx:{tx.id}",
                kind="income_tx",
                target_id=tx.id,
                label=sanitize_plain_text(tx.earning_source_label or tx.purpose.replace("_", " ").title()),
                amount=int(tx.amount),
                direction="debit",
                created_at=tx.transaction_at,
            )
        )

    cost_filter_result: dict[str, Any] | None = None
    if args.cost_filter:
        cf = args.cost_filter.strip().lower()
        terms = {"fuel", "petrol", "diesel"} if cf in ("fuel", "petrol", "diesel") else {cf}
        matching_income_costs = [
            tx
            for tx in sms_gpay_debits
            if tx.purpose == "business_cost"
            and any(
                t in f"{tx.earning_source_label or ''} {tx.counterparty_hint or ''}".lower()
                for t in terms
            )
        ]
        # Also include income transactions imported from simulator if tagged as business_cost
        sim_cost_rows = (
            await db.scalars(
                select(IncomeTransaction).where(
                    IncomeTransaction.owner == ctx.owner,
                    IncomeTransaction.direction == "debit",
                    IncomeTransaction.purpose == "business_cost",
                    IncomeTransaction.primary_source == "bank_simulator",
                    IncomeTransaction.transaction_at >= start_utc,
                    IncomeTransaction.transaction_at < end_utc,
                )
            )
        ).all()
        for tx in sim_cost_rows:
            if any(
                t in f"{tx.earning_source_label or ''} {tx.counterparty_hint or ''}".lower()
                for t in terms
            ):
                matching_income_costs.append(tx)
        cf_total = sum(int(tx.amount) for tx in matching_income_costs)
        ctx.register_amount(cf_total)
        cost_filter_result = {
            "filter": args.cost_filter,
            "found": len(matching_income_costs) > 0,
            "total_paise": cf_total,
            "formatted_total": format_paise_inr(cf_total),
            "count": len(matching_income_costs),
        }

    return {
        "ok": True,
        "month": month_str,
        "period_label": period_label,
        "is_partial": is_partial,
        "total_spending_paise": total_spending,
        "formatted_total_spending": format_paise_inr(total_spending),
        "ledger_spending_paise": ledger_total,
        "categories": category_rows,
        "cost_filter_result": cost_filter_result,
        "item_count": len(category_rows),
    }


async def _tool_get_cashflow(
    db: AsyncSession,
    ctx: ToolExecutionContext,
    args: GetCashflowArgs,
    default_period: ResolvedPeriod | None,
) -> dict[str, Any]:
    month_str, start_utc, end_utc, period_label, is_partial = _resolve_bounds(
        args.month, args.start_iso, args.end_iso, default_period
    )

    series: list[dict[str, Any]] = []
    if args.months_count > 1:
        months = [shift_month_str(month_str, -(args.months_count - 1 - i)) for i in range(args.months_count)]
    else:
        months = [month_str]

    now_m = datetime.now(IST).strftime("%Y-%m")
    for idx, m in enumerate(months):
        if len(months) == 1 and args.start_iso and args.end_iso:
            s_utc, e_inc, lbl, partial = start_utc, end_utc - timedelta(microseconds=1), period_label, is_partial
        elif len(months) == 1 and default_period is not None and default_period.kind != "month" and not args.month:
            s_utc, e_inc, lbl, partial = (
                default_period.start_utc,
                default_period.end_inclusive_utc,
                default_period.label,
                default_period.is_partial,
            )
        else:
            _, s_utc, e_inc, _ = resolve_ist_month_bounds(m)
            lbl = m
            partial = m == now_m

        rows = await entry_totals(db, ctx.owner, s_utc, e_inc)
        deposits = sum(int(cr) for cat, cr, _ in rows if cat == "deposit")
        incoming = sum(int(cr) for _, cr, _ in rows) - deposits
        outgoing = sum(int(db_amt) for _, _, db_amt in rows)
        net = incoming + deposits - outgoing
        ctx.register_amount(incoming)
        ctx.register_amount(deposits)
        ctx.register_amount(outgoing)
        ctx.register_amount(net)
        series.append(
            {
                "month": m,
                "label": lbl,
                "money_in_paise": incoming,
                "simulated_deposits_paise": deposits,
                "money_out_paise": outgoing,
                "net_change_paise": net,
                "formatted_money_in": format_paise_inr(incoming),
                "formatted_deposits": format_paise_inr(deposits),
                "formatted_money_out": format_paise_inr(outgoing),
                "formatted_net_change": format_paise_inr(net),
                "is_partial": partial,
                "is_missing": (incoming == 0 and deposits == 0 and outgoing == 0),
            }
        )

    latest = series[-1]
    ctx.register_amount(latest["money_in_paise"], label="money_in")
    ctx.register_amount(latest["simulated_deposits_paise"], label="simulated_deposits")
    ctx.register_amount(latest["money_out_paise"], label="money_out")
    ctx.register_amount(latest["net_change_paise"], label="net_change")

    # Add up to 5 ledger links from target window
    rows = (
        await db.execute(
            ledger(ctx.owner)
            .where(Entry.created_at >= start_utc, Entry.created_at < end_utc)
            .order_by(Entry.created_at.desc(), Entry.id.desc())
            .limit(5)
        )
    ).all()
    for entry, _ref in rows:
        ctx.add_source(
            SourceLink(
                id=f"bank_entry:{entry.id}",
                kind="bank_entry",
                target_id=entry.id,
                label=sanitize_plain_text(entry.description or entry.category.capitalize()),
                amount=abs(int(entry.amount)),
                direction="credit" if entry.amount > 0 else "debit",
                created_at=entry.created_at,
            )
        )

    return {
        "ok": True,
        "month": month_str,
        "period_label": period_label,
        "is_partial": is_partial,
        "latest": latest,
        "series": series,
    }


async def _tool_get_income(
    db: AsyncSession,
    ctx: ToolExecutionContext,
    args: GetIncomeArgs,
    default_period: ResolvedPeriod | None,
) -> dict[str, Any]:
    target_month = args.month or (default_period.month_str if default_period else datetime.now(IST).strftime("%Y-%m"))
    months = [shift_month_str(target_month, -(args.months_count - 1 - i)) for i in range(args.months_count)]
    now_m = datetime.now(IST).strftime("%Y-%m")

    month_summaries: list[dict[str, Any]] = []
    latest_graph = None
    for m in months:
        g = await get_income_graph(db, ctx.owner, m, sync_simulator=False)
        latest_graph = g
        s = g.summary
        for val, lbl in (
            (s.total_bank_credits, f"bank_credits_{m}"),
            (s.gross_earnings, f"gross_earnings_{m}"),
            (s.supported_earnings, f"supported_earnings_{m}"),
            (s.unsupported_earnings, f"unsupported_earnings_{m}"),
            (s.business_costs, f"business_costs_{m}"),
            (s.estimated_net_earnings, f"estimated_net_earnings_{m}"),
            (s.other_movement_total, f"other_movement_{m}"),
            (s.review_total, f"review_total_{m}"),
        ):
            ctx.register_amount(val, label=lbl if m == target_month else None)
        month_summaries.append(
            {
                "month": m,
                "is_partial": m == now_m,
                "has_records": s.total_bank_credits > 0 or s.business_costs > 0 or s.review_total > 0,
                "has_earnings_evidence": bool(s.gross_earnings_ids),
                "total_bank_credits_paise": s.total_bank_credits,
                "gross_earnings_paise": s.gross_earnings,
                "supported_earnings_paise": s.supported_earnings,
                "unsupported_earnings_paise": s.unsupported_earnings,
                "business_costs_paise": s.business_costs,
                "estimated_net_earnings_paise": s.estimated_net_earnings,
                "other_movement_total_paise": s.other_movement_total,
                "review_total_paise": s.review_total,
                "household_spending_paise": s.household_spending,
                "debt_payments_paise": s.debt_payments,
                "partial_evidence_coverage": s.partial_evidence_coverage,
                "missing_cost_coverage": s.missing_cost_coverage,
                "sources": [
                    {
                        "label": bucket.label,
                        "purpose": bucket.key,
                        "amount_paise": bucket.amount,
                        "formatted_amount": format_paise_inr(bucket.amount),
                        "transaction_count": len(bucket.transaction_ids),
                    }
                    for bucket in g.earnings_view.sources
                ],
            }
        )

    assert latest_graph is not None
    latest_s = latest_graph.summary
    ctx.register_amount(latest_s.gross_earnings, label="gross_earnings")
    ctx.register_amount(latest_s.supported_earnings, label="supported_earnings")
    ctx.register_amount(latest_s.business_costs, label="business_costs")
    ctx.register_amount(latest_s.estimated_net_earnings, label="estimated_net_earnings")
    ctx.register_amount(latest_s.other_movement_total, label="other_movement_total")
    ctx.register_amount(latest_s.review_total, label="review_total")

    # Add source links from the target month's income graph
    for tx in (
        latest_graph.earnings_view.transactions
        + latest_graph.other_movement_view.transactions
        + latest_graph.review_view.transactions
    )[:10]:
        ctx.add_source(
            SourceLink(
                id=f"income_tx:{tx.id}",
                kind="income_tx",
                target_id=tx.id,
                label=sanitize_plain_text(tx.earning_source_label or tx.purpose.replace("_", " ").title()),
                amount=int(tx.amount),
                direction=tx.direction,
                created_at=tx.transaction_at,
            )
        )

    cost_filter_info: dict[str, Any] | None = None
    if args.cost_filter:
        cf = args.cost_filter.strip().lower()
        terms = {"fuel", "petrol", "diesel"} if cf in ("fuel", "petrol", "diesel") else {cf}
        matches = [
            t
            for t in latest_graph.earnings_view.transactions
            if t.direction == "debit"
            and t.purpose == "business_cost"
            and any(t_word in f"{t.earning_source_label or ''} {t.counterparty_hint or ''}".lower() for t_word in terms)
        ]
        cf_paise = sum(int(t.amount) for t in matches)
        after_cf = latest_s.gross_earnings - cf_paise
        ctx.register_amount(cf_paise)
        ctx.register_amount(after_cf)
        cost_filter_info = {
            "filter": args.cost_filter,
            "found": len(matches) > 0,
            "cost_paise": cf_paise,
            "after_cost_paise": after_cf,
            "formatted_cost": format_paise_inr(cf_paise),
            "formatted_after_cost": format_paise_inr(after_cf),
        }

    # Complete-month average baseline for multi-month lookback (used in loan / trend comparisons)
    complete_months = [
        m for m in month_summaries if not m["is_partial"] and m["has_earnings_evidence"]
    ]
    baseline_avg_net = (
        round(sum(m["estimated_net_earnings_paise"] for m in complete_months) / len(complete_months))
        if complete_months
        else None
    )
    baseline_avg_supported = (
        round(sum(m["supported_earnings_paise"] for m in complete_months) / len(complete_months))
        if complete_months
        else None
    )
    if baseline_avg_net is not None:
        ctx.register_amount(baseline_avg_net, label="baseline_avg_net_earnings")
    if baseline_avg_supported is not None:
        ctx.register_amount(baseline_avg_supported, label="baseline_avg_supported_earnings")

    ledger_cashflow = None
    if not latest_s.gross_earnings_ids:
        bank_rows = await entry_totals(db, ctx.owner, latest_s.period_start, latest_s.period_end)
        if bank_rows:
            ledger_cashflow = {
                "money_in_paise": sum(cr for cat, cr, _ in bank_rows if cat != "deposit"),
                "deposits_paise": sum(cr for cat, cr, _ in bank_rows if cat == "deposit"),
                "money_out_paise": sum(debit for _, _, debit in bank_rows),
            }
    return {
        "ok": True,
        "month": target_month,
        "months": month_summaries,
        "latest": month_summaries[-1],
        "ledger_cashflow": ledger_cashflow,
        "cost_filter_info": cost_filter_info,
        "complete_months_count": len(complete_months),
        "baseline_avg_net_paise": baseline_avg_net,
        "baseline_avg_supported_paise": baseline_avg_supported,
        "circular_flows_count": len(latest_graph.review_view.circular_flows),
        "incomplete_trails_count": sum(
            1 for cf in latest_graph.review_view.circular_flows if cf.status == "incomplete_trail"
        ),
        "review_items": [
            {
                "id": t.id,
                "amount_paise": t.amount,
                "formatted_amount": format_paise_inr(t.amount),
                "purpose": t.purpose,
                "evidence_status": t.evidence_status,
                "review_reason": t.review_reason,
            }
            for t in latest_graph.review_view.transactions[:8]
        ],
        "circular_flows": [
            {
                "status": cf.status,
                "amount_paise": cf.amount,
                "formatted_amount": format_paise_inr(cf.amount),
                "path_nodes": cf.path_nodes,
                "summary": cf.summary,
                "legs": [
                    {
                        "from_party": leg.from_label,
                        "to_party": leg.to_label,
                        "amount_paise": leg.amount,
                        "formatted_amount": format_paise_inr(leg.amount),
                        "timestamp": leg.timestamp.isoformat() if leg.timestamp else None,
                        "source": leg.source or ("missing" if leg.is_missing_leg else "unknown"),
                        "masked_reference": leg.masked_reference,
                        "reason": leg.reason,
                        "is_missing_leg": leg.is_missing_leg,
                    }
                    for leg in cf.legs
                ],
            }
            for cf in latest_graph.review_view.circular_flows[:4]
        ],
    }


async def _tool_explain_transaction(
    db: AsyncSession,
    ctx: ToolExecutionContext,
    args: ExplainTransactionArgs,
    default_period: ResolvedPeriod | None,
) -> dict[str, Any]:
    month_str = args.month or (default_period.month_str if default_period else datetime.now(IST).strftime("%Y-%m"))
    if args.transaction_id is not None and args.kind == "bank_entry":
        row = (
            await db.execute(
                ledger(ctx.owner).where(Entry.id == args.transaction_id)
            )
        ).first()
        if row is None:
            return {"ok": True, "found": False, "item_count": 0, "kind": "bank_entry"}
        entry, ref = row
        amt = abs(int(entry.amount))
        ctx.add_source(
            SourceLink(
                id=f"bank_entry:{entry.id}",
                kind="bank_entry",
                target_id=entry.id,
                label=sanitize_plain_text(entry.description or entry.category.capitalize()),
                amount=amt,
                direction="credit" if entry.amount > 0 else "debit",
                created_at=entry.created_at,
            )
        )
        return {
            "ok": True,
            "found": True,
            "item_count": 1,
            "kind": "bank_entry",
            "entry": {
                "id": entry.id,
                "category": entry.category,
                "description": sanitize_plain_text(entry.description or ""),
                "amount_paise": amt,
                "formatted_amount": format_paise_inr(amt),
                "direction": "credit" if entry.amount > 0 else "debit",
                "created_at": entry.created_at.isoformat(),
                "masked_reference": f"XXXX{str(ref)[-4:]}" if ref else None,
            },
        }

    if args.transaction_id is not None:
        detail = await get_transaction_detail(db, ctx.owner, args.transaction_id)
        if detail is None:
            return {"ok": True, "found": False, "item_count": 0, "kind": "income_tx"}
        ctx.add_source(
            SourceLink(
                id=f"income_tx:{detail.id}",
                kind="income_tx",
                target_id=detail.id,
                label=sanitize_plain_text(detail.earning_source_label or detail.purpose.replace("_", " ").title()),
                amount=int(detail.amount),
                direction=detail.direction,
                created_at=detail.transaction_at,
            )
        )
        return {
            "ok": True,
            "found": True,
            "item_count": 1,
            "kind": "income_tx",
            "transaction": {
                "id": detail.id,
                "amount_paise": detail.amount,
                "formatted_amount": format_paise_inr(detail.amount),
                "direction": detail.direction,
                "purpose": detail.purpose,
                "evidence_status": detail.evidence_status,
                "review_status": detail.review_status,
                "review_reason": detail.review_reason,
                "is_user_corrected": detail.is_user_corrected,
                "observation_count": len(detail.observations),
                "masked_reference": detail.masked_reference,
                "transaction_at": detail.transaction_at.isoformat(),
            },
        }

    # Explain review items & circular flows in month_str
    g = await get_income_graph(db, ctx.owner, month_str, sync_simulator=False)
    for tx in g.review_view.transactions[:8]:
        ctx.add_source(
            SourceLink(
                id=f"income_tx:{tx.id}",
                kind="income_tx",
                target_id=tx.id,
                label=sanitize_plain_text(tx.earning_source_label or tx.purpose.replace("_", " ").title()),
                amount=int(tx.amount),
                direction=tx.direction,
                created_at=tx.transaction_at,
            )
        )
    ctx.register_amount(g.summary.review_total, label="review_total")
    return {
        "ok": True,
        "found": True,
        "kind": "review_overview",
        "month": month_str,
        "item_count": len(g.review_view.transactions),
        "review_total_paise": g.summary.review_total,
        "formatted_review_total": format_paise_inr(g.summary.review_total),
        "review_items": [
            {
                "id": t.id,
                "amount_paise": t.amount,
                "formatted_amount": format_paise_inr(t.amount),
                "purpose": t.purpose,
                "evidence_status": t.evidence_status,
                "review_reason": t.review_reason,
                "transaction_at": t.transaction_at.isoformat(),
            }
            for t in g.review_view.transactions[:6]
        ],
        "circular_flows": [
            {
                "status": cf.status,
                "amount_paise": cf.amount,
                "formatted_amount": format_paise_inr(cf.amount),
                "path_nodes": cf.path_nodes,
                "summary": cf.summary,
                "legs": [
                    {
                        "from_party": leg.from_label,
                        "to_party": leg.to_label,
                        "amount_paise": leg.amount,
                        "formatted_amount": format_paise_inr(leg.amount),
                        "timestamp": leg.timestamp.isoformat() if leg.timestamp else None,
                        "source": leg.source or ("missing" if leg.is_missing_leg else "unknown"),
                        "masked_reference": leg.masked_reference,
                        "reason": leg.reason,
                        "is_missing_leg": leg.is_missing_leg,
                    }
                    for leg in cf.legs
                ],
            }
            for cf in g.review_view.circular_flows[:4]
        ],
    }


async def _tool_get_commitments(
    db: AsyncSession,
    ctx: ToolExecutionContext,
    args: GetCommitmentsArgs,
    default_period: ResolvedPeriod | None,
) -> dict[str, Any]:
    target_month = args.month or (default_period.month_str if default_period else datetime.now(IST).strftime("%Y-%m"))
    _, start_utc, _, next_utc = resolve_ist_month_bounds(target_month)

    mandate_rows = (
        await db.scalars(
            select(PaymentMandate)
            .where(PaymentMandate.owner == ctx.owner, PaymentMandate.status == "active")
            .order_by(PaymentMandate.next_run_at.asc())
        )
    ).all()
    debt_rows = (
        await db.scalars(
            select(IncomeTransaction)
            .where(
                IncomeTransaction.owner == ctx.owner,
                IncomeTransaction.direction == "debit",
                IncomeTransaction.purpose == "debt_payment",
                IncomeTransaction.transaction_at >= start_utc,
                IncomeTransaction.transaction_at < next_utc,
            )
            .order_by(IncomeTransaction.transaction_at.desc())
        )
    ).all()
    bill_rows = (
        await db.scalars(
            select(BillPayment)
            .where(
                BillPayment.owner == ctx.owner,
                BillPayment.created_at >= start_utc,
                BillPayment.created_at < next_utc,
            )
            .order_by(BillPayment.created_at.desc())
            .limit(10)
        )
    ).all()
    req_rows = (
        await db.scalars(
            select(PaymentRequest)
            .where(
                PaymentRequest.payer_username == ctx.owner,
                PaymentRequest.status == "pending",
            )
            .order_by(PaymentRequest.expires_at.asc())
            .limit(10)
        )
    ).all()

    debt_total = sum(int(d.amount) for d in debt_rows)
    mandates_total = sum(int(m.amount) for m in mandate_rows)
    bills_total = sum(int(b.amount) for b in bill_rows)
    open_req_total = sum(int(r.amount) for r in req_rows)

    for v in (debt_total, mandates_total, bills_total, open_req_total):
        ctx.register_amount(v)
    for d in debt_rows[:4]:
        ctx.add_source(
            SourceLink(
                id=f"income_tx:{d.id}",
                kind="income_tx",
                target_id=d.id,
                label=sanitize_plain_text(d.counterparty_hint or "Debt payment"),
                amount=int(d.amount),
                direction="debit",
                created_at=d.transaction_at,
            )
        )

    return {
        "ok": True,
        "month": target_month,
        "recorded_debt_total_paise": debt_total,
        "existing_loan_emis_known": len(debt_rows) > 0,
        "mandates_total_paise": mandates_total,
        "bills_total_paise": bills_total,
        "open_requests_total_paise": open_req_total,
        "mandates": [
            {
                "id": m.id,
                "payee_label": sanitize_plain_text(m.payee_label),
                "amount_paise": int(m.amount),
                "formatted_amount": format_paise_inr(int(m.amount)),
                "frequency": m.frequency,
                "next_run_at": m.next_run_at.isoformat(),
            }
            for m in mandate_rows
        ],
        "debt_payments": [
            {
                "id": d.id,
                "label": sanitize_plain_text(d.counterparty_hint or d.earning_source_label or "Debt payment"),
                "amount_paise": int(d.amount),
                "formatted_amount": format_paise_inr(int(d.amount)),
                "transaction_at": d.transaction_at.isoformat(),
            }
            for d in debt_rows
        ],
        "paid_bills": [
            {
                "id": b.id,
                "biller_name": sanitize_plain_text(b.biller_name),
                "category": b.category,
                "amount_paise": int(b.amount),
                "formatted_amount": format_paise_inr(int(b.amount)),
                "created_at": b.created_at.isoformat(),
            }
            for b in bill_rows
        ],
        "open_requests": [
            {
                "id": r.id,
                "requester": r.requester_username,
                "amount_paise": int(r.amount),
                "formatted_amount": format_paise_inr(int(r.amount)),
                "expires_at": r.expires_at.isoformat(),
            }
            for r in req_rows
        ],
        "note": (
            "Active autopay mandates, utility bills, and pending payment requests are listed separately "
            "and do not by themselves establish existing loan EMIs."
        ),
    }


async def _tool_calculate_loan_scenario(
    db: AsyncSession,
    ctx: ToolExecutionContext,
    args: CalculateLoanScenarioArgs,
    default_period: ResolvedPeriod | None,
) -> dict[str, Any]:
    commitments = await _tool_get_commitments(
        db,
        ctx,
        GetCommitmentsArgs(),
        default_period,
    )

    existing_emis = args.existing_monthly_emis_paise
    emi_known = args.existing_emi_known
    emi_source = args.existing_emi_source
    if not emi_known and commitments["existing_loan_emis_known"]:
        existing_emis = commitments["recorded_debt_total_paise"]
        emi_known = True
        emi_source = "recorded_debt"

    calc = compute_loan_scenario_with_comparisons(
        principal_paise=args.principal_paise,
        annual_rate_percent=args.annual_rate_percent,
        tenure_months=args.tenure_months,
        budget_share_percent=args.budget_share_percent,
        existing_monthly_emis_paise=existing_emis,
        alternative_tenures_months=args.alternative_tenures_months,
    )
    selected = calc["selected"]
    ctx.register_amount(args.principal_paise, label="loan_principal")
    ctx.register_amount(existing_emis, label="existing_monthly_emis")
    ctx.register_amount(selected.monthly_emi_paise, label="monthly_emi")
    ctx.register_amount(selected.target_monthly_income_paise, label="target_monthly_income")
    ctx.register_amount(selected.total_interest_paise, label="total_interest")
    ctx.register_amount(selected.total_repayment_paise, label="total_repayment")
    for amt in calc["extra_allowed_amounts"]:
        ctx.register_amount(amt)
    for pct in (args.annual_rate_percent, args.budget_share_percent, args.annual_rate_percent + 1.0, 50.0, 35.0):
        ctx.allowed_percents.add(format_percent(pct))
        ctx.allowed_percents.add(format_percent(pct, places=0))

    baseline_monthly_paise: int | None = None
    baseline_label: str | None = None
    baseline_complete_months = 0
    shortfall_paise: int | None = None

    if args.compare_personal_income:
        now_m = datetime.now(IST).strftime("%Y-%m")
        prev_complete_end = shift_month_str(now_m, -1)
        inc_hist = await _tool_get_income(
            db,
            ctx,
            GetIncomeArgs(month=prev_complete_end, months_count=3),
            default_period,
        )
        baseline_complete_months = inc_hist["complete_months_count"]
        baseline_monthly_paise = inc_hist["baseline_avg_net_paise"]
        if baseline_monthly_paise is not None:
            complete_names = [m["month"] for m in inc_hist["months"] if m["has_earnings_evidence"]]
            baseline_label = f"Recorded average net ({', '.join(complete_names)} IST)"
            shortfall_paise = max(0, selected.target_monthly_income_paise - baseline_monthly_paise)
            ctx.register_amount(baseline_monthly_paise, label="baseline_monthly_income")
            ctx.register_amount(shortfall_paise, label="loan_income_shortfall")
        else:
            # Check current month partial records for transparent reporting
            curr_inc = await _tool_get_income(
                db, ctx, GetIncomeArgs(month=now_m, months_count=1), default_period
            )
            latest_curr = curr_inc["latest"]
            if latest_curr["has_earnings_evidence"]:
                baseline_label = f"Only partial current-month data ({now_m} IST) is available so far"
            else:
                baseline_label = "No recorded monthly income history is available yet"

    return {
        "ok": True,
        "principal_paise": args.principal_paise,
        "formatted_principal": format_whole_rupees_inr(args.principal_paise),
        "annual_rate_percent": format_percent(args.annual_rate_percent),
        "tenure_months": args.tenure_months,
        "budget_share_percent": format_percent(args.budget_share_percent, places=0),
        "existing_monthly_emis_paise": existing_emis,
        "existing_emi_known": emi_known,
        "existing_emi_source": emi_source,
        "monthly_emi_paise": selected.monthly_emi_paise,
        "formatted_monthly_emi": format_paise_inr(selected.monthly_emi_paise),
        "formatted_monthly_emi_approx": format_whole_rupees_inr(selected.monthly_emi_paise),
        "total_interest_paise": selected.total_interest_paise,
        "formatted_total_interest": format_whole_rupees_inr(selected.total_interest_paise),
        "total_repayment_paise": selected.total_repayment_paise,
        "formatted_total_repayment": format_whole_rupees_inr(selected.total_repayment_paise),
        "target_monthly_income_paise": selected.target_monthly_income_paise,
        "formatted_target_monthly_income": format_paise_inr(selected.target_monthly_income_paise),
        "formatted_target_monthly_income_approx": format_whole_rupees_inr(selected.target_monthly_income_paise),
        "baseline_monthly_income_paise": baseline_monthly_paise,
        "formatted_baseline_monthly_income": format_whole_rupees_inr(baseline_monthly_paise)
        if baseline_monthly_paise is not None
        else None,
        "baseline_period_label": baseline_label,
        "baseline_complete_months": baseline_complete_months,
        "shortfall_paise": shortfall_paise,
        "formatted_shortfall": format_whole_rupees_inr(shortfall_paise) if shortfall_paise is not None else None,
        "tenure_comparisons": [
            {
                "tenure_years": c.tenure_years,
                "tenure_months": c.tenure_months,
                "monthly_emi_paise": c.monthly_emi_paise,
                "formatted_monthly_emi": format_whole_rupees_inr(c.monthly_emi_paise),
                "total_interest_paise": c.total_interest_paise,
                "formatted_total_interest": format_whole_rupees_inr(c.total_interest_paise),
                "target_monthly_income_paise": c.target_monthly_income_paise,
                "formatted_target_monthly_income": format_whole_rupees_inr(c.target_monthly_income_paise),
                "is_selected": c.tenure_months == args.tenure_months,
            }
            for c in calc["comparisons"]
        ],
        "sensitivity_notes": calc["sensitivity_notes"],
        "disclosures": [
            "Excludes processing fees, stamp duty, legal/technical fees, and future floating-rate changes.",
            "Lender eligibility depends on bank policies, credit score, age, and documented income; Kama estimates repayment math only.",
        ],
        "commitments": commitments,
    }


async def _tool_compare_periods(
    db: AsyncSession,
    ctx: ToolExecutionContext,
    args: ComparePeriodsArgs,
    default_period: ResolvedPeriod | None,
) -> dict[str, Any]:
    now_m = datetime.now(IST).strftime("%Y-%m")
    cur_m = args.current_month or (default_period.month_str if default_period else now_m)
    pri_m = args.prior_month or shift_month_str(cur_m, -1)

    if args.current_start_iso and args.current_end_iso and args.prior_start_iso and args.prior_end_iso:
        c_start = _parse_iso_dt(args.current_start_iso, datetime.now(UTC))
        c_end = _parse_iso_dt(args.current_end_iso, datetime.now(UTC))
        p_start = _parse_iso_dt(args.prior_start_iso, datetime.now(UTC))
        p_end = _parse_iso_dt(args.prior_end_iso, datetime.now(UTC))
        c_label = default_period.label if default_period else cur_m
        p_label = (default_period.compare_label if default_period and default_period.compare_label else pri_m)
        c_partial = bool(default_period and default_period.is_partial)
    elif default_period and default_period.month_str == cur_m and default_period.compare_start_utc and default_period.compare_end_utc:
        c_start, c_end = default_period.start_utc, default_period.end_utc
        p_start, p_end = default_period.compare_start_utc, default_period.compare_end_utc
        c_label = default_period.label
        p_label = default_period.compare_label or pri_m
        c_partial = default_period.is_partial
    else:
        _, c_start, _, c_end = resolve_ist_month_bounds(cur_m)
        _, p_start, _, p_end = resolve_ist_month_bounds(pri_m)
        c_label = f"{cur_m} (Asia/Kolkata)"
        p_label = f"{pri_m} (Asia/Kolkata)"
        c_partial = cur_m == now_m

    if args.metric == "income":
        g_cur = await get_income_graph(db, ctx.owner, cur_m, sync_simulator=False)
        g_pri = await get_income_graph(db, ctx.owner, pri_m, sync_simulator=False)
        c_val = int(g_cur.summary.estimated_net_earnings)
        p_val = int(g_pri.summary.estimated_net_earnings)
        c_sec = int(g_cur.summary.gross_earnings)
        p_sec = int(g_pri.summary.gross_earnings)
        p_missing = not g_pri.summary.gross_earnings_ids
        c_missing = not g_cur.summary.gross_earnings_ids
        primary_label, secondary_label = "Estimated Net Earnings", "Gross Earnings"
    elif args.metric == "cashflow":
        c_rows = await entry_totals(db, ctx.owner, c_start, c_end - timedelta(microseconds=1))
        p_rows = await entry_totals(db, ctx.owner, p_start, p_end - timedelta(microseconds=1))
        c_in = sum(int(cr) for cat, cr, _ in c_rows if cat != "deposit")
        c_out = sum(int(d) for _, _, d in c_rows)
        p_in = sum(int(cr) for cat, cr, _ in p_rows if cat != "deposit")
        p_out = sum(int(d) for _, _, d in p_rows)
        c_val, c_sec = c_in, c_out
        p_val, p_sec = p_in, p_out
        p_missing = len(p_rows) == 0
        c_missing = len(c_rows) == 0
        primary_label, secondary_label = "Money In", "Money Out"
    else:
        sp_cur = await _tool_get_spending(
            db,
            ctx,
            GetSpendingArgs(
                scope=args.scope,
                month=cur_m,
                start_iso=c_start.isoformat(),
                end_iso=c_end.isoformat(),
            ),
            default_period,
        )
        sp_pri = await _tool_get_spending(
            db,
            ctx,
            GetSpendingArgs(
                scope=args.scope,
                month=pri_m,
                start_iso=p_start.isoformat(),
                end_iso=p_end.isoformat(),
            ),
            default_period,
        )
        c_val = int(sp_cur["total_spending_paise"])
        p_val = int(sp_pri["total_spending_paise"])
        c_sec, p_sec = None, None
        p_missing = p_val == 0
        c_missing = c_val == 0
        primary_label, secondary_label = "Total Spending", None

    delta = c_val - p_val
    pct_str: str | None = None
    if not p_missing and not c_missing and p_val != 0:
        pct_val = ((c_val - p_val) / abs(p_val)) * 100
        pct_str = format_percent(pct_val, places=1)
        ctx.allowed_percents.add(pct_str.lstrip("+"))

    for v in (c_val, p_val, delta, c_sec, p_sec):
        ctx.register_amount(v)

    return {
        "ok": True,
        "metric": args.metric,
        "primary_label": primary_label,
        "secondary_label": secondary_label,
        "current_month": cur_m,
        "prior_month": pri_m,
        "current_label": c_label,
        "prior_label": p_label,
        "current_paise": c_val,
        "prior_paise": p_val,
        "current_secondary_paise": c_sec,
        "prior_secondary_paise": p_sec,
        "delta_paise": delta,
        "change_percent": pct_str,
        "prior_is_missing": p_missing,
        "current_is_missing": c_missing,
        "current_is_partial": c_partial,
    }


async def _tool_calculate_goal_gap(
    db: AsyncSession,
    ctx: ToolExecutionContext,
    args: CalculateGoalGapArgs,
    default_period: ResolvedPeriod | None,
) -> dict[str, Any]:
    now_m = datetime.now(IST).strftime("%Y-%m")
    inc = await _tool_get_income(
        db,
        ctx,
        GetIncomeArgs(month=now_m, months_count=args.baseline_months),
        default_period,
    )
    baseline_paise = inc["baseline_avg_net_paise"]
    if baseline_paise is None:
        latest = inc["latest"]
        baseline_paise = int(latest["estimated_net_earnings_paise"]) if latest["has_earnings_evidence"] else None

    ctx.register_amount(args.target_paise, label="goal_target")
    gap_paise = (
        max(0, args.target_paise - baseline_paise)
        if baseline_paise is not None
        else None
    )
    if baseline_paise is not None:
        ctx.register_amount(baseline_paise, label="goal_baseline")
    if gap_paise is not None:
        ctx.register_amount(gap_paise, label="goal_gap")

    return {
        "ok": True,
        "target_paise": args.target_paise,
        "formatted_target": format_paise_inr(args.target_paise),
        "horizon_days": args.horizon_days,
        "target_kind": args.target_kind,
        "baseline_paise": baseline_paise,
        "formatted_baseline": format_paise_inr(baseline_paise) if baseline_paise is not None else None,
        "gap_paise": gap_paise,
        "formatted_gap": format_paise_inr(gap_paise) if gap_paise is not None else None,
        "has_usable_baseline": baseline_paise is not None,
    }
