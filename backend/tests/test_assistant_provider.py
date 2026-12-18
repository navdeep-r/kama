import json
from contextlib import asynccontextmanager

import httpx
import pytest
from pydantic import SecretStr

from app.core.security import settings
from app.services.assistant import provider
from app.services.assistant.periods import resolve_period
from app.services.assistant.router import PlannedToolCall, TurnPlan
from app.services.assistant.tools import ToolExecutionContext
from app.views.assistant import ConversationState

pytestmark = pytest.mark.anyio


def _use_nvidia_transport(monkeypatch, handler):
    monkeypatch.setattr(settings, "nvidia_api_key", SecretStr("synthetic-key"))
    constructor = httpx.AsyncClient
    monkeypatch.setattr(
        provider.httpx, "AsyncClient",
        lambda **kwargs: constructor(transport=httpx.MockTransport(handler), **kwargs),
    )


async def _ask_balance():
    return await provider.run_nvidia_tool_loop(
        message="What is my balance?",
        recent_turns=[{"role": "user", "content": "Example key nvapi-synthetic-example"}],
        prefs=None,
        state=ConversationState(),
        plan=TurnPlan(
            task="balance", period=resolve_period("this month"),
            tool_calls=[PlannedToolCall("get_balance", {})],
        ),
        ctx=ToolExecutionContext(owner="fixture-owner"),
    )


async def test_nvidia_completion_pairs_authorized_tool_with_result(monkeypatch):
    requests = []
    executed = []

    def respond(request):
        assert str(request.url) == provider.NVIDIA_CHAT_URL
        assert request.headers["Authorization"] == "Bearer synthetic-key"
        payload = json.loads(request.content)
        assert payload["model"] == settings.nvidia_model
        assert payload["stream"] is False
        assert any(
            tool["function"]["name"] == "get_balance"
            and tool["function"]["parameters"]["type"] == "object"
            for tool in payload["tools"]
        )
        requests.append(payload)
        messages = payload["messages"]
        assert messages[1]["content"] == "Example key [redacted-api-key]"
        if len(requests) == 1:
            return httpx.Response(200, json={"choices": [{
                "finish_reason": "tool_calls",
                "message": {"role": "assistant", "content": None, "tool_calls": [{
                    "id": "call_balance",
                    "type": "function",
                    "function": {"name": "get_balance", "arguments": "{}"},
                }]},
            }]})

        assert messages[-2]["tool_calls"][0]["id"] == "call_balance"
        assert messages[-1]["role"] == "tool"
        assert messages[-1]["tool_call_id"] == "call_balance"
        assert json.loads(messages[-1]["content"])["balance_paise"] == 4200
        return httpx.Response(200, json={"choices": [{
            "finish_reason": "stop", "message": {"content": "Your balance is ₹42.00."},
        }]})

    @asynccontextmanager
    async def session():
        yield object()

    async def read_balance(db, ctx, name, args, **kwargs):
        executed.append((ctx.owner, name, args))
        ctx.register_amount(4200, label="balance")
        return {"ok": True, "balance_paise": 4200}

    _use_nvidia_transport(monkeypatch, respond)
    monkeypatch.setattr(provider, "Session", session)
    monkeypatch.setattr(provider, "execute_tool", read_balance)
    assert await _ask_balance() == ("Your balance is ₹42.00.", None)
    assert len(requests) == 2
    assert executed == [("fixture-owner", "get_balance", {})]


@pytest.mark.parametrize(
    ("status", "body", "reason"),
    [
        (401, {"error": {"message": "private details"}}, "provider_http_401"),
        (404, {"error": {"message": "model unavailable"}}, "provider_http_404"),
        (429, {"error": {"message": "rate limited"}}, "provider_http_429"),
        (200, {"choices": []}, "invalid_provider_response"),
        (
            200,
            {"choices": [{"message": {"content": "There are no records to show."}}]},
            "missing_required_read",
        ),
    ],
)
async def test_nvidia_errors_or_answer_without_read_trigger_fallback(
    monkeypatch, status, body, reason
):
    _use_nvidia_transport(monkeypatch, lambda request: httpx.Response(status, json=body))
    assert await _ask_balance() == (None, reason)


async def test_nvidia_without_key_uses_local_fallback(monkeypatch):
    monkeypatch.setattr(settings, "nvidia_api_key", None)
    assert await _ask_balance() == (None, "provider_unconfigured")
