"""Clean 3-phase orchestrator with short DB transactions, reservations, safe traces, and tool grounding."""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import delete, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.database.session import Session
from app.models.assistant import (
    AssistantConversation,
    AssistantMessage,
    AssistantPreference,
    AssistantTurnReservation,
)
from app.models.sessions import LoginSession
from app.services.assistant.periods import ResolvedPeriod
from app.services.assistant.provider import run_nvidia_tool_loop
from app.services.assistant.router import TurnPlan, plan_turn
from app.services.assistant.tools import (
    ToolExecutionContext,
    compute_coverage,
    execute_tool,
)
from app.services.assistant.validation import (
    build_deterministic_output,
)
from app.services.assistant_context import detect_memory_candidate
from app.views.assistant import (
    AssistantBlock,
    AssistantChatRequest,
    AssistantChatResponse,
    AssistantHistoryResponse,
    AssistantMessageItem,
    AssistantPreferenceUpdate,
    AssistantPreferencesResponse,
    ConversationState,
    CoverageInfo,
    FollowUpChip,
    MemorySuggestion,
    SourceLink,
)

logger = logging.getLogger("kama.assistant.trace")
RESERVATION_TTL = timedelta(seconds=45)


class AssistantProviderError(HTTPException):
    def __init__(self, reason: str | None):
        if reason in {"provider_http_402", "provider_http_429"}:
            super().__init__(status_code=429, detail="Sorry, the credit limit has been reached for today.")
        elif reason == "provider_timeout":
            super().__init__(status_code=504, detail="Sorry, Ask Kama took too long to reply. Please try again.")
        else:
            super().__init__(status_code=502, detail="Sorry, Ask Kama couldn't complete that reply. Please try again.")


def message_to_item(msg: AssistantMessage) -> AssistantMessageItem:
    links = [SourceLink.model_validate(raw) for raw in (msg.source_links_json or [])]
    mem = (
        MemorySuggestion.model_validate(msg.memory_suggestion_json)
        if msg.memory_suggestion_json
        else None
    )
    follow_ups = [FollowUpChip.model_validate(f) for f in (msg.follow_ups_json or [])]
    coverage = (
        CoverageInfo.model_validate(msg.coverage_json)
        if msg.coverage_json
        else None
    )
    return AssistantMessageItem.model_validate(
        {
            "id": msg.id,
            "role": msg.role,
            "content": msg.content,
            "client_message_id": msg.client_message_id,
            "resolved_intent": msg.resolved_intent,
            "period_month": msg.period_month,
            "period_start": msg.period_start,
            "period_end": msg.period_end,
            "coverage_note": msg.coverage_note,
            "used_fallback": msg.used_fallback,
            "clarification_needed": msg.clarification_needed,
            "source_links": links,
            "memory_suggestion": mem,
            "structured_payload_version": msg.structured_payload_version,
            "blocks": msg.blocks_json or [],
            "follow_ups": follow_ups,
            "spoken_summary": msg.spoken_summary,
            "coverage": coverage,
            "as_of": msg.as_of,
            "result_ref": msg.result_ref,
            "created_at": msg.created_at,
        }
    )


async def _load_existing_pair(
    db: AsyncSession, owner: str, client_message_id: str
) -> AssistantChatResponse | None:
    pair = (
        await db.scalars(
            select(AssistantMessage)
            .where(
                AssistantMessage.owner == owner,
                AssistantMessage.client_message_id == client_message_id,
            )
            .order_by(AssistantMessage.id.asc())
        )
    ).all()
    user_msg = next((m for m in pair if m.role == "user"), None)
    asst_msg = next((m for m in pair if m.role == "assistant"), None)
    if user_msg is not None and asst_msg is not None:
        return AssistantChatResponse(
            user_message=message_to_item(user_msg),
            assistant_message=message_to_item(asst_msg),
        )
    return None


