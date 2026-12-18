"""Idempotent observation ingestion and atomic transaction reconciliation."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import and_, case, delete, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Account, Entry, Transfer
from app.models.income import (
    ALL_PURPOSES,
    COMPATIBLE_BANK_REFS,
    PRECISION_PRIORITY,
    REVIEW_PURPOSES,
    SOURCE_PRIORITY,
    IncomeImportBatch,
    IncomeTransaction,
    TransactionObservation,
)
from app.models.v3_foundations import Merchant
from app.views.income import IncomeImportRequest, IncomeImportResult, ObservationInput

IST = ZoneInfo("Asia/Kolkata")
REFERENCE_FREE_WINDOW = timedelta(minutes=15)
REFUND_LINK_WINDOW = timedelta(days=30)


@dataclass(frozen=True)
class NormalizedObservation:
    source_type: str
    source_record_id: str
    direction: str
    amount: int
    currency: str
    reference_type: str | None
    reference_value: str | None
    transaction_at: datetime | None
    time_precision: str
    observed_at: datetime
    institution: str | None
    account_hint: str | None
    counterparty_hint: str | None
    payment_method: str | None
    source_classification: str | None
    hint_purpose: str | None
    hint_label: str | None
    supersedes_source_record_id: str | None = None
    simulator_entry_id: int | None = None
    simulator_transfer_id: int | None = None
    account_id: int | None = None

    @property
    def effective_time(self) -> datetime:
        return self.transaction_at or self.observed_at


def _ensure_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _clean_opt(value: str | None) -> str | None:
    if value is None:
        return None
    stripped = value.strip()
    return stripped or None


def normalize_reference(value: str | None) -> str | None:
    cleaned = _clean_opt(value)
    return cleaned.upper() if cleaned else None


def normalize_hint(value: str | None) -> str | None:
    cleaned = _clean_opt(value)
    return " ".join(cleaned.lower().split()) if cleaned else None


def mask_reference(value: str | None) -> str | None:
    if not value:
        return None
    if len(value) <= 4:
        return "XXXX"
    return f"XXXX{value[-4:]}"


def are_reference_types_compatible(
    left: str | None, right: str | None
) -> bool:
    if not left or not right or left == right:
        return True
    if left in COMPATIBLE_BANK_REFS and right in COMPATIBLE_BANK_REFS:
        return True
    return False


def compute_evidence_status(source_types: set[str]) -> str:
    if len(source_types) >= 2:
        return "corroborated"
    if "bank_simulator" in source_types:
        return "bank_simulator"
    if "bank_sms" in source_types:
        return "bank_sms_only"
    return "gpay_only"


def has_corroborating_evidence(
    existing_account_hint: str | None,
    existing_counterparty_hint: str | None,
    incoming_account_hint: str | None,
    incoming_counterparty_hint: str | None,
) -> bool:
    ex_acc = normalize_hint(existing_account_hint)
    in_acc = normalize_hint(incoming_account_hint)
    if ex_acc and in_acc and (ex_acc == in_acc or ex_acc.endswith(in_acc) or in_acc.endswith(ex_acc)):
        return True

    ex_cp = normalize_hint(existing_counterparty_hint)
    in_cp = normalize_hint(incoming_counterparty_hint)
    if ex_cp and in_cp and (ex_cp == in_cp or ex_cp in in_cp or in_cp in ex_cp):
        return True

    return False


def within_reconciliation_window(
    existing_time: datetime,
    existing_precision: str,
    incoming_time: datetime,
    incoming_precision: str,
) -> bool:
    ex_utc = _ensure_utc(existing_time)
    in_utc = _ensure_utc(incoming_time)
    if existing_precision == "date_only" or incoming_precision == "date_only":
        return ex_utc.astimezone(IST).date() == in_utc.astimezone(IST).date()
    return abs(ex_utc - in_utc) <= REFERENCE_FREE_WINDOW


def classify_observation_rule(
    obs: NormalizedObservation, *, simulator_category: str | None = None
) -> tuple[str, str | None, str, str | None]:
    """Return (purpose, earning_source_label, review_status, review_reason)."""
    if obs.hint_purpose and obs.hint_purpose in ALL_PURPOSES:
        label = _clean_opt(obs.hint_label)
        if obs.hint_purpose in REVIEW_PURPOSES:
            return obs.hint_purpose, label, "needs_review", obs.hint_purpose
        return obs.hint_purpose, label, "none", None

    if obs.source_classification in ("REFUND", "REVERSAL"):
        purpose = "refund" if obs.source_classification == "REFUND" else "reversal"
        return purpose, None, "none", None

    if simulator_category == "deposit":
        return "cash_deposit", None, "none", None
    if simulator_category == "withdrawal":
        return "household_spend", None, "none", None

    signal_parts = [
        obs.hint_label or "",
        obs.counterparty_hint or "",
        obs.payment_method or "",
    ]
    signal = " ".join(signal_parts).lower()

    if obs.direction == "credit":
        if any(k in signal for k in ("salary", "payroll", "wage")):
            return "salary", obs.hint_label or "Salary", "none", None
        if any(
            k in signal
            for k in (
                "delivery",
                "swiggy",
                "zomato",
                "uber",
                "ola",
                "rapido",
                "porter",
                "blinkit",
                "zepto",
                "gig",
            )
        ):
            return "gig_payout", obs.hint_label or "Delivery", "none", None
        if any(k in signal for k in ("tailor", "tailoring", "boutique", "stitch")):
            return "sales", obs.hint_label or "Tailoring", "none", None
        if any(k in signal for k in ("sales", "shop", "store", "merchant", "settlement")):
            return "sales", obs.hint_label or "Sales", "none", None
        if any(k in signal for k in ("freelance", "consulting", "invoice")):
            return "freelance", obs.hint_label or "Freelance", "none", None
        if any(k in signal for k in ("loan", "disbursal")):
            return "loan_received", None, "none", None
        if any(k in signal for k in ("repay", "repayment", "returned loan")):
            return "repayment_received", None, "none", None
        if "gift" in signal:
            return "gift_received", None, "none", None
        if any(k in signal for k in ("own account", "own_account", "self transfer")):
            return "own_account_transfer", None, "none", None
        if any(k in signal for k in ("cash deposit", "cdm", "atm deposit")):
            return "cash_deposit", None, "none", None
        return "unknown_credit", None, "needs_review", "unknown_credit"

    # Debit rules
    if any(
        k in signal
        for k in (
            "business cost",
            "business_cost",
            "fuel",
            "petrol",
            "diesel",
            "cloth",
            "fabric",
            "thread",
            "raw material",
            "supplies",
            "inventory",
            "packaging",
            "tools",
            "workshop",
        )
    ):
        return "business_cost", obs.hint_label or "Business Cost", "none", None
    if any(k in signal for k in ("emi", "loan repay", "debt")):
        return "debt_payment", None, "none", None
    if any(k in signal for k in ("own account", "own_account", "self transfer")):
        return "own_account_transfer", None, "none", None
    return "household_spend", None, "none", None


def normalize_input_observation(item: ObservationInput) -> NormalizedObservation:
    tx_at = _ensure_utc(item.transaction_at) if item.transaction_at else None
    obs_at = _ensure_utc(item.observed_at)
    precision = item.time_precision if tx_at else "observed_only"
    return NormalizedObservation(
        source_type=item.source_type,
        source_record_id=item.source_record_id.strip(),
        direction=item.direction,
        amount=item.amount,
        currency=item.currency,
        reference_type=item.reference_type,
        reference_value=normalize_reference(item.reference_value),
        transaction_at=tx_at,
        time_precision=precision,
        observed_at=obs_at,
        institution=_clean_opt(item.institution),
        account_hint=_clean_opt(item.account_hint),
        counterparty_hint=_clean_opt(item.counterparty_hint),
        payment_method=_clean_opt(item.payment_method),
        source_classification=_clean_opt(item.source_classification),
        hint_purpose=item.hint_purpose,
        hint_label=_clean_opt(item.hint_label),
        supersedes_source_record_id=_clean_opt(item.supersedes_source_record_id),
    )


async def _find_refund_target(
    db: AsyncSession,
    owner: str,
    adjustment: IncomeTransaction,
) -> tuple[IncomeTransaction | None, str | None]:
    opposite = "debit" if adjustment.direction == "credit" else "credit"
    window_start = adjustment.transaction_at - REFUND_LINK_WINDOW
    candidates = (
        await db.scalars(
            select(IncomeTransaction)
            .where(
                IncomeTransaction.owner == owner,
                IncomeTransaction.id != adjustment.id,
                IncomeTransaction.direction == opposite,
                IncomeTransaction.amount >= adjustment.amount,
                IncomeTransaction.transaction_at >= window_start,
                IncomeTransaction.transaction_at <= adjustment.transaction_at,
                IncomeTransaction.purpose.notin_(("refund", "reversal")),
            )
            .order_by(IncomeTransaction.transaction_at.desc())
        )
    ).all()

    if not candidates:
        return None, "unresolved_refund"

    if adjustment.reference_value:
        ref_matches = [
            c
            for c in candidates
            if c.reference_value == adjustment.reference_value
        ]
        if len(ref_matches) == 1:
            return ref_matches[0], None
        if len(ref_matches) > 1:
            return None, "unresolved_refund"

    hint_matches = [
        c
        for c in candidates
        if has_corroborating_evidence(
            c.account_hint,
            c.counterparty_hint,
            adjustment.account_hint,
            adjustment.counterparty_hint,
        )
    ]
    if len(hint_matches) == 1:
        return hint_matches[0], None

    exact_amount_matches = [c for c in candidates if c.amount == adjustment.amount]
    if len(exact_amount_matches) == 1 and len(candidates) == 1:
        return exact_amount_matches[0], None

    return None, "unresolved_refund"


async def _apply_reference_upgrade(
    db: AsyncSession,
    owner: str,
    existing_obs: TransactionObservation,
    obs: NormalizedObservation,
) -> tuple[str, int, bool]:
    """Upgrade an unreferenced observation when a payment reference later arrives."""
    existing_obs.source_record_id = obs.source_record_id
    existing_obs.reference_type = obs.reference_type
    existing_obs.reference_value = obs.reference_value
    await db.flush()

    prior_tx = await db.get(IncomeTransaction, existing_obs.canonical_transaction_id)
    if prior_tx is None:
        return "duplicate", existing_obs.canonical_transaction_id, False

    ref_target: IncomeTransaction | None = None
    if obs.reference_value:
        ref_candidates = (
            await db.scalars(
                select(IncomeTransaction).where(
                    IncomeTransaction.owner == owner,
                    IncomeTransaction.reference_value == obs.reference_value,
                    IncomeTransaction.id != prior_tx.id,
                )
            )
        ).all()
        compatible = [
            tx
            for tx in ref_candidates
            if tx.direction == obs.direction
            and tx.amount == obs.amount
            and are_reference_types_compatible(tx.reference_type, obs.reference_type)
        ]
        if len(compatible) == 1 and len(compatible) == len(ref_candidates):
            ref_target = compatible[0]
        elif ref_candidates:
            prior_tx.review_status = "needs_review"
            prior_tx.review_reason = "conflicting_reference"
            prior_tx.duplicate_group_id = f"ref_conflict:{obs.reference_value}"
            await db.flush()
            return "reconciled", prior_tx.id, True

    if ref_target is not None:
        existing_obs.canonical_transaction_id = ref_target.id
        if prior_tx.is_user_corrected and not ref_target.is_user_corrected:
            ref_target.purpose = prior_tx.purpose
            ref_target.earning_source_label = prior_tx.earning_source_label
            ref_target.is_user_corrected = True
        await db.flush()

        obs_sources = set(
            (
                await db.scalars(
                    select(TransactionObservation.source_type).where(
                        TransactionObservation.canonical_transaction_id == ref_target.id
                    )
                )
            ).all()
        )
        ref_target.evidence_status = compute_evidence_status(obs_sources)
        remaining_prior = await db.scalar(
            select(func.count(TransactionObservation.id)).where(
                TransactionObservation.canonical_transaction_id == prior_tx.id
            )
        )
        if int(remaining_prior or 0) == 0:
            await db.execute(
                delete(IncomeTransaction).where(
                    IncomeTransaction.id == prior_tx.id,
                    IncomeTransaction.owner == owner,
                )
            )
        await db.flush()
        return "reconciled", ref_target.id, ref_target.review_status == "needs_review"

    if not prior_tx.reference_value and obs.reference_value:
        prior_tx.reference_value = obs.reference_value
        prior_tx.reference_type = obs.reference_type
    await db.flush()
    return "reconciled", prior_tx.id, prior_tx.review_status == "needs_review"


async def _reconcile_single_observation(
    db: AsyncSession,
    owner: str,
    obs: NormalizedObservation,
    *,
    simulator_category: str | None = None,
) -> tuple[str, int, bool]:
    """
    Reconcile one normalized observation into canonical + observation tables.
    Returns (outcome: 'duplicate' | 'reconciled' | 'created', canonical_tx_id, needs_review).
    """
    existing_obs = await db.scalar(
        select(TransactionObservation).where(
            TransactionObservation.owner == owner,
            TransactionObservation.source_type == obs.source_type,
            TransactionObservation.source_record_id == obs.source_record_id,
        )
    )
    if existing_obs is not None:
        if existing_obs.reference_value is None and obs.reference_value is not None:
            return await _apply_reference_upgrade(db, owner, existing_obs, obs)
        return "duplicate", existing_obs.canonical_transaction_id, False

    if obs.supersedes_source_record_id and obs.reference_value:
        prior_obs = await db.scalar(
            select(TransactionObservation).where(
                TransactionObservation.owner == owner,
                TransactionObservation.source_type == obs.source_type,
                TransactionObservation.source_record_id == obs.supersedes_source_record_id,
                TransactionObservation.direction == obs.direction,
                TransactionObservation.amount == obs.amount,
                TransactionObservation.reference_value.is_(None),
            )
        )
        if prior_obs is not None:
            return await _apply_reference_upgrade(db, owner, prior_obs, obs)

    matched_tx: IncomeTransaction | None = None
    forced_review_reason: str | None = None
    forced_dup_group: str | None = None

    # 1. Primary reference match
    if obs.reference_value:
        ref_candidates = (
            await db.scalars(
                select(IncomeTransaction).where(
                    IncomeTransaction.owner == owner,
                    IncomeTransaction.reference_value == obs.reference_value,
                )
            )
        ).all()

        compatible = [
            tx
            for tx in ref_candidates
            if tx.direction == obs.direction
            and tx.amount == obs.amount
            and are_reference_types_compatible(tx.reference_type, obs.reference_type)
        ]
        conflicting = [tx for tx in ref_candidates if tx not in compatible]

        if len(compatible) == 1 and not conflicting:
            matched_tx = compatible[0]
        elif conflicting or len(compatible) > 1:
            forced_review_reason = "conflicting_reference"
            forced_dup_group = f"ref_conflict:{obs.reference_value}"

    # 2. Conservative reference-free match (cross-source only)
    if matched_tx is None and obs.reference_value is None and forced_review_reason is None:
        eff_time = obs.effective_time
        search_start = eff_time - timedelta(hours=24)
        search_end = eff_time + timedelta(hours=24)
        window_candidates = (
            await db.scalars(
                select(IncomeTransaction).where(
                    IncomeTransaction.owner == owner,
                    IncomeTransaction.direction == obs.direction,
                    IncomeTransaction.amount == obs.amount,
                    IncomeTransaction.transaction_at >= search_start,
                    IncomeTransaction.transaction_at <= search_end,
                )
            )
        ).all()

        cross_source_candidates: list[IncomeTransaction] = []
        for cand in window_candidates:
            if not within_reconciliation_window(
                cand.transaction_at,
                cand.time_precision,
                eff_time,
                obs.time_precision,
            ):
                continue
            cand_sources = set(
                (
                    await db.scalars(
                        select(TransactionObservation.source_type).where(
                            TransactionObservation.canonical_transaction_id == cand.id
                        )
                    )
                ).all()
            )
            if obs.source_type not in cand_sources:
                cross_source_candidates.append(cand)

        corroborated = [
            cand
            for cand in cross_source_candidates
            if has_corroborating_evidence(
                cand.account_hint,
                cand.counterparty_hint,
                obs.account_hint,
                obs.counterparty_hint,
            )
        ]

        if len(corroborated) == 1 and len(cross_source_candidates) == 1:
            matched_tx = corroborated[0]
        elif len(cross_source_candidates) >= 1:
            forced_review_reason = "ambiguous_match"
            day_key = eff_time.astimezone(IST).date().isoformat()
            forced_dup_group = f"ambig:{obs.direction}:{obs.amount}:{day_key}"

    if matched_tx is not None:
        db.add(
            TransactionObservation(
                owner=owner,
                canonical_transaction_id=matched_tx.id,
                source_type=obs.source_type,
                source_record_id=obs.source_record_id,
                direction=obs.direction,
                amount=obs.amount,
                currency=obs.currency,
                reference_type=obs.reference_type,
                reference_value=obs.reference_value,
                transaction_at=obs.transaction_at,
                time_precision=obs.time_precision,
                observed_at=obs.observed_at,
                institution=obs.institution,
                account_hint=obs.account_hint,
                counterparty_hint=obs.counterparty_hint,
                payment_method=obs.payment_method,
                source_classification=obs.source_classification,
                simulator_entry_id=obs.simulator_entry_id,
                simulator_transfer_id=obs.simulator_transfer_id,
                hint_purpose=obs.hint_purpose,
                hint_label=obs.hint_label,
            )
        )
        await db.flush()

        # Upgrade provenance / precision / missing metadata while preserving user corrections.
        obs_sources = set(
            (
                await db.scalars(
                    select(TransactionObservation.source_type).where(
                        TransactionObservation.canonical_transaction_id == matched_tx.id
                    )
                )
            ).all()
        )
        matched_tx.evidence_status = compute_evidence_status(obs_sources)
        if SOURCE_PRIORITY.get(obs.source_type, 0) > SOURCE_PRIORITY.get(
            matched_tx.primary_source, 0
        ):
            matched_tx.primary_source = obs.source_type

        if PRECISION_PRIORITY.get(obs.time_precision, 0) > PRECISION_PRIORITY.get(
            matched_tx.time_precision, 0
        ):
            matched_tx.transaction_at = obs.effective_time
            matched_tx.time_precision = obs.time_precision

        if not matched_tx.reference_value and obs.reference_value:
            matched_tx.reference_value = obs.reference_value
            matched_tx.reference_type = obs.reference_type
        if not matched_tx.account_hint and obs.account_hint:
            matched_tx.account_hint = obs.account_hint
        if not matched_tx.counterparty_hint and obs.counterparty_hint:
            matched_tx.counterparty_hint = obs.counterparty_hint
        if not matched_tx.account_id and obs.account_id:
            matched_tx.account_id = obs.account_id

        # If a stronger source brings an explicit rule classification and user never corrected it:
        if not matched_tx.is_user_corrected and matched_tx.purpose in (
            "unknown_credit",
            "unknown_debit",
        ):
            new_purpose, new_label, new_rev, new_reason = classify_observation_rule(
                obs, simulator_category=simulator_category
            )
            if new_purpose not in ("unknown_credit", "unknown_debit"):
                matched_tx.purpose = new_purpose
                matched_tx.rule_purpose = new_purpose
                matched_tx.earning_source_label = new_label
                matched_tx.review_status = new_rev
                matched_tx.review_reason = new_reason

        return (
            "reconciled",
            matched_tx.id,
            matched_tx.review_status == "needs_review",
        )

    # 3. Create new canonical transaction
    purpose, label, review_status, review_reason = classify_observation_rule(
        obs, simulator_category=simulator_category
    )
    if forced_review_reason:
        review_status = "needs_review"
        review_reason = forced_review_reason
        if obs.direction == "credit" and purpose not in REVIEW_PURPOSES:
            purpose = "possible_duplicate" if forced_review_reason == "ambiguous_match" else "unknown_credit"

    canonical = IncomeTransaction(
        owner=owner,
        currency=obs.currency,
        direction=obs.direction,
        amount=obs.amount,
        transaction_at=obs.effective_time,
        time_precision=obs.time_precision,
        primary_source=obs.source_type,
        evidence_status=compute_evidence_status({obs.source_type}),
        purpose=purpose,
        earning_source_label=label,
        rule_purpose=purpose,
        is_user_corrected=False,
        review_status=review_status,
        review_reason=review_reason,
        reference_type=obs.reference_type,
        reference_value=obs.reference_value,
        account_id=obs.account_id,
        account_hint=obs.account_hint,
        counterparty_hint=obs.counterparty_hint,
        duplicate_group_id=forced_dup_group,
    )
    db.add(canonical)
    await db.flush()

    db.add(
        TransactionObservation(
            owner=owner,
            canonical_transaction_id=canonical.id,
            source_type=obs.source_type,
            source_record_id=obs.source_record_id,
            direction=obs.direction,
            amount=obs.amount,
            currency=obs.currency,
            reference_type=obs.reference_type,
            reference_value=obs.reference_value,
            transaction_at=obs.transaction_at,
            time_precision=obs.time_precision,
            observed_at=obs.observed_at,
            institution=obs.institution,
            account_hint=obs.account_hint,
            counterparty_hint=obs.counterparty_hint,
            payment_method=obs.payment_method,
            source_classification=obs.source_classification,
            simulator_entry_id=obs.simulator_entry_id,
            simulator_transfer_id=obs.simulator_transfer_id,
            hint_purpose=obs.hint_purpose,
            hint_label=obs.hint_label,
        )
    )
    await db.flush()

    if canonical.purpose in ("refund", "reversal"):
        target, unresolved_reason = await _find_refund_target(db, owner, canonical)
        if target is not None:
            canonical.linked_transaction_id = target.id
            canonical.review_status = "none"
            canonical.review_reason = None
        else:
            canonical.review_status = "needs_review"
            canonical.review_reason = unresolved_reason

    return (
        "created",
        canonical.id,
        canonical.review_status == "needs_review",
    )


async def sync_simulator_entries(db: AsyncSession, owner: str) -> int:
    """Idempotently ingest owner's simulator Entry rows without modifying ledger balances."""
    await db.execute(
        text("SELECT pg_advisory_xact_lock(hashtext(:lock_key))"),
        {"lock_key": f"income:{owner}"},
    )

    ledger_purpose = case(
        (Entry.source_tag == "own_money", "own_account_transfer"),
        (and_(Entry.loan_id.is_not(None), Entry.amount > 0, Entry.channel == "INTERNAL"), "loan_received"),
        (
            and_(
                Entry.amount > 0,
                Entry.loan_id.is_(None),
                Entry.reversal_of.is_(None),
                Entry.channel == "PLATFORM_PAYOUT",
            ),
            "gig_payout",
        ),
        (
            and_(
                Entry.amount > 0,
                Entry.loan_id.is_(None),
                Entry.reversal_of.is_(None),
                or_(Entry.channel == "MERCHANT_SETTLEMENT", and_(Entry.channel == "UPI", Merchant.id.is_not(None))),
            ),
            "sales",
        ),
    )
    rows = (
        await db.execute(
            select(Entry, Account, Transfer, TransactionObservation, IncomeTransaction, ledger_purpose)
            .join(Account, Entry.account_id == Account.id)
            .outerjoin(Transfer, Transfer.id == Entry.transfer_id)
            .outerjoin(
                Merchant,
                and_(Merchant.id == Entry.merchant_id, Merchant.settlement_account_id == Entry.account_id),
            )
            .outerjoin(
                TransactionObservation,
                and_(
                    TransactionObservation.simulator_entry_id == Entry.id,
                    TransactionObservation.owner == owner,
                    TransactionObservation.source_type == "bank_simulator",
                ),
            )
            .outerjoin(
                IncomeTransaction,
                and_(
                    IncomeTransaction.id == TransactionObservation.canonical_transaction_id,
                    IncomeTransaction.owner == owner,
                ),
            )
            .where(
                Account.owner == owner,
                Account.currency == "INR",
                Entry.status == "success",
                Entry.amount != 0,
                or_(
                    TransactionObservation.id.is_(None),
                    and_(
                        ledger_purpose.is_not(None),
                        TransactionObservation.hint_purpose.is_(None),
                        IncomeTransaction.primary_source == "bank_simulator",
                        IncomeTransaction.is_user_corrected.is_(False),
                        IncomeTransaction.purpose.in_(("cash_deposit", "unknown_credit", "household_spend", "unknown_debit")),
                        or_(
                            IncomeTransaction.review_status == "none",
                            IncomeTransaction.review_reason.in_(("unknown_credit", "unknown_debit")),
                        ),
                        IncomeTransaction.duplicate_group_id.is_(None),
                    ),
                ),
            )
            .order_by(Entry.created_at.asc(), Entry.id.asc())
        )
    ).all()

    synced = 0
    for entry, account, transfer, existing, canonical, purpose in rows:
        label = None
        if purpose == "gig_payout":
            label = "Platform payouts"
        elif purpose == "sales":
            label = "Merchant settlements" if entry.channel == "MERCHANT_SETTLEMENT" else "Customer UPI payments"

        if existing is not None:
            assert canonical is not None and purpose is not None
            # Lock and recheck in case a user saved a correction while this refresh started.
            canonical = await db.get(IncomeTransaction, canonical.id, populate_existing=True, with_for_update=True)
            if (
                canonical is None or canonical.is_user_corrected
                or canonical.purpose not in ("cash_deposit", "unknown_credit", "household_spend", "unknown_debit")
                or canonical.duplicate_group_id is not None
                or (
                    canonical.review_status != "none"
                    and canonical.review_reason not in ("unknown_credit", "unknown_debit")
                )
            ):
                continue
            existing.hint_purpose = purpose
            existing.hint_label = label
            canonical.purpose = purpose
            canonical.rule_purpose = purpose
            canonical.earning_source_label = label
            canonical.review_status = "none"
            canonical.review_reason = None
            continue

        source_record_id = f"sim_entry:{entry.id}"

        counterparty_hint: str | None = entry.description
        if transfer is not None and not counterparty_hint:
            other_id = (
                transfer.to_account_id
                if entry.amount < 0
                else transfer.from_account_id
            )
            other_owner = await db.scalar(
                select(Account.owner).where(Account.id == other_id)
            )
            if other_owner:
                counterparty_hint = other_owner

        obs = NormalizedObservation(
            source_type="bank_simulator",
            source_record_id=source_record_id,
            direction="credit" if entry.amount > 0 else "debit",
            amount=abs(entry.amount),
            currency="INR",
            reference_type="transfer_ref" if transfer else None,
            reference_value=(
                str(transfer.reference_number).upper() if transfer else None
            ),
            transaction_at=_ensure_utc(entry.created_at),
            time_precision="exact",
            observed_at=_ensure_utc(entry.created_at),
            institution="Kama Bank Simulator",
            account_hint=f"KAMA-{str(account.account_number)[-4:].upper()}",
            counterparty_hint=_clean_opt(counterparty_hint),
            payment_method="TRANSFER" if transfer else entry.channel,
            source_classification=entry.category.upper(),
            hint_purpose=purpose,
            hint_label=label,
            simulator_entry_id=entry.id,
            simulator_transfer_id=transfer.id if transfer else None,
            account_id=account.id,
        )
        outcome, _, _ = await _reconcile_single_observation(
            db, owner, obs, simulator_category=entry.category
        )
        if outcome in ("created", "reconciled"):
            synced += 1

    return synced


