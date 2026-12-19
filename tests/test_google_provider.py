"""
Regression tests for ScholarOS Google Gemini provider integration,
model catalog, DI registration, failover honesty, and chat/RAG separation.
"""

from __future__ import annotations

import json
from typing import Any
from unittest.mock import MagicMock, Mock

import httpx
import pytest

from scholaros.ai.embedding import EmbeddingRequest
from scholaros.ai.exceptions import (
    AIRequestTimeoutError,
    AuthenticationError,
    ModelNotFoundError,
    ProviderError,
    RateLimitError,
)
from scholaros.ai.llm.base import LLM
from scholaros.ai.llm.provider_adapter import ProviderLLM
from scholaros.ai.manager import AIManager
from scholaros.ai.message import Message
from scholaros.ai.models import KNOWN_MODELS, ModelCapability
from scholaros.ai.providers.google import (
    DEFAULT_GEMINI_BASE_URL,
    DEFAULT_GEMINI_EMBEDDING_MODEL,
    DEFAULT_GEMINI_MODEL,
    GoogleProvider,
)
from scholaros.ai.providers.mock import MockProvider
from scholaros.ai.providers.registration import register_ai_services
from scholaros.ai.request import AIRequest
from scholaros.ai.retry import RetryPolicy
from scholaros.bootstrap.runtime import bootstrap_runtime
from scholaros.config.model import LLMConfig
from scholaros.container import Container
from scholaros.gui.application import GUIApplication
from scholaros.knowledge.rag.configuration import RAGConfiguration
from scholaros.knowledge.rag.pipeline import RAGPipeline
from scholaros.knowledge.rag.request import RAGRequest
from scholaros.knowledge.rag.service import RAGService
from scholaros.retrieval.pipeline import RetrievalPipeline
from scholaros.retrieval.result import RetrievalResult
from scholaros.security.logging import redact_sensitive_text
from scholaros.services.health import HealthStatus

TEST_API_KEY = "AIzaSyTestKey1234567890abcdefghijklmnop"


def _make_provider(
    handler: Any,
    api_key: str | None = TEST_API_KEY,
    default_model: str = DEFAULT_GEMINI_MODEL,
) -> GoogleProvider:
    transport = httpx.MockTransport(handler)
    client = httpx.Client(transport=transport)
    return GoogleProvider(
        api_key=api_key,
        default_model=default_model,
        client=client,
    )


# ---------------------------------------------------------------------------
# 1. GoogleProvider Generation, Streaming, Embeddings & Health
# ---------------------------------------------------------------------------


def test_google_generate_success_and_headers() -> None:
    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["method"] = request.method
        captured["url"] = str(request.url)
        captured["api_key"] = request.headers.get("x-goog-api-key")
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "id": "int_001",
                "model": "gemini-4-hydrogen",
                "status": "completed",
                "steps": [
                    {"type": "thought", "signature": "sig"},
                    {
                        "type": "model_output",
                        "content": [{"type": "text", "text": "Hello! How can I help?"}],
                    },
                ],
                "usage": {
                    "total_input_tokens": 5,
                    "total_output_tokens": 7,
                    "total_tokens": 12,
                },
            },
        )

    provider = _make_provider(handler)
    resp = provider.generate(AIRequest.from_prompt("hi"))

    assert captured["method"] == "POST"
    assert captured["url"] == f"{DEFAULT_GEMINI_BASE_URL}/v1/interactions"
    assert TEST_API_KEY not in captured["url"]
    assert captured["api_key"] == TEST_API_KEY
    assert captured["body"]["model"] == DEFAULT_GEMINI_MODEL
    assert captured["body"]["input"] == "hi"
    assert captured["body"]["store"] is False

    assert resp.content == "Hello! How can I help?"
    assert "Simulated" not in resp.content
    assert resp.model == "gemini-4-hydrogen"
    assert resp.provider == "google"
    assert resp.prompt_tokens == 5
    assert resp.completion_tokens == 7
    assert resp.total_tokens == 12
    assert resp.finish_reason == "stop"


