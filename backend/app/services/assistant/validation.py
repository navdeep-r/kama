"""Strict validation, label-consistency guard, and deterministic structured block rendering."""

from __future__ import annotations

import re
from typing import Any

from pydantic import BaseModel, Field

from app.models.assistant import AssistantPreference
from app.services.assistant.formatting import (
    format_paise_inr,
    format_percent,
    format_spoken_inr,
    format_whole_rupees_inr,
    sanitize_plain_text,
)
from app.services.assistant.periods import ResolvedPeriod
from app.services.assistant.tools import ToolExecutionContext
from app.views.assistant import (
    AssistantBlock,
    BreakdownChartBlock,
    BreakdownItem,
    CalloutBlock,
    ConversationState,
    FollowUpChip,
    LoanScenarioBlock,
    MetricItem,
    ReviewTrailBlock,
    ReviewTrailLeg,
    SourceLink,
    SummaryMetricsBlock,
    TableBlock,
    TableRow,
    TenureComparisonRow,
    TrendChartBlock,
    TrendPoint,
)

RUPEE_AMOUNT_RE = re.compile(r"(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.I)
PERCENT_RE = re.compile(r"([+-]?\d+(?:\.\d+)?)\s*%")

# Label-consistency pairs: if text states `<phrase> ... ₹X` on a clause, X must match metric key
METRIC_LABEL_GUARDS: tuple[tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\bgross\s+earnings?\b[^.\n]{0,45}?(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.I), "gross_earnings"),
    (re.compile(r"\b(?:estimated\s+)?net\s+earnings?\b[^.\n]{0,45}?(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.I), "estimated_net_earnings"),
    (re.compile(r"\bsupported\s+earnings?\b[^.\n]{0,45}?(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.I), "supported_earnings"),
    (re.compile(r"\bmoney\s+in\b[^.\n]{0,40}?(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.I), "money_in"),
    (re.compile(r"\bmoney\s+out\b[^.\n]{0,40}?(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.I), "money_out"),
    (re.compile(r"\btotal\s+balance\b[^.\n]{0,40}?(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.I), "total_balance"),
    (re.compile(r"\bnew\s+(?:monthly\s+)?emi\b[^.\n]{0,40}?(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.I), "monthly_emi"),
    (re.compile(r"\b(?:monthly\s+)?income\s+target\b[^.\n]{0,40}?(?:₹|Rs\.?|INR)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)", re.I), "target_monthly_income"),
)


class ProviderStructuredReply(BaseModel):
    answer: str = Field(min_length=1, max_length=2500)
    spoken_summary: str | None = Field(default=None, max_length=500)
    cited_fact_ids: list[str] = Field(default_factory=list, max_length=12)
    mentioned_amounts_paise: list[int] = Field(default_factory=list, max_length=25)
    clarification_question: str | None = Field(default=None, max_length=300)


def parse_rupees_to_paise(num_str: str) -> int | None:
    cleaned = num_str.replace(",", "")
    if "." in cleaned:
        whole, frac = cleaned.split(".", 1)
        if len(frac) == 1:
            frac = frac + "0"
        elif len(frac) > 2:
            return None
        return int(whole) * 100 + int(frac)
    return int(cleaned) * 100


def _whole_rounded_match(candidate_paise: int, expected_paise: int) -> bool:
    if candidate_paise == abs(expected_paise) or candidate_paise == expected_paise:
        return True
    rounded = ((abs(expected_paise) + 50) // 100) * 100
    return candidate_paise == rounded


def validate_provider_reply(
    reply: ProviderStructuredReply,
    ctx: ToolExecutionContext,
    *,
    allow_general_no_tools: bool = False,
) -> tuple[bool, str | None]:
    """Validate IDs, numbers, percentages, HTML cleanliness, and metric-label binding."""
    answer_clean = sanitize_plain_text(reply.answer)
    if not answer_clean or "<script" in reply.answer.lower() or "http://" in reply.answer.lower() or "https://" in reply.answer.lower():
        return False, "unsafe_markup_or_url"

    if any(fid not in ctx.source_links for fid in reply.cited_fact_ids):
        return False, "forged_source_id"

    if not allow_general_no_tools:
        if any(amt not in ctx.allowed_amounts_paise for amt in reply.mentioned_amounts_paise):
            return False, "ungrounded_mentioned_amount"

        for match in RUPEE_AMOUNT_RE.finditer(answer_clean):
            paise = parse_rupees_to_paise(match.group(1))
            if paise is None or paise not in ctx.allowed_amounts_paise:
                return False, "ungrounded_currency_text"

        if ctx.allowed_percents:
            for p_match in PERCENT_RE.finditer(answer_clean):
                raw_pct = f"{p_match.group(1)}%"
                stripped = raw_pct.lstrip("+").rstrip("0").rstrip(".") + "%" if "." in p_match.group(1) else raw_pct.lstrip("+")
                norm_allowed = {
                    ap.lstrip("+").rstrip("0").rstrip(".") + "%" if "." in ap else ap.lstrip("+")
                    for ap in ctx.allowed_percents
                }
                if stripped not in norm_allowed and raw_pct not in ctx.allowed_percents:
                    return False, "ungrounded_percentage"

        for pattern, metric_key in METRIC_LABEL_GUARDS:
            if metric_key not in ctx.label_metrics:
                continue
            expected_val = ctx.label_metrics[metric_key]
            for m in pattern.finditer(answer_clean):
                paise = parse_rupees_to_paise(m.group(1))
                if paise is None or not _whole_rounded_match(paise, expected_val):
                    return False, f"label_mismatch:{metric_key}"

    return True, None


def _chip(cid: str, label: str, action_text: str, kind: str = "action") -> FollowUpChip:
    return FollowUpChip(id=cid, label=label, action_text=action_text, kind=kind)  # type: ignore[arg-type]


def build_deterministic_output(
    *,
    task: str,
    ctx: ToolExecutionContext,
    period: ResolvedPeriod,
    prev_state: ConversationState,
    prefs: AssistantPreference | None,
    loan_offer_only: bool = False,
    loan_params: dict[str, Any] | None = None,
    clarification_prompt: str | None = None,
    force_chart: bool = False,
    compare_tenures_mode: bool = False,
    actual_emis_mode: bool = False,
    weekly_clarify_mode: bool = False,
    missing_cost_filter: str | None = None,
    second_category_empty: str | None = None,
    forged_target_id: int | None = None,
    custom_general_answer: str | None = None,
) -> dict[str, Any]:
    """Build deterministic prose, spoken_summary, structured blocks, chips, source links, and state."""
    occupation = prefs.occupation if prefs else None
    occ_prefix = f"For your {occupation}, " if occupation else ""

    blocks: list[AssistantBlock] = []
    follow_ups: list[FollowUpChip] = []
    content = ""
    spoken = ""
    clarification_needed = False
    ordered_links = [ctx.source_links[sid] for sid in ctx.ordered_source_ids if sid in ctx.source_links]

    next_state = ConversationState(
        version=prev_state.version + 1,
        task=task,
        scope=prev_state.scope,
        period_month=period.month_str,
        period_start=period.start_utc.isoformat(),
        period_end=period.end_utc.isoformat(),
        period_label=period.label,
        compare_month=period.compare_month,
        compare_start=period.compare_start_utc.isoformat() if period.compare_start_utc else None,
        compare_end=period.compare_end_utc.isoformat() if period.compare_end_utc else None,
        compare_label=period.compare_label,
        filters=dict(prev_state.filters),
        displayed_sources=ordered_links[:12],
        displayed_categories=ctx.categories[:12] if ctx.categories else prev_state.displayed_categories,
        loan_params=loan_params or prev_state.loan_params,
        missing_inputs=[],
        pending_offer=None,
    )

    if weekly_clarify_mode:
        clarification_needed = True
        content = (
            "If you are asking how much you need to earn over the next 7 days, one week's earnings alone cannot establish eligibility for a ₹1 crore loan.\n\n"
            "To calculate a 7-day gap, tell me the exact rupee goal you want to reach over the next seven days (for example, a weekly savings or earnings target), or I can run the 20-year monthly repayment plan for ₹1 crore."
        )
        spoken = "One week of earnings alone cannot qualify for a 1 crore rupee loan. Share a specific 7 day target, or tap Go ahead for the 20 year monthly estimate."
        blocks = [
            CalloutBlock(
                tone="warning",
                title="7-day target vs. loan eligibility",
                body="Lenders evaluate multi-month income stability, existing debt obligations, and credit history—never a single 7-day spike.",
            )
        ]
        follow_ups = [
            _chip("loan_go_ahead", "Run ₹1 Cr estimate", "Go ahead", "action"),
            _chip("show_income", "Show my income history", "Show my income history", "drilldown"),
        ]
        if loan_params:
            next_state.pending_offer = {
                "offer_type": "loan_scenario_estimate",
                "label": "9% p.a., 20 years, 40% EMI budget",
                "assumptions": loan_params,
                "consumed": False,
            }

    elif loan_offer_only and loan_params is not None:
        clarification_needed = True
        principal_str = format_whole_rupees_inr(int(loan_params["principal_paise"]))
        horizon = loan_params.get("horizon_days")
        if horizon:
            content = (
                f"Are you planning to apply for a {principal_str} loan within the next {horizon} days? "
                "One week's earnings alone can't establish eligibility.\n\n"
                "I can estimate the monthly income a repayment plan would require and compare it with your recorded earnings. "
                "Shall I use an example of 9% annual interest over 20 years, with 40% of monthly income allocated to all EMIs?"
            )
            spoken = (
                f"Are you planning to apply for a {format_spoken_inr(int(loan_params['principal_paise']))} loan next week? "
                "One week of earnings alone cannot establish eligibility. Shall I estimate the monthly income needed at 9 percent over 20 years with a 40 percent EMI budget?"
            )
        else:
            content = (
                f"I can estimate the monthly EMI and illustrative income target for a {principal_str} loan and compare it with your recorded earnings.\n\n"
                "Shall I use an example of 9% annual interest over 20 years, with 40% of monthly income allocated to all EMIs?"
            )
            spoken = (
                f"Shall I estimate the monthly EMI and income needed for a {format_spoken_inr(int(loan_params['principal_paise']))} loan at 9 percent over 20 years with a 40 percent EMI budget?"
            )
        blocks = [
            CalloutBlock(
                tone="assumption",
                title="Proposed example scenario",
                body=f"Principal {principal_str} · 9% annual interest · 20 years (240 months) · 40% of monthly income allocated to all EMIs.",
            )
        ]
        follow_ups = [
            _chip("loan_go_ahead", "Go ahead", "Go ahead", "action"),
            _chip("loan_15y", "Use 15 years", "Go ahead with 15 years", "assumption"),
            _chip("show_income", "Show my income history", "Show my income history", "drilldown"),
        ]
        next_state.pending_offer = {
            "offer_type": "loan_scenario_estimate",
            "label": "9% p.a., 20 years, 40% EMI budget",
            "assumptions": loan_params,
            "consumed": False,
        }

    elif task == "loan_planning" and "calculate_loan_scenario" in ctx.results_by_tool:
        res = ctx.results_by_tool["calculate_loan_scenario"]
        emi_approx = res["formatted_monthly_emi_approx"]
        emi_exact = res["formatted_monthly_emi"]
        tgt_approx = res["formatted_target_monthly_income_approx"]
        tgt_exact = res["formatted_target_monthly_income"]
        existing_known = res["existing_emi_known"]
        existing_paise = res["existing_monthly_emis_paise"]
        existing_source = res["existing_emi_source"]
        baseline_str = res["formatted_baseline_monthly_income"]
        shortfall_str = res["formatted_shortfall"]
        tenure_yrs = int(res["tenure_months"]) // 12

        if existing_source == "assumed_zero":
            emi_note = "assuming ₹0 in existing monthly EMIs (unconfirmed—share your actual monthly EMIs to update this)"
            next_state.missing_inputs.append("existing_monthly_emis")
        elif existing_source == "recorded_debt":
            emi_note = f"including {format_whole_rupees_inr(existing_paise)}/mo found in recorded debt payments"
        else:
            emi_note = f"including your {format_whole_rupees_inr(existing_paise)}/mo existing EMIs"

        if actual_emis_mode and not existing_known:
            comp_txt = (
                "No recurring loan EMI debt payments were established from your synced records (mandates and utility bills alone cannot prove a loan EMI). "
                f"This estimate therefore assumes ₹0 existing EMIs; reply with your monthly EMI (for example, 'I already pay ₹10,000 EMI') to update it."
            )
        elif baseline_str and shortfall_str:
            comp_txt = (
                f"Personal comparison: your recorded baseline is {baseline_str}/mo ({res['baseline_period_label']}), "
                f"leaving an illustrative gap of {shortfall_str}/mo."
            )
        else:
            comp_txt = (
                f"Personal comparison: {res['baseline_period_label']}. Share your average monthly income or sync bank SMS + GPay statements for an accurate gap check."
            )
            next_state.missing_inputs.append("monthly_income_baseline")

        if compare_tenures_mode:
            t_lines = [
                f"- {r['tenure_years']} yrs: EMI {r['formatted_monthly_emi']}/mo · Total interest {r['formatted_total_interest']} · Income target {r['formatted_target_monthly_income']}/mo"
                for r in res["tenure_comparisons"]
            ]
            content = (
                f"{occ_prefix}Comparing tenures for a {res['formatted_principal']} loan at {res['annual_rate_percent']} ({res['budget_share_percent']} EMI budget share, {emi_note}):\n"
                + "\n".join(t_lines)
                + f"\n\nLonger tenures reduce monthly EMI ({res['tenure_comparisons'][-1]['formatted_monthly_emi']}/mo at {res['tenure_comparisons'][-1]['tenure_years']} yrs) but increase total interest.\n{comp_txt}"
            )
            spoken = (
                f"Comparing tenures for {format_spoken_inr(res['principal_paise'])}: at {tenure_yrs} years, monthly EMI is {format_spoken_inr(res['monthly_emi_paise'])} "
                f"with an illustrative monthly income target of {format_spoken_inr(res['target_monthly_income_paise'])}."
            )
        else:
            content = (
                f"{occ_prefix}For a {res['formatted_principal']} loan at {res['annual_rate_percent']} over {tenure_yrs} years ({res['tenure_months']} months) "
                f"with {res['budget_share_percent']} of income allocated to EMIs ({emi_note}):\n"
                f"- Estimated new EMI: {emi_approx}/mo ({emi_exact})\n"
                f"- Illustrative monthly income target: {tgt_approx}/mo ({tgt_exact})\n"
                f"- Total interest over {tenure_yrs} years: {res['formatted_total_interest']}\n\n"
                f"{comp_txt}"
            )
            spoken = (
                f"For {format_spoken_inr(res['principal_paise'])} at {res['annual_rate_percent']} over {tenure_yrs} years, "
                f"the estimated EMI is {format_spoken_inr(res['monthly_emi_paise'])} per month, and the illustrative monthly income target is "
                f"{format_spoken_inr(res['target_monthly_income_paise'])} per month."
            )

        if loan_params is not None:
            next_state.loan_params = {
                "principal_paise": res["principal_paise"],
                "annual_rate_percent": float(res["annual_rate_percent"].rstrip("%")),
                "tenure_months": res["tenure_months"],
                "budget_share_percent": float(res["budget_share_percent"].rstrip("%")),
                "existing_monthly_emis_paise": existing_paise,
                "existing_emi_known": existing_known,
                "existing_emi_source": existing_source,
            }

        blocks = [
            SummaryMetricsBlock(
                title="Estimated repayment & target",
                metrics=[
                    MetricItem(label="New monthly EMI", value=f"{emi_approx}/mo", raw_paise=res["monthly_emi_paise"], sublabel=emi_exact, provenance="calculated"),
                    MetricItem(label="Income target", value=f"{tgt_approx}/mo", raw_paise=res["target_monthly_income_paise"], sublabel=f"{res['budget_share_percent']} EMI budget", provenance="calculated"),
                    MetricItem(
                        label="Existing EMIs",
                        value=f"{format_whole_rupees_inr(existing_paise)}/mo",
                        raw_paise=existing_paise,
                        badge="Assumed ₹0" if existing_source == "assumed_zero" else ("Declared" if existing_source == "user_declared" else "Recorded debt"),
                        provenance="assumed" if existing_source == "assumed_zero" else ("user_declared" if existing_source == "user_declared" else "recorded"),
                    ),
                ],
            ),
            LoanScenarioBlock(
                principal_paise=res["principal_paise"],
                formatted_principal=res["formatted_principal"],
                annual_rate_percent=res["annual_rate_percent"],
                tenure_months=res["tenure_months"],
                budget_share_percent=res["budget_share_percent"],
                existing_monthly_emis_paise=existing_paise,
                existing_emi_known=existing_known,
                existing_emi_source=existing_source,
                monthly_emi_paise=res["monthly_emi_paise"],
                formatted_monthly_emi=emi_exact,
                formatted_monthly_emi_approx=emi_approx,
                total_interest_paise=res["total_interest_paise"],
                formatted_total_interest=res["formatted_total_interest"],
                total_repayment_paise=res["total_repayment_paise"],
                formatted_total_repayment=res["formatted_total_repayment"],
                target_monthly_income_paise=res["target_monthly_income_paise"],
                formatted_target_monthly_income=tgt_exact,
                formatted_target_monthly_income_approx=tgt_approx,
                baseline_monthly_income_paise=res["baseline_monthly_income_paise"],
                formatted_baseline_monthly_income=baseline_str,
                baseline_period_label=res["baseline_period_label"],
                baseline_complete_months=res["baseline_complete_months"],
                shortfall_paise=res["shortfall_paise"],
                formatted_shortfall=shortfall_str,
                tenure_comparisons=[TenureComparisonRow(**r) for r in res["tenure_comparisons"]],
                sensitivity_notes=res["sensitivity_notes"],
                disclosures=res["disclosures"],
            ),
        ]
        follow_ups = [
            _chip("cmp_tenures", "Compare 15, 20 and 25 years", "Compare 15, 20 and 25 years", "compare"),
            _chip("actual_emis", "Use my actual EMIs", "Use my actual EMIs", "assumption"),
            _chip("show_income", "Show my income history", "Show my income history", "drilldown"),
        ]

    elif task == "balance" and "get_balance" in ctx.results_by_tool:
        b = ctx.results_by_tool["get_balance"]
        if not b["has_account"]:
            content = "You do not have an active Kama INR account yet. Open an INR account from Home to track your Kama ledger balance."
            spoken = "You do not have an active Kama I N R account yet."
        else:
            content = f"Your current Kama INR balance is {b['formatted_total_balance']} across {b['account_count']} account(s) (as of {b['as_of'][:19].replace('T', ' ')} UTC)."
            spoken = f"Your current Kama balance is {format_spoken_inr(b['total_balance_paise'])}."
            blocks = [
                SummaryMetricsBlock(
                    title="Live Kama Ledger Balance",
                    metrics=[
                        MetricItem(
                            label=acct["nickname"],
                            value=acct["formatted_balance"],
                            raw_paise=acct["balance_paise"],
                            sublabel=f"{acct['masked_number']} · {acct['status']}",
                            provenance="simulated",
                        )
                        for acct in b["accounts"]
                    ],
                )
            ]
        follow_ups = [
            _chip("rec_tx", "Latest 5 payments", "Show my latest five payments", "drilldown"),
            _chip("cf_this", "Cash flow this month", "What was my cash flow this month?", "action"),
        ]

    elif task == "spending_summary" and "get_spending" in ctx.results_by_tool:
        sp = ctx.results_by_tool["get_spending"]
        total = sp["total_spending_paise"]
        cats = sp["categories"]
        if total == 0:
            content = f"No outgoing spending was recorded for {sp['period_label']}."
            spoken = f"No outgoing spending was recorded for {sp['period_label']}."
        else:
            top = cats[0]
            content = (
                f"{occ_prefix}In {sp['period_label']}, your total spending was {sp['formatted_total_spending']}. "
                f"The largest contributor was {top['label']} at {top['formatted_value']} ({top['share_percent']} of spending)."
            )
            spoken = f"In {sp['period_label']}, total spending was {format_spoken_inr(total)}, led by {top['label']} at {format_spoken_inr(top['value_paise'])}."
            blocks = [
                SummaryMetricsBlock(
                    metrics=[
                        MetricItem(label="Total Spending", value=sp["formatted_total_spending"], raw_paise=total, sublabel=sp["period_label"]),
                        MetricItem(label="Largest Category", value=top["formatted_value"], raw_paise=top["value_paise"], sublabel=f"{top['label']} · {top['share_percent']}"),
                    ]
                ),
                BreakdownChartBlock(
                    title="Spending by category",
                    subtitle=sp["period_label"],
                    total_paise=total,
                    formatted_total=sp["formatted_total_spending"],
                    items=[BreakdownItem(**c, filter_action=f"Show transactions for {c['label']}") for c in cats],
                ),
            ]
        if second_category_empty:
            content += f"\n\nNo second category was found beyond {second_category_empty}."
        follow_ups = [
            _chip("cmp_last", "Compare last month", "Compare last month", "compare"),
            _chip("graph_it", "Graph it", "Graph it", "chart"),
        ]
        if len(cats) >= 2:
            follow_ups.append(_chip("second_cat", f"Show {cats[1]['label']}", "Show the second category", "drilldown"))

    elif task == "cashflow_summary" and "get_cashflow" in ctx.results_by_tool:
        cf = ctx.results_by_tool["get_cashflow"]
        latest = cf["latest"]
        series = cf["series"]
        content = (
            f"{occ_prefix}For {cf['period_label']}: Money in was {latest['formatted_money_in']}, "
            f"simulated deposits were {latest['formatted_deposits']}, and Money out was {latest['formatted_money_out']} "
            f"(net change {latest['formatted_net_change']}). Deposits stay separate from earned income."
        )
        spoken = f"In {cf['period_label']}, money in was {format_spoken_inr(latest['money_in_paise'])}, and money out was {format_spoken_inr(latest['money_out_paise'])}."
        blocks = [
            SummaryMetricsBlock(
                metrics=[
                    MetricItem(label="Money In", value=latest["formatted_money_in"], raw_paise=latest["money_in_paise"]),
                    MetricItem(label="Money Out", value=latest["formatted_money_out"], raw_paise=latest["money_out_paise"]),
                    MetricItem(label="Deposits", value=latest["formatted_deposits"], raw_paise=latest["simulated_deposits_paise"], provenance="simulated"),
                    MetricItem(label="Net Change", value=latest["formatted_net_change"], raw_paise=latest["net_change_paise"]),
                ]
            )
        ]
        if force_chart or len(series) > 1:
            blocks.append(
                TrendChartBlock(
                    title="Money in vs. money out",
                    subtitle=cf["period_label"],
                    chart_type="paired_bar",
                    primary_label="Money in",
                    secondary_label="Money out",
                    series=[
                        TrendPoint(
                            label=s["label"],
                            period_key=s["month"],
                            primary_paise=s["money_in_paise"],
                            secondary_paise=s["money_out_paise"],
                            formatted_primary=s["formatted_money_in"],
                            formatted_secondary=s["formatted_money_out"],
                            is_partial=s["is_partial"],
                            is_missing=s["is_missing"],
                        )
                        for s in series
                    ],
                )
            )
        follow_ups = [
            _chip("cmp_last", "Compare last month", "Compare last month", "compare"),
            _chip("graph_cf", "Show 3-month trend", "Show my cash flow for the last 3 months", "chart"),
        ]

    elif task == "transactions_list" and "find_transactions" in ctx.results_by_tool:
        ft = ctx.results_by_tool["find_transactions"]
        items = ft["items"]
        sort_lbl = "largest" if ft["sort"] == "largest" else "latest"
        if not items:
            content = f"No matching transactions were found in {ft['period_label']}."
            spoken = f"No matching transactions were found in {ft['period_label']}."
        else:
            lines = [
                f"{idx + 1}. {it['label']}: {'+' if it['direction'] == 'credit' else '-'}{it['formatted_amount']} ({it['created_at'][:10]})"
                for idx, it in enumerate(items[:5])
            ]
            content = (
                f"Here are your {sort_lbl} {len(items)} recorded transactions in {ft['period_label']} "
                f"(out of {ft['total_count']} matching, totaling {ft['formatted_total_amount']}):\n"
                + "\n".join(lines)
            )
            spoken = f"Your {sort_lbl} transaction was {items[0]['label']} for {format_spoken_inr(items[0]['amount_paise'])}."
            blocks = [
                TableBlock(
                    title=f"{sort_lbl.capitalize()} transactions · {ft['period_label']}",
                    columns=["Transaction", "Date", "Amount"],
                    rows=[
                        TableRow(
                            cells=[
                                it["label"],
                                it["created_at"][:10],
                                f"{'+' if it['direction'] == 'credit' else '-'}{it['formatted_amount']}",
                            ],
                            source_link_id=it["id"],
                        )
                        for it in items
                    ],
                )
            ]
        follow_ups = [
            _chip("flip_sort", "Show largest" if ft["sort"] == "recent" else "Show latest", "Show my 5 largest payments" if ft["sort"] == "recent" else "Show my latest 5 payments", "action"),
        ]
        if len(items) >= 2:
            follow_ups.append(_chip("second_tx", "Explain the 2nd one", "Show the second one", "drilldown"))

    elif (
        task == "income_summary"
        and (income := ctx.results_by_tool.get("get_income")) is not None
        and not income["latest"].get("has_earnings_evidence")
    ):
        month = income["latest"]["month"]
        content = f"I couldn't determine your earnings for {month} from the available records."
        bank = income.get("ledger_cashflow")
        if bank:
            content += " Your Kama ledger has activity for this period. Here's the recorded cash flow."
            blocks = [
                SummaryMetricsBlock(
                    title="Kama ledger cash flow · " + month,
                    metrics=[
                        MetricItem(label=label, value=format_paise_inr(bank[key]), raw_paise=bank[key])
                        for label, key in (
                            ("Money in", "money_in_paise"),
                            ("Deposits", "deposits_paise"),
                            ("Money out", "money_out_paise"),
                        )
                    ],
                )
            ]
        spoken = content
        follow_ups = [
            _chip("cashflow", "Show cash flow", f"Show my cash flow for {month}"),
            _chip("inc_review", "Check review items", f"Show items under review for {month}", "drilldown"),
        ]

    elif task == "income_summary" and "get_income" in ctx.results_by_tool:
        inc = ctx.results_by_tool["get_income"]
        latest = inc["latest"]
        cf_info = inc["cost_filter_info"]
        gross_str = format_paise_inr(latest["gross_earnings_paise"])
        supp_str = format_paise_inr(latest["supported_earnings_paise"])
        cost_str = format_paise_inr(latest["business_costs_paise"])
        net_str = format_paise_inr(latest["estimated_net_earnings_paise"])

        if cf_info and not cf_info["found"]:
            content = (
                f"{occ_prefix}In {latest['month']} (Asia/Kolkata), gross earnings are {gross_str} "
                f"(supported: {supp_str}). No separately identifiable {cf_info['filter']} expenses were found to deduct—label them as Business Cost in Income Graph to track them."
            )
            spoken = f"In {latest['month']}, gross earnings were {format_spoken_inr(latest['gross_earnings_paise'])}. No separate {cf_info['filter']} expenses were recorded."
        elif cf_info and cf_info["found"]:
            content = (
                f"{occ_prefix}In {latest['month']} (Asia/Kolkata), gross earnings are {gross_str}, "
                f"documented {cf_info['filter']} costs are {cf_info['formatted_cost']}, leaving {cf_info['formatted_after_cost']} after {cf_info['filter']} "
                f"(overall estimated net earnings: {net_str})."
            )
            spoken = f"After {format_spoken_inr(cf_info['cost_paise'])} in {cf_info['filter']}, earnings were {format_spoken_inr(cf_info['after_cost_paise'])}."
        else:
            content = (
                f"{occ_prefix}For {latest['month']} (Asia/Kolkata): Gross earnings are {gross_str}, supported earnings are {supp_str}, "
                f"recorded business costs are {cost_str}, and estimated earnings after those costs are {net_str}. "
                f"Non-earning movement ({format_paise_inr(latest['other_movement_total_paise'])}) and items under review ({format_paise_inr(latest['review_total_paise'])}) are excluded."
            )
            if latest["missing_cost_coverage"]:
                content += " Business expense records are missing, so the estimate may overstate net earnings."
            spoken = (
                f"In {latest['month']}, gross earnings were {format_spoken_inr(latest['gross_earnings_paise'])}, "
                f"and estimated net earnings were {format_spoken_inr(latest['estimated_net_earnings_paise'])}."
            )

        blocks = [
            SummaryMetricsBlock(
                title=f"Earned income · {latest['month']} (IST)",
                metrics=[
                    MetricItem(label="Gross Earnings", value=gross_str, raw_paise=latest["gross_earnings_paise"]),
                    MetricItem(label="Supported", value=supp_str, raw_paise=latest["supported_earnings_paise"]),
                    MetricItem(label="Business Costs", value=cost_str, raw_paise=latest["business_costs_paise"]),
                    MetricItem(label="Estimated Net", value=net_str, raw_paise=latest["estimated_net_earnings_paise"], provenance="calculated"),
                ],
            )
        ]
        if latest["sources"]:
            total_src = max(1, sum(s["amount_paise"] for s in latest["sources"]))
            blocks.append(
                BreakdownChartBlock(
                    title="Earnings by source",
                    subtitle=f"{latest['month']} (IST)",
                    total_paise=total_src,
                    formatted_total=gross_str,
                    items=[
                        BreakdownItem(
                            key=s["purpose"],
                            label=s["label"],
                            value_paise=s["amount_paise"],
                            formatted_value=s["formatted_amount"],
                            share_percent=format_percent((s["amount_paise"] * 100) / total_src, places=1),
                            share_bps=round((s["amount_paise"] * 10_000) / total_src),
                        )
                        for s in latest["sources"]
                    ],
                )
            )
        if len(inc["months"]) > 1 or force_chart:
            blocks.append(
                TrendChartBlock(
                    title="Earned income trend",
                    chart_type="line",
                    primary_label="Estimated Net",
                    secondary_label="Gross Earnings",
                    series=[
                        TrendPoint(
                            label=m["month"],
                            period_key=m["month"],
                            primary_paise=m["estimated_net_earnings_paise"] if m.get("has_earnings_evidence") else None,
                            secondary_paise=m["gross_earnings_paise"] if m.get("has_earnings_evidence") else None,
                            formatted_primary=format_paise_inr(m["estimated_net_earnings_paise"]) if m.get("has_earnings_evidence") else "Insufficient earnings records",
                            formatted_secondary=format_paise_inr(m["gross_earnings_paise"]) if m.get("has_earnings_evidence") else None,
                            is_partial=m["is_partial"],
                            is_missing=not m.get("has_earnings_evidence"),
                        )
                        for m in inc["months"]
                    ],
                )
            )
        follow_ups = [
            _chip("inc_cmp", "Compare last month", "Compare my income with last month", "compare"),
            _chip("inc_review", "Check review items", "Why are items under review?", "drilldown"),
        ]

    elif task == "explain_transaction" and "explain_transaction" in ctx.results_by_tool:
        ex = ctx.results_by_tool["explain_transaction"]
        if not ex.get("found"):
            content = f"I could not find transaction #{forged_target_id or ''} on your account."
            spoken = "I could not find that transaction on your account."
        elif ex["kind"] == "income_tx":
            t = ex["transaction"]
            content = (
                f"Income record #{t['id']} is a {t['direction']} of {t['formatted_amount']} classified as {t['purpose'].replace('_', ' ')} "
                f"with evidence '{t['evidence_status'].replace('_', ' ')}' ({t['observation_count']} observation(s); reason: {(t['review_reason'] or t['purpose']).replace('_', ' ')})."
            )
            spoken = f"Record {t['id']} is a {format_spoken_inr(t['amount_paise'])} {t['direction']} marked as {t['purpose'].replace('_', ' ')}."
        elif ex["kind"] == "bank_entry":
            e = ex["entry"]
            content = f"Ledger entry #{e['id']} is a {e['direction']} of {e['formatted_amount']} ({e['category']}: {e['description'] or 'ledger entry'})."
            spoken = f"Ledger entry {e['id']} is {format_spoken_inr(e['amount_paise'])}."
        else:
            items = ex["review_items"]
            flows = ex["circular_flows"]
            if not items:
                content = f"No items are currently under review in {ex['month']} (Asia/Kolkata)."
                spoken = f"No items are under review in {ex['month']}."
            else:
                content = (
                    f"You have {len(items)} item(s) under review in {ex['month']} totaling {ex['formatted_review_total']}. "
                    "Review amounts are kept out of supported earned income until resolved."
                )
                spoken = f"You have {len(items)} items under review totaling {format_spoken_inr(ex['review_total_paise'])}."
                for cf in flows[:2]:
                    blocks.append(
                        ReviewTrailBlock(
                            title=cf["summary"],
                            status=cf["status"],
                            path_nodes=cf["path_nodes"],
                            legs=[ReviewTrailLeg(**leg) for leg in cf["legs"]],
                        )
                    )
        follow_ups = [
            _chip("inc_sum", "Show earned income", "How much did I earn this month?", "action"),
        ]

    elif task == "commitments" and "get_commitments" in ctx.results_by_tool:
        cm = ctx.results_by_tool["get_commitments"]
        content = (
            f"In {cm['month']} (Asia/Kolkata): you have {len(cm['mandates'])} active autopay mandate(s) ({format_paise_inr(cm['mandates_total_paise'])}), "
            f"{len(cm['debt_payments'])} recorded debt payment(s) ({format_paise_inr(cm['recorded_debt_total_paise'])}), "
            f"{len(cm['paid_bills'])} paid bill(s) ({format_paise_inr(cm['bills_total_paise'])}), and {len(cm['open_requests'])} pending payment request(s) ({format_paise_inr(cm['open_requests_total_paise'])}).\n\n"
            f"{cm['note']}"
        )
        spoken = f"You have {len(cm['mandates'])} active autopay mandates and {len(cm['debt_payments'])} recorded debt payments."
        blocks = [
            SummaryMetricsBlock(
                title=f"Commitments & recurring bills · {cm['month']}",
                metrics=[
                    MetricItem(label="Active Mandates", value=format_paise_inr(cm["mandates_total_paise"]), raw_paise=cm["mandates_total_paise"], sublabel=f"{len(cm['mandates'])} scheduled"),
                    MetricItem(label="Recorded Debt EMIs", value=format_paise_inr(cm["recorded_debt_total_paise"]), raw_paise=cm["recorded_debt_total_paise"], sublabel="Confirmed" if cm["existing_loan_emis_known"] else "None recorded"),
                    MetricItem(label="Paid Bills", value=format_paise_inr(cm["bills_total_paise"]), raw_paise=cm["bills_total_paise"], sublabel=f"{len(cm['paid_bills'])} bills"),
                    MetricItem(label="Open Requests", value=format_paise_inr(cm["open_requests_total_paise"]), raw_paise=cm["open_requests_total_paise"], sublabel=f"{len(cm['open_requests'])} pending"),
                ],
            )
        ]

    elif task == "period_compare" and "compare_periods" in ctx.results_by_tool:
        cp = ctx.results_by_tool["compare_periods"]
        current_available = not cp["current_is_missing"]
        prior_available = not cp["prior_is_missing"]
        has_comparison = current_available and prior_available
        cur_str = format_paise_inr(cp["current_paise"]) if current_available else "No records"
        pri_str = "No records" if cp["prior_is_missing"] else format_paise_inr(cp["prior_paise"])
        change = (
            f"{'+' if cp['delta_paise'] > 0 else ''}{format_paise_inr(cp['delta_paise'])}"
            if has_comparison else "Unavailable"
        )
        if has_comparison and cp["change_percent"]:
            change += f" ({cp['change_percent']})"
        content = (
            f"Comparing {cp['primary_label']}: {cp['current_label']} is {cur_str} vs {cp['prior_label']} at {pri_str}. "
        )
        content += f"Net change is {change}." if has_comparison else "A change requires records for both periods."
        spoken = content
        blocks = [
            TrendChartBlock(
                title=f"{cp['primary_label']} comparison",
                chart_type="paired_bar",
                primary_label=cp["primary_label"],
                secondary_label=cp["secondary_label"],
                series=[
                    TrendPoint(
                        label=cp["prior_label"],
                        period_key=cp["prior_month"],
                        primary_paise=None if cp["prior_is_missing"] else cp["prior_paise"],
                        secondary_paise=cp["prior_secondary_paise"] if prior_available else None,
                        formatted_primary=pri_str,
                        formatted_secondary=format_paise_inr(cp["prior_secondary_paise"]) if prior_available and cp["prior_secondary_paise"] is not None else None,
                        is_missing=cp["prior_is_missing"],
                    ),
                    TrendPoint(
                        label=cp["current_label"],
                        period_key=cp["current_month"],
                        primary_paise=cp["current_paise"] if current_available else None,
                        secondary_paise=cp["current_secondary_paise"] if current_available else None,
                        formatted_primary=cur_str,
                        formatted_secondary=format_paise_inr(cp["current_secondary_paise"]) if current_available and cp["current_secondary_paise"] is not None else None,
                        change_paise=cp["delta_paise"] if has_comparison else None,
                        change_percent=cp["change_percent"],
                        is_partial=cp["current_is_partial"],
                        is_missing=cp["current_is_missing"],
                    ),
                ],
            ),
            TableBlock(
                title="Period breakdown",
                columns=["Period", cp["primary_label"], "Change"],
                rows=[
                    TableRow(cells=[cp["prior_label"], pri_str, "Baseline"]),
                    TableRow(
                        cells=[cp["current_label"], cur_str, change],
                        highlight=True,
                    ),
                ],
            ),
        ]
        follow_ups = [
            _chip("graph_cmp", "Show details", f"Show my {cp['metric']} for {cp['current_month']}", "drilldown"),
        ]

    elif task == "goal_gap" and "calculate_goal_gap" in ctx.results_by_tool:
        gg = ctx.results_by_tool["calculate_goal_gap"]
        if not gg["has_usable_baseline"]:
            content = (
                f"To evaluate your {gg['horizon_days']}-day {gg['target_kind']} target of {gg['formatted_target']}, "
                "I need at least one month of recorded income history as a baseline. Import SMS or GPay data or sync your ledger first."
            )
            spoken = f"Share or sync income history so I can measure the gap toward your {format_spoken_inr(gg['target_paise'])} goal."
        else:
            content = (
                f"Against a {gg['horizon_days']}-day target of {gg['formatted_target']} and your recorded monthly baseline of {gg['formatted_baseline']}, "
                f"the remaining gap is {gg['formatted_gap']}. Planning targets are kept separate from observed income."
            )
            spoken = f"Against your {format_spoken_inr(gg['target_paise'])} goal, the gap from your baseline is {format_spoken_inr(gg['gap_paise'])}."

    elif task == "general" and custom_general_answer:
        content = custom_general_answer
        spoken = custom_general_answer

    else:
        clarification_needed = True
        content = clarification_prompt or (
            "I can check your Kama balance, spending breakdown, cash flow, latest or largest transactions, earned income, or model a loan EMI. What would you like to check?"
        )
        spoken = content

    if not spoken:
        spoken = content

    return {
        "content": content,
        "spoken_summary": spoken,
        "blocks": blocks,
        "follow_ups": follow_ups,
        "source_links": ordered_links[:8],
        "clarification_needed": clarification_needed,
        "next_state": next_state,
    }