async def handle_chat_turn(
    db: AsyncSession,
    owner: str,
    body: AssistantChatRequest,
    *,
    session_id: Any = None,
) -> AssistantChatResponse:
    req_id = uuid4().hex[:12]
    start_ts = time.perf_counter()

    # ── PHASE 1: Short atomic reservation & snapshot load ──
    conv = await db.scalar(
        select(AssistantConversation).where(AssistantConversation.owner == owner)
    )
    if conv is None:
        await db.execute(
            pg_insert(AssistantConversation)
            .values(owner=owner)
            .on_conflict_do_nothing(index_elements=["owner"])
        )
        conv = await db.scalar(
            select(AssistantConversation).where(AssistantConversation.owner == owner)
        )
    assert conv is not None

    if body.client_message_id:
        existing = await _load_existing_pair(db, owner, body.client_message_id)
        if existing is not None:
            await db.commit()
            return existing

        now_utc = datetime.now(UTC)
        inserted = await db.execute(
            pg_insert(AssistantTurnReservation)
            .values(
                owner=owner,
                client_message_id=body.client_message_id,
                conversation_id=conv.id,
                clear_generation=conv.clear_generation,
                status="pending",
                expires_at=now_utc + RESERVATION_TTL,
            )
            .on_conflict_do_nothing(index_elements=["owner", "client_message_id"])
            .returning(AssistantTurnReservation.id)
        )
        acquired = inserted.scalar_one_or_none()
        await db.commit()

        if acquired is None:
            # Concurrent duplicate retry in flight: poll briefly until finished (never hold DB lock)
            for _ in range(80):
                await asyncio.sleep(0.15)
                async with Session() as poll_db:
                    replay = await _load_existing_pair(poll_db, owner, body.client_message_id)
                    if replay is not None:
                        return replay
                    res_row = await poll_db.scalar(
                        select(AssistantTurnReservation).where(
                            AssistantTurnReservation.owner == owner,
                            AssistantTurnReservation.client_message_id == body.client_message_id,
                        )
                    )
                    if res_row is None or res_row.status == "failed" or res_row.expires_at < datetime.now(UTC):
                        break
            # Re-check one last time or fall through safely after cleaning stale reservation
            async with Session.begin() as retry_db:
                replay = await _load_existing_pair(retry_db, owner, body.client_message_id)
                if replay is not None:
                    return replay
                await retry_db.execute(
                    delete(AssistantTurnReservation).where(
                        AssistantTurnReservation.owner == owner,
                        AssistantTurnReservation.client_message_id == body.client_message_id,
                        AssistantTurnReservation.status != "completed",
                    )
                )
    else:
        await db.commit()

    # Load immutable snapshot inputs for Phase 2 in a short read
    async with Session() as read_db:
        conv_snap = await read_db.scalar(
            select(AssistantConversation).where(AssistantConversation.owner == owner)
        )
        if conv_snap is None:
            raise HTTPException(409, "Conversation unavailable.")
        conv_id = conv_snap.id
        expected_clear_gen = conv_snap.clear_generation
        expected_state_ver = conv_snap.state_version
        state = (
            ConversationState.model_validate(conv_snap.state_json)
            if conv_snap.state_json
            else ConversationState()
        )
        prefs = await read_db.scalar(
            select(AssistantPreference).where(AssistantPreference.owner == owner)
        )
        recent_rows = (
            await read_db.scalars(
                select(AssistantMessage)
                .where(
                    AssistantMessage.conversation_id == conv_id,
                    AssistantMessage.owner == owner,
                )
                .order_by(AssistantMessage.created_at.desc(), AssistantMessage.id.desc())
                .limit(6)
            )
        ).all()
        recent_turns = [
            {"role": m.role, "content": m.content[:400]}
            for m in reversed(recent_rows)
        ]

    # ── PHASE 2: Routing, Tool Execution, NVIDIA Loop & Validation (NO open DB tx across HTTP!) ──
    plan = plan_turn(body.message, state, action_context=body.action_context)
    memory_suggestion, ephemeral_prefs = detect_memory_candidate(body.message, prefs)
    effective_prefs = prefs
    if ephemeral_prefs:
        effective_prefs = AssistantPreference(
            owner=owner,
            occupation=ephemeral_prefs.get("occupation") or (prefs.occupation if prefs else None),
            financial_goal=ephemeral_prefs.get("financial_goal") or (prefs.financial_goal if prefs else None),
            preferred_language=ephemeral_prefs.get("preferred_language") or (prefs.preferred_language if prefs else None),
        )

    ctx = ToolExecutionContext(owner=owner)

    # Check if display-only chart request can reuse the validated result snapshot cleanly
    _SNAP_TOOL_TO_TASK = {
        "get_spending": "spending_summary",
        "get_cashflow": "cashflow_summary",
        "get_income": "income_summary",
        "compare_periods": "period_compare",
    }
    if plan.force_chart and state.last_result_snapshot:
        snap = state.last_result_snapshot
        snap_tool = snap.get("tool_name")
        snap_res = snap.get("result")
        snap_links = snap.get("source_links") or []
        snap_as_of_raw = snap.get("as_of")
        if (
            snap_tool in _SNAP_TOOL_TO_TASK and isinstance(snap_res, dict) and snap_as_of_raw
            and (snap_tool != "get_income" or (snap_res.get("latest") or {}).get("has_earnings_evidence"))
        ):
            try:
                snap_dt = datetime.fromisoformat(snap_as_of_raw)
                async with Session() as stale_db:
                    from app.models import Account, Entry
                    from app.models.income import IncomeTransaction
                    newer_entry = await stale_db.scalar(
                        select(Entry.id)
                        .join(Account, Account.id == Entry.account_id)
                        .where(Account.owner == owner, Entry.created_at > snap_dt)
                        .limit(1)
                    )
                    newer_tx = await stale_db.scalar(
                        select(IncomeTransaction.id)
                        .where(IncomeTransaction.owner == owner, IncomeTransaction.updated_at > snap_dt)
                        .limit(1)
                    )
                    await stale_db.rollback()
                if newer_entry is None and newer_tx is None:
                    # Reuse cached snapshot for pure display change without hitting DB tools!
                    plan.task = _SNAP_TOOL_TO_TASK[snap_tool]
                    plan.tool_calls = []
                    plan.use_provider_tool_loop = False
                    ctx.results_by_tool[snap_tool] = snap_res
                    for raw_l in snap_links:
                        ctx.add_source(SourceLink.model_validate(raw_l))
                    for cat in snap_res.get("categories") or []:
                        if isinstance(cat, dict) and "value_paise" in cat:
                            ctx.register_amount(int(cat["value_paise"]))
                    for k_amt in (
                        "total_spending_paise",
                        "ledger_spending_paise",
                        "current_paise",
                        "prior_paise",
                        "delta_paise",
                        "money_in_paise",
                        "money_out_paise",
                    ):
                        if k_amt in snap_res and snap_res[k_amt] is not None:
                            ctx.register_amount(int(snap_res[k_amt]))
            except Exception:
                pass

    provider_answer: str | None = None
    try:
        if plan.use_provider_tool_loop:
            provider_answer, provider_reason = await run_nvidia_tool_loop(
                message=body.message,
                recent_turns=recent_turns,
                prefs=effective_prefs,
                state=state,
                plan=plan,
                ctx=ctx,
            )
            if provider_answer is None and provider_reason != "provider_unconfigured":
                logger.warning("assistant_provider_failed req_id=%s reason=%s", req_id, provider_reason)
                raise AssistantProviderError(provider_reason)

        if provider_answer is None and plan.tool_calls:
            async with Session() as tool_db:
                for call in plan.tool_calls:
                    await execute_tool(tool_db, ctx, call.name, call.args, default_period=plan.period)

        # Infer effective task if initial task was "clarify" but NVIDIA executed tools!
        effective_task = plan.task
        if effective_task == "clarify" and ctx.results_by_tool:
            if "calculate_loan_scenario" in ctx.results_by_tool:
                effective_task = "loan_planning"
            elif "compare_periods" in ctx.results_by_tool:
                effective_task = "period_compare"
            elif "get_spending" in ctx.results_by_tool:
                effective_task = "spending_summary"
            elif "get_cashflow" in ctx.results_by_tool:
                effective_task = "cashflow_summary"
            elif "get_income" in ctx.results_by_tool:
                effective_task = "income_summary"
            elif "find_transactions" in ctx.results_by_tool:
                effective_task = "transactions_list"
            elif "get_balance" in ctx.results_by_tool:
                effective_task = "balance"
            elif "get_commitments" in ctx.results_by_tool:
                effective_task = "commitments"
            elif "explain_transaction" in ctx.results_by_tool:
                effective_task = "explain_transaction"

        rendered = build_deterministic_output(
            task=effective_task,
            ctx=ctx,
            period=plan.period,
            prev_state=state,
            prefs=effective_prefs,
            loan_offer_only=plan.loan_offer_only,
            loan_params=plan.loan_params,
            clarification_prompt=plan.clarification_prompt,
            force_chart=plan.force_chart,
            compare_tenures_mode=plan.compare_tenures_mode,
            actual_emis_mode=plan.actual_emis_mode,
            weekly_clarify_mode=plan.weekly_clarify_mode,
            missing_cost_filter=plan.missing_cost_filter,
            second_category_empty=plan.second_category_empty,
            forged_target_id=plan.forged_target_id,
            custom_general_answer=plan.custom_general_answer,
        )

        inc_res = ctx.results_by_tool.get("get_income") or {}
        latest_inc = inc_res.get("latest") or {}
        if effective_task == "income_summary" and (
            not latest_inc.get("has_earnings_evidence") or latest_inc.get("missing_cost_coverage")
        ):
            provider_answer = None
        comparison = ctx.results_by_tool.get("compare_periods") or {}
        if effective_task == "period_compare" and (
            comparison.get("current_is_missing") or comparison.get("prior_is_missing")
        ):
            provider_answer = None
        final_content = provider_answer if provider_answer is not None else rendered["content"]
        async with Session() as cov_db:
            coverage = await compute_coverage(
                cov_db,
                owner,
                plan.period,
                has_incomplete_trail=bool(inc_res.get("incomplete_trails_count", 0) > 0),
                partial_evidence_paise=int(latest_inc.get("unsupported_earnings_paise", 0)),
                missing_cost_coverage=bool(latest_inc.get("missing_cost_coverage", False)),
            )
            await cov_db.rollback()

        next_state: ConversationState = rendered["next_state"]
        if plan.consume_offer:
            next_state.pending_offer = {"consumed": True, "offer_type": "loan_scenario_estimate"}
        if ctx.results_by_tool:
            last_tool_name, last_tool_res = next(reversed(list(ctx.results_by_tool.items())))
            next_state.last_result_snapshot = {
                "tool_name": last_tool_name,
                "result": last_tool_res,
                "source_links": [l.model_dump(mode="json") for l in rendered["source_links"]],
                "as_of": ctx.now_utc.isoformat(),
            }

        # ── PHASE 3: Short atomic commit with version / clear / session guards ──
        async with Session.begin() as write_db:
            if session_id is not None:
                sess_alive = await write_db.scalar(
                    select(LoginSession.id).where(
                        LoginSession.id == session_id,
                        LoginSession.username == owner,
                        LoginSession.is_revoked.is_(False),
                    )
                )
                if sess_alive is None:
                    raise HTTPException(401, "Session signed out before response completed.")

            conv_lock = await write_db.scalar(
                select(AssistantConversation)
                .where(AssistantConversation.id == conv_id, AssistantConversation.owner == owner)
                .with_for_update()
            )
            if conv_lock is None or conv_lock.clear_generation != expected_clear_gen:
                if body.client_message_id:
                    await write_db.execute(
                        delete(AssistantTurnReservation).where(
                            AssistantTurnReservation.owner == owner,
                            AssistantTurnReservation.client_message_id == body.client_message_id,
                        )
                    )
                raise HTTPException(409, "Conversation was cleared while preparing this reply.")

            if body.client_message_id:
                existing_done = await _load_existing_pair(write_db, owner, body.client_message_id)
                if existing_done is not None:
                    return existing_done

            user_row = AssistantMessage(
                conversation_id=conv_id,
                owner=owner,
                client_message_id=body.client_message_id,
                role="user",
                content=body.message,
            )
            write_db.add(user_row)
            await write_db.flush()

            follow_ups_serialized = [
                {**chip.model_dump(mode="json"), "source_message_id": user_row.id + 1}
                for chip in rendered["follow_ups"]
            ]
            asst_row = AssistantMessage(
                conversation_id=conv_id,
                owner=owner,
                client_message_id=body.client_message_id,
                role="assistant",
                content=final_content,
                resolved_intent=effective_task,
                period_month=plan.period.month_str,
                period_start=plan.period.start_utc,
                period_end=plan.period.end_inclusive_utc,
                coverage_note=coverage.summary,
                used_fallback=False,
                clarification_needed=rendered["clarification_needed"],
                source_links_json=[l.model_dump(mode="json") for l in rendered["source_links"]],
                memory_suggestion_json=(
                    memory_suggestion.model_dump(mode="json") if memory_suggestion else None
                ),
                structured_payload_version=2,
                blocks_json=[b.model_dump(mode="json") for b in rendered["blocks"]],
                follow_ups_json=follow_ups_serialized,
                spoken_summary=rendered["spoken_summary"],
                coverage_json=coverage.model_dump(mode="json"),
                as_of=ctx.now_utc,
                result_ref=f"{effective_task}:{plan.period.month_str}:{expected_state_ver + 1}",
            )
            write_db.add(asst_row)
            await write_db.flush()

            # Ensure follow-up chips bind to actual asst_row.id
            asst_row.follow_ups_json = [
                {**c, "source_message_id": asst_row.id} for c in follow_ups_serialized
            ]
            if rendered["clarification_needed"] or plan.loan_offer_only:
                next_state.clarification_message_id = asst_row.id
                if next_state.pending_offer:
                    next_state.pending_offer["proposal_message_id"] = asst_row.id

            conv_lock.last_intent = effective_task
            conv_lock.last_month = plan.period.month_str
            conv_lock.last_filter = plan.period.label[:64]
            conv_lock.state_version = expected_state_ver + 1
            conv_lock.state_json = next_state.model_dump(mode="json")

            if body.client_message_id:
                await write_db.execute(
                    update(AssistantTurnReservation)
                    .where(
                        AssistantTurnReservation.owner == owner,
                        AssistantTurnReservation.client_message_id == body.client_message_id,
                    )
                    .values(status="completed")
                )

            await write_db.flush()
            await write_db.refresh(user_row)
            await write_db.refresh(asst_row)
            res_out = AssistantChatResponse(
                user_message=message_to_item(user_row),
                assistant_message=message_to_item(asst_row),
            )

        dur_total = int((time.perf_counter() - start_ts) * 1000)
        logger.info(
            "assistant_turn req_id=%s task=%s tools=%s duration_ms=%d results=%d",
            req_id,
            effective_task,
            [t.tool_name for t in ctx.traces],
            dur_total,
            sum(t.result_count for t in ctx.traces),
        )
        return res_out

    except Exception as exc:
        if body.client_message_id and (
            not isinstance(exc, HTTPException) or isinstance(exc, AssistantProviderError)
        ):
            async with Session.begin() as fail_db:
                await fail_db.execute(
                    delete(AssistantTurnReservation).where(
                        AssistantTurnReservation.owner == owner,
                        AssistantTurnReservation.client_message_id == body.client_message_id,
                        AssistantTurnReservation.clear_generation == expected_clear_gen,
                        AssistantTurnReservation.status == "pending",
                    )
                )
        raise