def test_google_generate_multiturn_and_system_instruction() -> None:
    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "id": "int_002",
                "model": "gemini-4-neon",
                "status": "completed",
                "steps": [
                    {
                        "type": "model_output",
                        "content": [{"type": "text", "text": "Cybersecurity protects systems."}],
                    }
                ],
                "usage": {"total_input_tokens": 15, "total_output_tokens": 4, "total_tokens": 19},
            },
        )

    provider = _make_provider(handler)
    req = AIRequest(
        messages=[
            Message.system("Be concise."),
            Message.user("Hi"),
            Message.assistant("Hello!"),
            Message.user("Explain cybersecurity"),
        ],
        model="gemini-4-neon",
        max_tokens=256,
        stop=["END"],
    )
    resp = provider.generate(req)

    body = captured["body"]
    assert body["system_instruction"] == "Be concise."
    assert body["generation_config"] == {"max_output_tokens": 256, "stop_sequences": ["END"]}
    assert len(body["input"]) == 3
    assert body["input"][0]["type"] == "user_input"
    assert body["input"][1]["type"] == "model_output"
    assert body["input"][2]["type"] == "user_input"
    assert resp.content == "Cybersecurity protects systems."


def test_google_stream_success() -> None:
    sse_payload = (
        'event: interaction.created\n'
        'data: {"interaction": {"id": "int_s1", "status": "in_progress"}, "event_type": "interaction.created"}\n\n'
        'event: step.start\n'
        'data: {"index": 0, "step": {"type": "thought"}, "event_type": "step.start"}\n\n'
        'event: step.delta\n'
        'data: {"index": 0, "delta": {"type": "thought_summary", "content": {"type": "text", "text": "thinking"}}, "event_type": "step.delta"}\n\n'
        'event: step.stop\n'
        'data: {"index": 0, "event_type": "step.stop"}\n\n'
        'event: step.start\n'
        'data: {"index": 1, "step": {"type": "model_output"}, "event_type": "step.start"}\n\n'
        'event: step.delta\n'
        'data: {"index": 1, "delta": {"type": "text", "text": "Hello "}, "event_type": "step.delta"}\n\n'
        'event: step.delta\n'
        'data: {"index": 1, "delta": {"type": "text", "text": "world!"}, "event_type": "step.delta"}\n\n'
        'event: step.stop\n'
        'data: {"index": 1, "event_type": "step.stop"}\n\n'
        'event: interaction.completed\n'
        'data: {"interaction": {"id": "int_s1", "status": "completed", "usage": {"total_input_tokens": 3, "total_output_tokens": 2, "total_tokens": 5}}, "event_type": "interaction.completed"}\n\n'
    )

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        assert body["stream"] is True
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_payload.encode("utf-8"),
        )

    provider = _make_provider(handler)
    stream = provider.stream(AIRequest.from_prompt("greet"))
    chunks = list(stream)

    assert "".join(c.delta for c in chunks) == "Hello world!"
    assert "thinking" not in stream.text
    final = stream.to_response()
    assert final.content == "Hello world!"
    assert final.prompt_tokens == 3
    assert final.completion_tokens == 2
    assert final.total_tokens == 5
    assert final.finish_reason == "stop"


def test_google_stream_error_event_raises() -> None:
    sse_payload = (
        'event: error\n'
        'data: {"error": {"code": "rate_limit", "message": "Quota exceeded"}, "event_type": "error"}\n\n'
    )

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            content=sse_payload.encode("utf-8"),
        )

    provider = _make_provider(handler)
    with pytest.raises(RateLimitError, match="Quota exceeded"):
        list(provider.stream(AIRequest.from_prompt("greet")))


def test_google_embed_success() -> None:
    captured: dict[str, Any] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "embeddings": [
                    {"values": [0.1, 0.2, 0.3, 0.4]},
                    {"values": [0.5, 0.6, 0.7, 0.8]},
                ]
            },
        )

    provider = _make_provider(handler)
    resp = provider.embed(EmbeddingRequest.from_texts(["alpha", "beta"], dimensions=4))

    assert captured["url"].endswith(f"/v1/models/{DEFAULT_GEMINI_EMBEDDING_MODEL}:batchEmbedContents")
    assert len(captured["body"]["requests"]) == 2
    assert captured["body"]["requests"][0]["outputDimensionality"] == 4
    assert resp.embeddings == [[0.1, 0.2, 0.3, 0.4], [0.5, 0.6, 0.7, 0.8]]
    assert resp.dimensions == 4
    assert resp.model == DEFAULT_GEMINI_EMBEDDING_MODEL


