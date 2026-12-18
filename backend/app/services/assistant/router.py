"""Deterministic intent, loan/typo/Hinglish routing, and conversation follow-up resolver."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from app.services.assistant.loan_math import parse_indian_amount_to_paise
from app.services.assistant.periods import ResolvedPeriod, resolve_period
from app.services.income_reconciliation import IST
from app.views.assistant import ActionContext, ConversationState

LOAN_KEYWORDS = ("loan", "emi", "karz", "udhaar", "mortgage", "finance", "claim a loan")
LOAN_DEFAULT_RATE = 9.0
LOAN_DEFAULT_TENURE_MONTHS = 240
LOAN_DEFAULT_BUDGET_SHARE = 40.0

RATE_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(?:%|percent|p\.a\.|pa)\b", re.I)
TENURE_YRS_RE = re.compile(r"\b(\d{1,2})\s*(?:year|years|yr|yrs|saal)\b", re.I)
TENURE_MOS_RE = re.compile(r"\b(\d{1,3})\s*(?:month|months|mahine)\b", re.I)
EXISTING_EMI_RE = re.compile(
    r"(?:already\s+pay|existing\s+emi|current\s+emi|pay\s+emi|emi\s+is|already\s+have)\s*(?:of\s*)?(?:₹|rs\.?|inr)?\s*([0-9][0-9,]*(?:\.\d+)?\s*(?:k|thousand|lakh|lac)?)",
    re.I,
)
BUDGET_SHARE_RE = re.compile(r"(\d{1,2}(?:\.\d+)?)\s*%\s*(?:of\s+(?:monthly\s+)?income|budget|share|emi\s+budget)?", re.I)


@dataclass
class PlannedToolCall:
    name: str
    args: dict[str, Any]


@dataclass
class TurnPlan:
    task: str
    period: ResolvedPeriod
    tool_calls: list[PlannedToolCall] = field(default_factory=list)
    use_provider_tool_loop: bool = True
    loan_offer_only: bool = False
    loan_params: dict[str, Any] | None = None
    clarification_prompt: str | None = None
    force_chart: bool = False
    compare_tenures_mode: bool = False
    actual_emis_mode: bool = False
    weekly_clarify_mode: bool = False
    missing_cost_filter: str | None = None
    second_category_empty: str | None = None
    forged_target_id: int | None = None
    custom_general_answer: str | None = None
    consume_offer: bool = False


def _is_bare_confirmation(lowered: str) -> bool:
    cleaned = re.sub(r"[.!?,]+$", "", lowered.strip())
    return cleaned in {
        "go ahead",
        "yes",
        "yes please",
        "haan",
        "ha",
        "haanji",
        "ok",
        "okay",
        "sure",
        "proceed",
        "kar do",
        "chalo",
        "yes go ahead",
        "theek hai",
    }


def _extract_loan_updates(text: str, base: dict[str, Any] | None = None) -> tuple[dict[str, Any], list[str]]:
    params = dict(base or {})
    changed: list[str] = []
    lowered = text.lower()

    # Check existing EMI update first ("I already pay ₹10,000 EMI")
    emi_m = EXISTING_EMI_RE.search(text)
    if emi_m:
        parsed_emi = parse_indian_amount_to_paise(emi_m.group(1))
        if parsed_emi is not None:
            params["existing_monthly_emis_paise"] = parsed_emi
            params["existing_emi_known"] = True
            params["existing_emi_source"] = "user_declared"
            changed.append("existing_emi")

    # Principal detection if explicit crore/lakh present and not clearly part of existing EMI
    if not emi_m and any(u in lowered for u in ("crore", "cr", "lakh", "lac", "1,00,00,000")):
        p = parse_indian_amount_to_paise(text)
        if p and p >= 10_000_000:  # >= ₹1 lakh
            params["principal_paise"] = p
            changed.append("principal")

    rate_m = RATE_RE.search(text)
    if rate_m:
        val = float(rate_m.group(1))
        if 0.0 <= val <= 60.0 and ("share" not in lowered and "budget" not in lowered):
            params["annual_rate_percent"] = val
            changed.append("rate")

    if "budget" in lowered or "share" in lowered or "allocate" in lowered or "income to all emis" in lowered:
        for m in BUDGET_SHARE_RE.finditer(text):
            val = float(m.group(1))
            if 1.0 <= val <= 100.0:
                params["budget_share_percent"] = val
                changed.append("budget_share")

    yr_m = TENURE_YRS_RE.search(text)
    mo_m = TENURE_MOS_RE.search(text)
    if yr_m and "compare" not in lowered:
        months = int(yr_m.group(1)) * 12
        if 1 <= months <= 600:
            params["tenure_months"] = months
            changed.append("tenure")
    elif mo_m and "compare" not in lowered:
        months = int(mo_m.group(1))
        if 1 <= months <= 600:
            params["tenure_months"] = months
            changed.append("tenure")

    params.setdefault("annual_rate_percent", LOAN_DEFAULT_RATE)
    params.setdefault("tenure_months", LOAN_DEFAULT_TENURE_MONTHS)
    params.setdefault("budget_share_percent", LOAN_DEFAULT_BUDGET_SHARE)
    params.setdefault("existing_monthly_emis_paise", 0)
    params.setdefault("existing_emi_known", False)
    params.setdefault("existing_emi_source", "assumed_zero")
    return params, changed


def _is_period_follow_up(lowered: str) -> bool:
    return any(
        k in lowered
        for k in (
            "what about",
            "how about",
            "and last month",
            "what of",
            "last month?",
            "pichle mahine?",
            "same for",
        )
    )


def plan_turn(
    message: str,
    state: ConversationState,
    *,
    action_context: ActionContext | None = None,
    now_ist: datetime | None = None,
) -> TurnPlan:
    now = now_ist or datetime.now(IST)
    text = message.strip()
    lowered = text.lower()
    has_prior_loan = bool(state.loan_params)
    pending = state.pending_offer

    period = resolve_period(
        text,
        now_ist=now,
        default_month=state.period_month if (_is_period_follow_up(lowered) or "compare" in lowered or "graph" in lowered) else None,
    )

    # 1. Bound confirmation ("Go ahead" / "yes" / "haan") against pending offer
    if _is_bare_confirmation(lowered) or (
        action_context is not None and action_context.chip_id == "loan_go_ahead"
    ):
        if pending and not pending.get("consumed", False) and pending.get("offer_type") == "loan_scenario_estimate":
            assumptions = dict(pending.get("assumptions") or {})
            return TurnPlan(
                task="loan_planning",
                period=period,
                tool_calls=[
                    PlannedToolCall(
                        "calculate_loan_scenario",
                        {
                            "principal_paise": int(assumptions.get("principal_paise", 1_000_000_000)),
                            "annual_rate_percent": float(assumptions.get("annual_rate_percent", LOAN_DEFAULT_RATE)),
                            "tenure_months": int(assumptions.get("tenure_months", LOAN_DEFAULT_TENURE_MONTHS)),
                            "budget_share_percent": float(assumptions.get("budget_share_percent", LOAN_DEFAULT_BUDGET_SHARE)),
                            "existing_monthly_emis_paise": int(assumptions.get("existing_monthly_emis_paise", 0)),
                            "existing_emi_known": bool(assumptions.get("existing_emi_known", False)),
                            "existing_emi_source": assumptions.get("existing_emi_source", "assumed_zero"),
                            "compare_personal_income": True,
                        },
                    )
                ],
                use_provider_tool_loop=False,
                loan_params=assumptions,
                consume_offer=True,
            )
        return TurnPlan(
            task="clarify",
            period=period,
            use_provider_tool_loop=False,
            clarification_prompt=(
                "There is no open proposal to confirm right now. Ask a specific question—for example, "
                "'Where did my money go this month?' or 'Model a ₹1 crore loan at 9% for 20 years'."
            ),
        )

    # Confirmation with assumption tweak ("Go ahead with 15 years")
    if ("go ahead" in lowered or "yes" in lowered) and pending and not pending.get("consumed", False):
        assumptions, _ = _extract_loan_updates(text, pending.get("assumptions"))
        return TurnPlan(
            task="loan_planning",
            period=period,
            tool_calls=[
                PlannedToolCall(
                    "calculate_loan_scenario",
                    {
                        "principal_paise": int(assumptions.get("principal_paise", 1_000_000_000)),
                        "annual_rate_percent": float(assumptions.get("annual_rate_percent", LOAN_DEFAULT_RATE)),
                        "tenure_months": int(assumptions.get("tenure_months", LOAN_DEFAULT_TENURE_MONTHS)),
                        "budget_share_percent": float(assumptions.get("budget_share_percent", LOAN_DEFAULT_BUDGET_SHARE)),
                        "existing_monthly_emis_paise": int(assumptions.get("existing_monthly_emis_paise", 0)),
                        "existing_emi_known": bool(assumptions.get("existing_emi_known", False)),
                        "existing_emi_source": assumptions.get("existing_emi_source", "assumed_zero"),
                        "compare_personal_income": True,
                    },
                )
            ],
            use_provider_tool_loop=False,
            loan_params=assumptions,
            consume_offer=True,
        )

    # 2. General educational question ("What is EMI?")
    if re.match(r"^(?:what is|explain|define|meaning of)\s+(?:an?\s+)?emi\b", lowered):
        return TurnPlan(
            task="general",
            period=period,
            use_provider_tool_loop=False,
            custom_general_answer=(
                "EMI stands for Equated Monthly Instalment—the fixed monthly amount paid toward repaying a loan's "
                "principal plus interest over the chosen tenure. Earlier payments go mostly toward interest, and later "
                "payments reduce principal faster. Share a loan amount, rate, and tenure if you want me to model one against your Kama records."
            ),
        )

    # 3. Ordinal follow-ups ("Show the second one", "Show the second category")
    if ("second category" in lowered or "2nd category" in lowered) and state.displayed_categories:
        if len(state.displayed_categories) < 2:
            first_lbl = state.displayed_categories[0]["label"]
            return TurnPlan(
                task="spending_summary",
                period=period,
                tool_calls=[PlannedToolCall("get_spending", {"month": period.month_str})],
                use_provider_tool_loop=False,
                second_category_empty=first_lbl,
            )
        second_cat = state.displayed_categories[1]["key"]
        return TurnPlan(
            task="transactions_list",
            period=period,
            tool_calls=[
                PlannedToolCall(
                    "find_transactions",
                    {
                        "scope": "auto",
                        "month": period.month_str,
                        "direction": "debit",
                        "category": second_cat,
                        "sort": "largest",
                        "limit": 10,
                    },
                )
            ],
            use_provider_tool_loop=False,
        )

    if any(p in lowered for p in ("second one", "2nd one", "second transaction", "second payment")) and state.displayed_sources:
        if len(state.displayed_sources) >= 2:
            src = state.displayed_sources[1]
            return TurnPlan(
                task="explain_transaction",
                period=period,
                tool_calls=[
                    PlannedToolCall(
                        "explain_transaction",
                        {"transaction_id": src.target_id, "kind": src.kind, "month": period.month_str},
                    )
                ],
                use_provider_tool_loop=False,
            )

    # 4. Seven-day standalone clarification vs defined-target goal gap
    if (
        ("next seven days" in lowered or "next 7 days" in lowered or "over the next week" in lowered or "next one week" in lowered)
        and not any(k in lowered for k in LOAN_KEYWORDS)
    ):
        defined_target = parse_indian_amount_to_paise(text)
        if defined_target:
            return TurnPlan(
                task="goal_gap",
                period=period,
                tool_calls=[
                    PlannedToolCall(
                        "calculate_goal_gap",
                        {"target_paise": defined_target, "horizon_days": 7, "target_kind": "earnings"},
                    )
                ],
                use_provider_tool_loop=True,
            )
        return TurnPlan(
            task="loan_planning",
            period=period,
            use_provider_tool_loop=False,
            weekly_clarify_mode=True,
            loan_params=state.loan_params or {
                "principal_paise": 1_000_000_000,
                "annual_rate_percent": LOAN_DEFAULT_RATE,
                "tenure_months": LOAN_DEFAULT_TENURE_MONTHS,
                "budget_share_percent": LOAN_DEFAULT_BUDGET_SHARE,
                "existing_monthly_emis_paise": 0,
                "existing_emi_known": False,
                "existing_emi_source": "assumed_zero",
            },
        )

    # 5. Loan planning & follow-ups (including screenshot voice transcript with "to on"!)
    is_loan_req = any(k in lowered for k in LOAN_KEYWORDS)
    is_loan_followup = has_prior_loan and any(
        k in lowered
        for k in (
            "already pay",
            "existing emi",
            "actual emi",
            "actual emis",
            "make it ",
            "years",
            "compare 15",
            "budget",
            "tenure",
            "interest",
        )
    )
    if is_loan_req or is_loan_followup:
        # "Show my income history" triggered elsewhere; here handle EMI/tenure comparison/initial offer
        if "actual emi" in lowered or "actual emis" in lowered:
            base = dict(state.loan_params or {"principal_paise": 1_000_000_000})
            return TurnPlan(
                task="loan_planning",
                period=period,
                tool_calls=[
                    PlannedToolCall(
                        "calculate_loan_scenario",
                        {
                            "principal_paise": int(base.get("principal_paise", 1_000_000_000)),
                            "annual_rate_percent": float(base.get("annual_rate_percent", LOAN_DEFAULT_RATE)),
                            "tenure_months": int(base.get("tenure_months", LOAN_DEFAULT_TENURE_MONTHS)),
                            "budget_share_percent": float(base.get("budget_share_percent", LOAN_DEFAULT_BUDGET_SHARE)),
                            "existing_monthly_emis_paise": int(base.get("existing_monthly_emis_paise", 0)),
                            "existing_emi_known": False,
                            "existing_emi_source": "assumed_zero",
                            "compare_personal_income": True,
                        },
                    )
                ],
                use_provider_tool_loop=False,
                actual_emis_mode=True,
                loan_params=base,
            )

        if "compare 15" in lowered or ("compare" in lowered and ("15" in lowered or "25" in lowered or "tenure" in lowered)):
            base = dict(state.loan_params or {"principal_paise": 1_000_000_000})
            return TurnPlan(
                task="loan_planning",
                period=period,
                tool_calls=[
                    PlannedToolCall(
                        "calculate_loan_scenario",
                        {
                            "principal_paise": int(base.get("principal_paise", 1_000_000_000)),
                            "annual_rate_percent": float(base.get("annual_rate_percent", LOAN_DEFAULT_RATE)),
                            "tenure_months": int(base.get("tenure_months", LOAN_DEFAULT_TENURE_MONTHS)),
                            "budget_share_percent": float(base.get("budget_share_percent", LOAN_DEFAULT_BUDGET_SHARE)),
                            "existing_monthly_emis_paise": int(base.get("existing_monthly_emis_paise", 0)),
                            "existing_emi_known": bool(base.get("existing_emi_known", False)),
                            "existing_emi_source": base.get("existing_emi_source", "assumed_zero"),
                            "alternative_tenures_months": [180, 240, 300],
                            "compare_personal_income": True,
                        },
                    )
                ],
                use_provider_tool_loop=True,
                compare_tenures_mode=True,
                loan_params=base,
            )

        if is_loan_followup and has_prior_loan:
            updated, _ = _extract_loan_updates(text, state.loan_params)
            return TurnPlan(
                task="loan_planning",
                period=period,
                tool_calls=[
                    PlannedToolCall(
                        "calculate_loan_scenario",
                        {
                            "principal_paise": int(updated["principal_paise"]),
                            "annual_rate_percent": float(updated["annual_rate_percent"]),
                            "tenure_months": int(updated["tenure_months"]),
                            "budget_share_percent": float(updated["budget_share_percent"]),
                            "existing_monthly_emis_paise": int(updated["existing_monthly_emis_paise"]),
                            "existing_emi_known": bool(updated["existing_emi_known"]),
                            "existing_emi_source": updated["existing_emi_source"],
                            "compare_personal_income": True,
                        },
                    )
                ],
                use_provider_tool_loop=True,
                loan_params=updated,
            )

        # Fresh loan query: check if horizon ("next one week" / "agle hafte") or implicit assumptions
        principal = parse_indian_amount_to_paise(text) or (
            int(state.loan_params["principal_paise"]) if state.loan_params else None
        )
        if principal and (
            period.is_future_horizon
            or ("apply" in lowered)
            or ("to on" in lowered)
            or ("need to earn" in lowered)
            or ("lena hai" in lowered)
        ):
            params, _ = _extract_loan_updates(text, {"principal_paise": principal})
            if period.future_horizon_days:
                params["horizon_days"] = period.future_horizon_days
            # Offer the clear 9% / 20y / 40% scenario BEFORE computing or assuming
            return TurnPlan(
                task="loan_planning",
                period=period,
                use_provider_tool_loop=False,
                loan_offer_only=True,
                loan_params=params,
            )

        if principal:
            params, _ = _extract_loan_updates(text, {"principal_paise": principal})
            return TurnPlan(
                task="loan_planning",
                period=period,
                tool_calls=[
                    PlannedToolCall(
                        "calculate_loan_scenario",
                        {
                            "principal_paise": int(params["principal_paise"]),
                            "annual_rate_percent": float(params["annual_rate_percent"]),
                            "tenure_months": int(params["tenure_months"]),
                            "budget_share_percent": float(params["budget_share_percent"]),
                            "existing_monthly_emis_paise": int(params["existing_monthly_emis_paise"]),
                            "existing_emi_known": bool(params["existing_emi_known"]),
                            "existing_emi_source": params["existing_emi_source"],
                            "compare_personal_income": True,
                        },
                    )
                ],
                use_provider_tool_loop=True,
                loan_params=params,
            )

    # 6. Graph / Chart request ("graph it", "show as chart")
    if any(k in lowered for k in ("graph it", "chart it", "show chart", "visualize", "plot it", "trend chart")):
        prev_task = state.task or "spending_summary"
        if prev_task in ("cashflow_summary", "period_compare"):
            return TurnPlan(
                task="cashflow_summary",
                period=period,
                tool_calls=[PlannedToolCall("get_cashflow", {"month": period.month_str, "months_count": 3})],
                use_provider_tool_loop=True,
                force_chart=True,
            )
        if prev_task == "income_summary":
            return TurnPlan(
                task="income_summary",
                period=period,
                tool_calls=[PlannedToolCall("get_income", {"month": period.month_str, "months_count": 3})],
                use_provider_tool_loop=True,
                force_chart=True,
            )
        return TurnPlan(
            task="spending_summary",
            period=period,
            tool_calls=[PlannedToolCall("get_spending", {"month": period.month_str})],
            use_provider_tool_loop=True,
            force_chart=True,
        )

    # 7. Period Comparison ("Compare last month", "compare with last month", "compare that")
    if any(k in lowered for k in ("compare", " vs ", "versus")):
        metric = "spending"
        if any(k in lowered for k in ("income", "earn")) or (state.task == "income_summary" and "compare" in lowered):
            metric = "income"
        elif any(k in lowered for k in ("cash flow", "cashflow")) or state.task == "cashflow_summary":
            metric = "cashflow"
        cur_m = state.period_month or period.month_str
        return TurnPlan(
            task="period_compare",
            period=period,
            tool_calls=[
                PlannedToolCall(
                    "compare_periods",
                    {
                        "metric": metric,
                        "current_month": cur_m,
                        "prior_month": period.month_str if period.explicit and period.month_str != cur_m else None,
                    },
                )
            ],
            use_provider_tool_loop=True,
        )

    # 8. Balance & Commitments
    if any(k in lowered for k in ("balance", "how much money do i have", "kitna paisa")):
        return TurnPlan(
            task="balance",
            period=period,
            tool_calls=[PlannedToolCall("get_balance", {})],
            use_provider_tool_loop=True,
        )

    if any(k in lowered for k in ("mandate", "autopay", "standing instruction", "bills paid", "pending request", "commitment")):
        return TurnPlan(
            task="commitments",
            period=period,
            tool_calls=[PlannedToolCall("get_commitments", {"month": period.month_str})],
            use_provider_tool_loop=True,
        )

    # 9. Review / Why / Specific transaction ID
    tx_match = re.search(r"(?:#|transaction\s+|tx\s+|id\s*)(\d+)\b", text, re.I)
    if tx_match or any(k in lowered for k in ("review", "circular", "duplicate", "flagged", "explain")) or lowered in ("why", "why?"):
        tid = int(tx_match.group(1)) if tx_match else None
        return TurnPlan(
            task="explain_transaction",
            period=period,
            tool_calls=[
                PlannedToolCall(
                    "explain_transaction",
                    {"transaction_id": tid, "month": period.month_str},
                )
            ],
            use_provider_tool_loop=True,
            forged_target_id=tid,
        )

    # 10. Transactions list: distinguish "latest" vs "largest" carefully!
    if any(k in lowered for k in ("largest", "biggest", "highest", "top ", "sabse bade")):
        lim_m = re.search(r"\b(\d+|five|ten|three)\b", lowered)
        lim_map = {"three": 3, "five": 5, "ten": 10}
        lim = lim_map.get(lim_m.group(1), int(lim_m.group(1)) if lim_m and lim_m.group(1).isdigit() else 5) if lim_m else 5
        return TurnPlan(
            task="transactions_list",
            period=period,
            tool_calls=[
                PlannedToolCall(
                    "find_transactions",
                    {"month": period.month_str, "sort": "largest", "limit": min(25, max(1, lim))},
                )
            ],
            use_provider_tool_loop=True,
        )

    if any(k in lowered for k in ("latest", "recent", "last 5", "last five", "newest", "payments", "transactions")):
        lim_m = re.search(r"\b(\d+|five|ten|three)\b", lowered)
        lim_map = {"three": 3, "five": 5, "ten": 10}
        lim = lim_map.get(lim_m.group(1), int(lim_m.group(1)) if lim_m and lim_m.group(1).isdigit() else 5) if lim_m else 5
        return TurnPlan(
            task="transactions_list",
            period=period,
            tool_calls=[
                PlannedToolCall(
                    "find_transactions",
                    {"month": period.month_str, "sort": "recent", "limit": min(25, max(1, lim))},
                )
            ],
            use_provider_tool_loop=True,
        )

    # 11. Income & Fuel / Cost queries
    cost_filter = None
    for term in ("fuel", "petrol", "diesel", "fabric", "cloth", "supplies", "rent"):
        if re.search(rf"\b{term}\b", lowered):
            cost_filter = term
            break

    if any(k in lowered for k in ("earn", "income", "gross", "net", "profit", "after fuel", "income history", "salary", "delivery", "tailoring")):
        months_cnt = 3 if ("history" in lowered or (period.multi_months and len(period.multi_months) > 1)) else 1
        return TurnPlan(
            task="income_summary",
            period=period,
            tool_calls=[
                PlannedToolCall(
                    "get_income",
                    {"month": period.month_str, "months_count": months_cnt, "cost_filter": cost_filter},
                )
            ],
            use_provider_tool_loop=True,
        )

    # 12. Cashflow vs Spending
    if any(k in lowered for k in ("cash flow", "cashflow", "money in", "money out", "inflow", "outflow", "deposits")):
        months_cnt = len(period.multi_months) if period.multi_months else 1
        return TurnPlan(
            task="cashflow_summary",
            period=period,
            tool_calls=[
                PlannedToolCall(
                    "get_cashflow",
                    {"month": period.month_str, "months_count": months_cnt},
                )
            ],
            use_provider_tool_loop=True,
        )

    if any(k in lowered for k in ("where did my money go", "where did most of my money go", "spending", "spent", "kharcha", "expenses", "most of my money")):
        return TurnPlan(
            task="spending_summary",
            period=period,
            tool_calls=[
                PlannedToolCall(
                    "get_spending",
                    {
                        "month": period.month_str,
                        "start_iso": period.start_utc.isoformat() if period.kind not in ("month", "multi_month") else None,
                        "end_iso": period.end_utc.isoformat() if period.kind not in ("month", "multi_month") else None,
                        "cost_filter": cost_filter,
                    },
                )
            ],
            use_provider_tool_loop=True,
        )

    # 13. Carry over previous task on follow-ups ("What about last month?")
    if _is_period_follow_up(lowered) and state.task and state.task not in ("clarify", "general"):
        prev_task = state.task
        if prev_task == "spending_summary":
            tc = PlannedToolCall("get_spending", {"month": period.month_str})
        elif prev_task == "cashflow_summary":
            tc = PlannedToolCall("get_cashflow", {"month": period.month_str})
        elif prev_task == "income_summary":
            tc = PlannedToolCall("get_income", {"month": period.month_str})
        elif prev_task == "transactions_list":
            tc = PlannedToolCall("find_transactions", {"month": period.month_str, "sort": "recent", "limit": 5})
        elif prev_task == "explain_transaction":
            tc = PlannedToolCall("explain_transaction", {"month": period.month_str})
        else:
            tc = PlannedToolCall("get_spending", {"month": period.month_str})
        return TurnPlan(task=prev_task, period=period, tool_calls=[tc], use_provider_tool_loop=True)

    # 14. Unclassified free-form question: let Gemini function-calling decide tools, or fall back to clarify
    return TurnPlan(
        task="clarify",
        period=period,
        use_provider_tool_loop=True,
        clarification_prompt=(
            f"What would you like to check for {period.label}—your balance, spending breakdown, cash flow, "
            "latest or largest payments, earned income, or a loan EMI estimate?"
        ),
    )