async def import_observations_batch(
    db: AsyncSession, owner: str, body: IncomeImportRequest
) -> IncomeImportResult:
    """Atomically import and reconcile device observations + optional simulator sync."""
    await db.execute(
        text("SELECT pg_advisory_xact_lock(hashtext(:lock_key))"),
        {"lock_key": f"income:{owner}"},
    )

    if body.client_batch_id:
        existing_batch = await db.scalar(
            select(IncomeImportBatch).where(
                IncomeImportBatch.owner == owner,
                IncomeImportBatch.client_batch_id == body.client_batch_id,
            )
        )
        if existing_batch is not None:
            return IncomeImportResult(
                imported_count=existing_batch.imported_count,
                reconciled_count=existing_batch.reconciled_count,
                duplicate_count=existing_batch.duplicate_count,
                review_count=existing_batch.review_count,
                simulator_synced_count=0,
                transaction_ids=[],
            )

    sim_synced = 0
    if body.include_simulator:
        sim_synced = await sync_simulator_entries(db, owner)

    imported_count = 0
    reconciled_count = 0
    duplicate_count = 0
    review_count = 0
    tx_ids: list[int] = []
    seen_tx_ids: set[int] = set()

    for raw_item in body.observations:
        obs = normalize_input_observation(raw_item)
        outcome, tx_id, needs_review = await _reconcile_single_observation(
            db, owner, obs
        )
        if outcome == "created":
            imported_count += 1
        elif outcome == "reconciled":
            reconciled_count += 1
        else:
            duplicate_count += 1
        if needs_review:
            review_count += 1
        if tx_id not in seen_tx_ids:
            seen_tx_ids.add(tx_id)
            tx_ids.append(tx_id)

    if body.client_batch_id:
        db.add(
            IncomeImportBatch(
                owner=owner,
                client_batch_id=body.client_batch_id,
                imported_count=imported_count,
                reconciled_count=reconciled_count,
                duplicate_count=duplicate_count,
                review_count=review_count,
            )
        )
        await db.flush()

    return IncomeImportResult(
        imported_count=imported_count,
        reconciled_count=reconciled_count,
        duplicate_count=duplicate_count,
        review_count=review_count,
        simulator_synced_count=sim_synced,
        transaction_ids=tx_ids,
    )