# ---------------------------------------------------------------------------
# 2. Honest Error Reporting & Sanitization (No Simulated Fallbacks)
# ---------------------------------------------------------------------------


def test_google_missing_api_key_raises_authentication_error(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)

    provider = GoogleProvider(api_key=None)

    with pytest.raises(AuthenticationError, match="Missing GEMINI_API_KEY"):
        provider.generate(AIRequest.from_prompt("hi"))

    with pytest.raises(AuthenticationError, match="Missing GEMINI_API_KEY"):
        list(provider.stream(AIRequest.from_prompt("hi")))

    with pytest.raises(AuthenticationError, match="Missing GEMINI_API_KEY"):
        provider.embed(EmbeddingRequest.from_text("hi"))

    health = provider.health()
    assert health.status == HealthStatus.DEGRADED


@pytest.mark.parametrize("status_code", [401, 403])
def test_google_invalid_api_key_http_auth_error(status_code: int) -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            status_code,
            json={"error": {"status": "UNAUTHENTICATED", "message": f"Invalid key {TEST_API_KEY}"}},
        )

    provider = _make_provider(handler)
    with pytest.raises(AuthenticationError) as exc_info:
        provider.generate(AIRequest.from_prompt("hi"))

    msg = str(exc_info.value)
    assert f"HTTP {status_code}" in msg
    assert TEST_API_KEY not in msg
    assert "[REDACTED_KEY]" in msg


def test_google_http_400_api_key_invalid_maps_to_auth_error() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={
                "error": {
                    "code": 400,
                    "status": "INVALID_ARGUMENT",
                    "message": "API key not valid. Please pass a valid API key.",
                }
            },
        )

    provider = _make_provider(handler)
    with pytest.raises(AuthenticationError, match="HTTP 400.*API key not valid"):
        provider.generate(AIRequest.from_prompt("hi"))


def test_google_unsupported_model_raises_model_not_found_error() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            404,
            json={
                "error": {
                    "status": "NOT_FOUND",
                    "message": "models/gemini-1.5-pro is not found for API version v1.",
                }
            },
        )

    provider = _make_provider(handler)
    with pytest.raises(ModelNotFoundError) as exc_info:
        provider.generate(AIRequest.from_prompt("hi", model="gemini-1.5-pro"))

    msg = str(exc_info.value)
    assert "HTTP 404" in msg
    assert "gemini-1.5-pro" in msg


def test_google_http_400_preserves_sanitized_detail() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400,
            json={
                "error": {
                    "status": "INVALID_ARGUMENT",
                    "message": f"Invalid field value for request with key={TEST_API_KEY}",
                }
            },
        )

    provider = _make_provider(handler)
    with pytest.raises(ProviderError) as exc_info:
        provider.generate(AIRequest.from_prompt("hi"))

    msg = str(exc_info.value)
    assert "HTTP 400" in msg
    assert "INVALID_ARGUMENT" in msg
    assert "Invalid field value" in msg
    assert TEST_API_KEY not in msg


def test_google_timeout_raises_timeout_error() -> None:
    def handler(_: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("timed out")

    provider = _make_provider(handler)
    with pytest.raises(AIRequestTimeoutError):
        provider.generate(AIRequest.from_prompt("hi", timeout=1.0))


def test_google_health_checks_reachability() -> None:
    def ok_handler(request: httpx.Request) -> httpx.Response:
        assert request.method == "GET"
        assert request.url.path == "/v1/models"
        assert request.headers.get("x-goog-api-key") == TEST_API_KEY
        return httpx.Response(200, json={"models": []})

    assert _make_provider(ok_handler).health().status == HealthStatus.HEALTHY

    def unauth_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"message": "Bad key"}})

    bad_health = _make_provider(unauth_handler).health()
    assert bad_health.status == HealthStatus.UNHEALTHY
    assert "authentication failed" in bad_health.details.lower()

    def down_handler(_: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused")

    down_health = _make_provider(down_handler).health()
    assert down_health.status == HealthStatus.UNHEALTHY
    assert "unreachable" in down_health.details.lower()


def test_redact_sensitive_text_scrubs_google_api_key() -> None:
    text = f"Request failed with {TEST_API_KEY}"
    redacted = redact_sensitive_text(text)
    assert TEST_API_KEY not in redacted
    assert "[REDACTED_KEY]" in redacted


# ---------------------------------------------------------------------------
# 3. Model Catalog & Provider Registration
# ---------------------------------------------------------------------------


def test_model_catalog_removes_retired_gemini_1_5_and_lists_current_models() -> None:
    assert "gemini-1.5-pro" not in KNOWN_MODELS
    assert "gemini-1.5-flash" not in KNOWN_MODELS
    for model_name in ("gemini-4-carbon", "gemini-4-neon", "gemini-4-argon", "gemini-4-hydrogen"):
        assert model_name in KNOWN_MODELS
        assert KNOWN_MODELS[model_name].provider == "google"
        assert KNOWN_MODELS[model_name].supports(ModelCapability.STREAMING)
    for embed_name in ("gemini-embedding-001", "gemini-embedding-2"):
        assert embed_name in KNOWN_MODELS
        assert KNOWN_MODELS[embed_name].provider == "google"
        assert KNOWN_MODELS[embed_name].supports(ModelCapability.EMBEDDINGS)


@pytest.mark.parametrize("provider_alias", ["google", "gemini"])
def test_register_ai_services_wires_google_provider(provider_alias: str) -> None:
    container = Container()
    container.add_instance(
        LLMConfig,
        LLMConfig(
            provider=provider_alias,
            model="gemini-4-hydrogen",
            api_key=TEST_API_KEY,
        ),
    )
    register_ai_services(container)
    llm = container.resolve(LLM)

    assert isinstance(llm, ProviderLLM)
    assert isinstance(llm.provider, GoogleProvider)
    assert llm.model == "gemini-4-hydrogen"
    # Must NOT inherit Ollama's localhost base URL
    assert llm.provider.base_url == DEFAULT_GEMINI_BASE_URL


def test_bootstrap_runtime_registers_google_from_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("GEMINI_API_KEY", TEST_API_KEY)
    runtime = bootstrap_runtime(overrides={"ai": {"provider": "google"}})
    assert "google" in runtime.ai_manager.get_available_providers()
    assert runtime.ai_manager.default_provider == "google"
    google_prov = runtime.ai_manager.select_provider()
    assert isinstance(google_prov, GoogleProvider)
    assert google_prov.default_model == DEFAULT_GEMINI_MODEL


# ---------------------------------------------------------------------------
# 4. No Silent Failover to Mock on Auth / Model / Explicit-Provider Errors
# ---------------------------------------------------------------------------


def test_ai_manager_does_not_failover_on_auth_or_model_or_explicit_provider() -> None:
    def auth_fail_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": {"message": "Unauthorized"}})

    def model_fail_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(404, json={"error": {"message": "Model not found"}})

    def bad_req_handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"error": {"message": "Bad payload"}})

    mock_backup = MockProvider(name="mock", default_response="SHOULD_NOT_BE_USED")

    # Auth error must NOT silently fall back to mock
    mgr_auth = AIManager(retry_policy=RetryPolicy(max_retries=0))
    mgr_auth.register_provider(_make_provider(auth_fail_handler), default=True)
    mgr_auth.register_provider(mock_backup)
    with pytest.raises(AuthenticationError):
        mgr_auth.generate(AIRequest.from_prompt("hi"))
    assert mock_backup.call_count == 0

    # Model error must NOT silently fall back to mock
    mgr_model = AIManager(retry_policy=RetryPolicy(max_retries=0))
    mgr_model.register_provider(_make_provider(model_fail_handler), default=True)
    mgr_model.register_provider(mock_backup)
    with pytest.raises(ModelNotFoundError):
        mgr_model.generate(AIRequest.from_prompt("hi", model="gemini-1.5-pro"))
    assert mock_backup.call_count == 0

    # Explicit provider request must NOT silently fall back to mock on HTTP 400
    mgr_explicit = AIManager(retry_policy=RetryPolicy(max_retries=0))
    mgr_explicit.register_provider(_make_provider(bad_req_handler), default=True)
    mgr_explicit.register_provider(mock_backup)
    with pytest.raises(ProviderError, match="HTTP 400"):
        mgr_explicit.generate(AIRequest(prompt="hi", provider="google"))
    assert mock_backup.call_count == 0


# ---------------------------------------------------------------------------
# 5. Ordinary Chat vs Document-Grounded RAG Separation
# ---------------------------------------------------------------------------


def test_empty_library_does_not_block_ordinary_chat_and_rag_behaves_correctly() -> None:
    seen_inputs: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content.decode("utf-8"))
        inp = body["input"]
        prompt_text = inp if isinstance(inp, str) else inp[-1]["content"][0]["text"]
        seen_inputs.append(prompt_text)
        return httpx.Response(
            200,
            json={
                "id": f"int_{len(seen_inputs)}",
                "model": "gemini-4-hydrogen",
                "status": "completed",
                "steps": [
                    {
                        "type": "model_output",
                        "content": [{"type": "text", "text": f"Answer for: {prompt_text}"}],
                    }
                ],
                "usage": {"total_input_tokens": 2, "total_output_tokens": 3, "total_tokens": 5},
            },
        )

    google_prov = _make_provider(handler)
    ai_manager = AIManager()
    ai_manager.register_provider(google_prov, default=True)

    # Empty retrieval pipeline simulating an empty Knowledge Library
    empty_retrieval = Mock(spec=RetrievalPipeline)
    empty_retrieval.execute.return_value = ([], None)
    empty_retrieval.run.return_value = []

    rag_service_fallback = RAGService(
        retrieval_pipeline=empty_retrieval,
        llm=ProviderLLM(provider=google_prov),
        config=RAGConfiguration(fallback_on_empty=True),
    )

    window = MagicMock()
    app = GUIApplication(
        window=window,
        ai_manager=ai_manager,
        rag_pipeline=rag_service_fallback.pipeline,
    )

    # Ordinary chat works even when RAG pipeline has fallback_on_empty=True and library is empty
    greeting = app.chat("hi")
    assert greeting == "Answer for: hi"

    explanation = app.chat("Explain cybersecurity")
    assert explanation == "Answer for: Explain cybersecurity"

    # Explicit RAG call with fallback_on_empty=True returns informative message
    rag_empty_resp = rag_service_fallback.generate(RAGRequest(query="Summarize my imported document"))
    assert rag_empty_resp.metadata["empty_fallback"] is True
    assert "No relevant knowledge context" in rag_empty_resp.content

    # Explicit RAG call with fallback_on_empty=False still calls the LLM
    rag_service_passthrough = RAGService(
        retrieval_pipeline=empty_retrieval,
        llm=ProviderLLM(provider=google_prov),
        config=RAGConfiguration(fallback_on_empty=False),
    )
    rag_pass_resp = rag_service_passthrough.generate(RAGRequest(query="General question"))
    assert rag_pass_resp.results == ()
    assert "Answer for:" in rag_pass_resp.content

    # Grounded RAG call with indexed document preserves citations
    seeded_retrieval = Mock(spec=RetrievalPipeline)
    seeded_retrieval.execute.return_value = (
        [
            RetrievalResult(
                source="security-handbook.md",
                content="Defense in depth uses layered security controls.",
                score=0.92,
            )
        ],
        None,
    )
    rag_grounded = RAGPipeline(
        retrieval_pipeline=seeded_retrieval,
        llm=ProviderLLM(provider=google_prov),
    )
    grounded_resp = rag_grounded.execute(RAGRequest(query="Summarize my imported document"))
    assert "security-handbook.md" in grounded_resp.sources
    assert "Defense in depth" in grounded_resp.content
