"""
ScholarOS Google Gemini Provider.

Integrates Google Gemini models with ScholarOS unified AIProvider API
using the official Gemini REST API (Interactions v1 and Embeddings v1).
"""

from __future__ import annotations

import json
import os
import time
from typing import Any

import httpx

from scholaros.ai.embedding import EmbeddingRequest, EmbeddingResponse
from scholaros.ai.exceptions import (
    AIRequestTimeoutError,
    AuthenticationError,
    EmbeddingError,
    ModelNotFoundError,
    ProviderError,
    RateLimitError,
)
from scholaros.ai.models import ModelCapability
from scholaros.ai.provider import AIProvider
from scholaros.ai.request import AIRequest
from scholaros.ai.response import AIResponse
from scholaros.ai.streaming import StreamChunk, StreamingIterator
from scholaros.security.logging import redact_sensitive_text
from scholaros.services.health import HealthStatus, ServiceHealth

DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com"
DEFAULT_GEMINI_API_VERSION = "v1"
DEFAULT_GEMINI_MODEL = "gemini-4-hydrogen"
DEFAULT_GEMINI_EMBEDDING_MODEL = "gemini-embedding-001"
DEFAULT_TIMEOUT_SECONDS = 60.0
DEFAULT_HEALTH_TIMEOUT_SECONDS = 5.0
_MAX_ERROR_DETAIL_CHARS = 500


class GoogleProvider(AIProvider):
    """
    Production Google Gemini API provider supporting generation, streaming,
    embeddings, and real API reachability health checks.
    """

    def __init__(
        self,
        api_key: str | None = None,
        default_model: str = DEFAULT_GEMINI_MODEL,
        base_url: str = DEFAULT_GEMINI_BASE_URL,
        api_version: str = DEFAULT_GEMINI_API_VERSION,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        client: httpx.Client | None = None,
    ) -> None:
        super().__init__(
            name="google",
            capabilities={
                ModelCapability.TEXT.value,
                ModelCapability.STREAMING.value,
                ModelCapability.EMBEDDINGS.value,
                ModelCapability.VISION.value,
                ModelCapability.FUNCTION_CALLING.value,
            },
            default_model=default_model,
        )
        self.api_key = (
            api_key
            or os.environ.get("GEMINI_API_KEY")
            or os.environ.get("GOOGLE_API_KEY")
        )
        self.base_url = (base_url or DEFAULT_GEMINI_BASE_URL).rstrip("/")
        self.api_version = (api_version or DEFAULT_GEMINI_API_VERSION).strip("/")
        self.timeout = timeout
        self._client = client

    def _require_api_key(self) -> str:
        if not self.api_key or not self.api_key.strip():
            raise AuthenticationError(
                "Missing GEMINI_API_KEY / GOOGLE_API_KEY for Google Gemini provider.",
                provider_name=self.name,
            )
        return self.api_key.strip()

    def _headers(self, accept: str = "application/json") -> dict[str, str]:
        return {
            "Content-Type": "application/json",
            "Accept": accept,
            "x-goog-api-key": self._require_api_key(),
        }

    def _url(self, path: str) -> str:
        return f"{self.base_url}/{self.api_version}/{path.lstrip('/')}"

    def _get_client(self, timeout: float | None = None) -> tuple[httpx.Client, bool]:
        if self._client is not None:
            return self._client, False
        effective_timeout = timeout if timeout is not None else self.timeout
        return httpx.Client(timeout=effective_timeout), True

    def _sanitize(self, text: str) -> str:
        cleaned = redact_sensitive_text(text)
        if self.api_key and self.api_key.strip():
            cleaned = cleaned.replace(self.api_key.strip(), "[REDACTED_KEY]")
        if len(cleaned) > _MAX_ERROR_DETAIL_CHARS:
            cleaned = cleaned[:_MAX_ERROR_DETAIL_CHARS] + "..."
        return cleaned

    def _extract_error_detail(self, response: httpx.Response) -> tuple[str, str]:
        """Return (sanitized_message, status_code_label) from an error HTTP response."""
        raw_text = ""
        try:
            raw_text = response.text
        except Exception:
            raw_text = ""

        status_label = ""
        message = ""
        if raw_text:
            try:
                payload = json.loads(raw_text)
                err_obj = payload.get("error") if isinstance(payload, dict) else None
                if isinstance(err_obj, dict):
                    status_label = str(err_obj.get("status") or err_obj.get("code") or "")
                    message = str(err_obj.get("message") or "")
                elif isinstance(payload, dict) and payload.get("message"):
                    message = str(payload["message"])
            except ValueError:
                message = raw_text.strip()

        if not message:
            message = raw_text.strip() or f"HTTP {response.status_code}"

        return self._sanitize(message), self._sanitize(status_label)

    def _raise_for_http_error(
        self,
        response: httpx.Response,
        *,
        model: str | None = None,
        for_embedding: bool = False,
    ) -> None:
        status_code = response.status_code
        if 200 <= status_code < 300:
            return

        detail, err_status = self._extract_error_detail(response)
        lower_detail = f"{err_status} {detail}".lower()
        prefix = f"Google Gemini HTTP {status_code}"
        if err_status:
            prefix = f"{prefix} ({err_status})"
        full_msg = f"{prefix}: {detail}"

        is_auth_error = status_code in (401, 403) or (
            status_code == 400
            and (
                "api key not valid" in lower_detail
                or "api_key_invalid" in lower_detail
                or "invalid api key" in lower_detail
                or "unauthenticated" in lower_detail
            )
        )
        if is_auth_error:
            raise AuthenticationError(full_msg, provider_name=self.name)

        is_model_error = status_code == 404 or (
            status_code == 400
            and (
                "model" in lower_detail
                and (
                    "not found" in lower_detail
                    or "not supported" in lower_detail
                    or "unsupported" in lower_detail
                    or "deprecated" in lower_detail
                    or "retired" in lower_detail
                    or "invalid" in lower_detail
                )
            )
        )
        if is_model_error:
            model_hint = f" (model={model!r})" if model else ""
            raise ModelNotFoundError(f"{prefix}{model_hint}: {detail}")

        if status_code == 429:
            raise RateLimitError(full_msg, provider_name=self.name)

        if for_embedding:
            raise EmbeddingError(full_msg)

        raise ProviderError(full_msg, provider_name=self.name)

    def _raise_for_payload_error(
        self,
        error_obj: Any,
        *,
        model: str | None = None,
    ) -> None:
        if isinstance(error_obj, dict):
            code = self._sanitize(str(error_obj.get("code") or ""))
            message = self._sanitize(str(error_obj.get("message") or error_obj))
        else:
            code = ""
            message = self._sanitize(str(error_obj))
        lower = f"{code} {message}".lower()
        prefix = f"Google Gemini error ({code})" if code else "Google Gemini error"
        full_msg = f"{prefix}: {message}"

        if "unauthenticated" in lower or "api key" in lower or "permission" in lower:
            raise AuthenticationError(full_msg, provider_name=self.name)
        if "not_found" in lower or ("model" in lower and ("not found" in lower or "unsupported" in lower)):
            model_hint = f" (model={model!r})" if model else ""
            raise ModelNotFoundError(f"{prefix}{model_hint}: {message}")
        if "rate_limit" in lower or "resource_exhausted" in lower or "quota" in lower:
            raise RateLimitError(full_msg, provider_name=self.name)
        raise ProviderError(full_msg, provider_name=self.name)

    def _build_interaction_payload(
        self,
        request: AIRequest,
        *,
        model: str,
        stream: bool = False,
    ) -> dict[str, Any]:
        system_parts: list[str] = []
        turns: list[dict[str, Any]] = []

        messages = list(request.messages)
        if not messages and request.prompt is not None:
            turns.append(
                {
                    "type": "user_input",
                    "content": [{"type": "text", "text": request.prompt}],
                }
            )
        else:
            for msg in messages:
                role = getattr(msg.role, "value", str(msg.role)).lower()
                text = str(msg.content)
                if role == "system":
                    if text.strip():
                        system_parts.append(text)
                elif role == "assistant":
                    turns.append(
                        {
                            "type": "model_output",
                            "content": [{"type": "text", "text": text}],
                        }
                    )
                else:
                    turns.append(
                        {
                            "type": "user_input",
                            "content": [{"type": "text", "text": text}],
                        }
                    )

        if not turns:
            fallback_prompt = request.prompt or ""
            turns.append(
                {
                    "type": "user_input",
                    "content": [{"type": "text", "text": fallback_prompt}],
                }
            )

        if len(turns) == 1 and turns[0]["type"] == "user_input":
            interaction_input: str | list[dict[str, Any]] = turns[0]["content"][0]["text"]
        else:
            interaction_input = turns

        payload: dict[str, Any] = {
            "model": model,
            "input": interaction_input,
            "store": False,
        }
        if stream:
            payload["stream"] = True

        if system_parts:
            payload["system_instruction"] = "\n\n".join(system_parts)

        generation_config: dict[str, Any] = {}
        if request.max_tokens is not None:
            generation_config["max_output_tokens"] = request.max_tokens
        if request.stop:
            generation_config["stop_sequences"] = list(request.stop)
        if generation_config:
            payload["generation_config"] = generation_config

        return payload

    @staticmethod
    def _extract_output_text(data: dict[str, Any]) -> str:
        steps = data.get("steps")
        if not isinstance(steps, list):
            return ""
        parts: list[str] = []
        for step in steps:
            if not isinstance(step, dict):
                continue
            if step.get("type") != "model_output":
                continue
            content = step.get("content")
            if isinstance(content, list):
                for block in content:
                    if isinstance(block, dict) and block.get("type") == "text":
                        text = block.get("text")
                        if isinstance(text, str):
                            parts.append(text)
            elif isinstance(content, str):
                parts.append(content)
        return "".join(parts)

    @staticmethod
    def _extract_usage(data: dict[str, Any]) -> tuple[int, int, int]:
        usage = data.get("usage")
        if not isinstance(usage, dict):
            return 0, 0, 0
        prompt_tokens = int(usage.get("total_input_tokens") or 0)
        completion_tokens = int(usage.get("total_output_tokens") or 0)
        total_tokens = int(usage.get("total_tokens") or (prompt_tokens + completion_tokens))
        return prompt_tokens, completion_tokens, total_tokens

    def generate(self, request: AIRequest) -> AIResponse:
        model = request.model or self.default_model or DEFAULT_GEMINI_MODEL
        payload = self._build_interaction_payload(request, model=model, stream=False)
        headers = self._headers(accept="application/json")
        timeout = request.timeout if request.timeout is not None else self.timeout
        client, should_close = self._get_client(timeout=timeout)
        start = time.perf_counter()

        try:
            response = client.post(
                self._url("interactions"),
                headers=headers,
                json=payload,
                timeout=timeout,
            )
            self._raise_for_http_error(response, model=model)
            data = response.json()
        except httpx.TimeoutException as exc:
            raise AIRequestTimeoutError(
                f"Google Gemini request timed out: {self._sanitize(str(exc))}",
                provider_name=self.name,
                timeout=timeout,
            ) from exc
        except httpx.HTTPError as exc:
            raise ProviderError(
                f"Google Gemini network error: {self._sanitize(str(exc))}",
                provider_name=self.name,
            ) from exc
        except ValueError as exc:
            raise ProviderError(
                f"Google Gemini returned invalid JSON: {self._sanitize(str(exc))}",
                provider_name=self.name,
            ) from exc
        finally:
            if should_close:
                client.close()

        if not isinstance(data, dict):
            raise ProviderError(
                "Google Gemini returned an unexpected response structure.",
                provider_name=self.name,
            )

        if data.get("errors"):
            first_error = data["errors"][0] if isinstance(data["errors"], list) else data["errors"]
            self._raise_for_payload_error(first_error, model=model)

        content = self._extract_output_text(data)
        prompt_tokens, completion_tokens, total_tokens = self._extract_usage(data)
        latency_ms = (time.perf_counter() - start) * 1000.0
        status = data.get("status")
        finish_reason = "stop" if status in (None, "completed") else str(status)

        return AIResponse(
            content=content,
            model=str(data.get("model") or model),
            prompt_tokens=prompt_tokens,
            completion_tokens=completion_tokens,
            total_tokens=total_tokens,
            provider=self.name,
            role="assistant",
            finish_reason=finish_reason,
            latency_ms=latency_ms,
            raw=data,
        )

    def stream(self, request: AIRequest) -> StreamingIterator:
        model = request.model or self.default_model or DEFAULT_GEMINI_MODEL
        payload = self._build_interaction_payload(request, model=model, stream=True)
        headers = self._headers(accept="text/event-stream")
        timeout = request.timeout if request.timeout is not None else self.timeout
        url = self._url("interactions")

        def chunk_gen():
            client, should_close = self._get_client(timeout=timeout)
            chunk_index = 0
            prompt_tokens = 0
            completion_tokens = 0
            emitted_stop = False

            try:
                with client.stream(
                    "POST",
                    url,
                    headers=headers,
                    json=payload,
                    timeout=timeout,
                ) as response:
                    if response.status_code < 200 or response.status_code >= 300:
                        response.read()
                        self._raise_for_http_error(response, model=model)

                    event_name = ""
                    data_lines: list[str] = []

                    def _process_event(evt_name: str, lines: list[str]):
                        nonlocal chunk_index, prompt_tokens, completion_tokens, emitted_stop
                        if not lines:
                            return None
                        raw_data = "\n".join(lines).strip()
                        if not raw_data or raw_data == "[DONE]":
                            return None
                        try:
                            event = json.loads(raw_data)
                        except ValueError as exc:
                            raise ProviderError(
                                f"Google Gemini stream returned invalid JSON event: {self._sanitize(str(exc))}",
                                provider_name=self.name,
                            ) from exc
                        if not isinstance(event, dict):
                            return None

                        effective_type = event.get("event_type") or evt_name
                        if effective_type == "error":
                            self._raise_for_payload_error(event.get("error") or event, model=model)

                        if effective_type == "step.delta":
                            delta = event.get("delta")
                            if isinstance(delta, dict) and delta.get("type") == "text":
                                text = delta.get("text")
                                if isinstance(text, str) and text:
                                    idx = chunk_index
                                    chunk_index += 1
                                    return StreamChunk(
                                        delta=text,
                                        index=idx,
                                        model=model,
                                        prompt_tokens=prompt_tokens,
                                        completion_tokens=completion_tokens,
                                    )
                        elif effective_type == "interaction.completed":
                            interaction = event.get("interaction")
                            if isinstance(interaction, dict):
                                p_tok, c_tok, _ = self._extract_usage(interaction)
                                prompt_tokens = p_tok
                                completion_tokens = c_tok
                            emitted_stop = True
                            idx = chunk_index
                            chunk_index += 1
                            return StreamChunk(
                                delta="",
                                index=idx,
                                model=model,
                                finish_reason="stop",
                                prompt_tokens=prompt_tokens,
                                completion_tokens=completion_tokens,
                            )
                        return None

                    for line in response.iter_lines():
                        if line == "":
                            chunk = _process_event(event_name, data_lines)
                            event_name = ""
                            data_lines = []
                            if chunk is not None:
                                yield chunk
                        elif line.startswith("event:"):
                            event_name = line[len("event:"):].strip()
                        elif line.startswith("data:"):
                            data_lines.append(line[len("data:"):].strip())

                    if data_lines:
                        chunk = _process_event(event_name, data_lines)
                        if chunk is not None:
                            yield chunk

                    if not emitted_stop:
                        yield StreamChunk(
                            delta="",
                            index=chunk_index,
                            model=model,
                            finish_reason="stop",
                            prompt_tokens=prompt_tokens,
                            completion_tokens=completion_tokens,
                        )
            except httpx.TimeoutException as exc:
                raise AIRequestTimeoutError(
                    f"Google Gemini stream timed out: {self._sanitize(str(exc))}",
                    provider_name=self.name,
                    timeout=timeout,
                ) from exc
            except httpx.HTTPError as exc:
                raise ProviderError(
                    f"Google Gemini stream network error: {self._sanitize(str(exc))}",
                    provider_name=self.name,
                ) from exc
            finally:
                if should_close:
                    client.close()

        return StreamingIterator(generator=chunk_gen, model=model, provider=self.name)

    def embed(self, request: EmbeddingRequest) -> EmbeddingResponse:
        if not request.input:
            return EmbeddingResponse(
                embeddings=[],
                model=request.model or DEFAULT_GEMINI_EMBEDDING_MODEL,
                dimensions=request.dimensions or 0,
                tokens_used=0,
            )

        model = request.model or DEFAULT_GEMINI_EMBEDDING_MODEL
        model_resource = model if model.startswith("models/") else f"models/{model}"
        headers = self._headers(accept="application/json")
        batch_requests: list[dict[str, Any]] = []
        for text in request.input:
            item: dict[str, Any] = {
                "model": model_resource,
                "content": {"parts": [{"text": text}]},
            }
            if request.dimensions is not None:
                item["outputDimensionality"] = request.dimensions
            batch_requests.append(item)

        payload = {"requests": batch_requests}
        client, should_close = self._get_client(timeout=self.timeout)
        start = time.perf_counter()

        try:
            response = client.post(
                self._url(f"{model_resource}:batchEmbedContents"),
                headers=headers,
                json=payload,
                timeout=self.timeout,
            )
            self._raise_for_http_error(response, model=model, for_embedding=True)
            data = response.json()
        except httpx.TimeoutException as exc:
            raise AIRequestTimeoutError(
                f"Google Gemini embedding request timed out: {self._sanitize(str(exc))}",
                provider_name=self.name,
                timeout=self.timeout,
            ) from exc
        except httpx.HTTPError as exc:
            raise EmbeddingError(
                f"Google Gemini embedding network error: {self._sanitize(str(exc))}"
            ) from exc
        except ValueError as exc:
            raise EmbeddingError(
                f"Google Gemini embedding returned invalid JSON: {self._sanitize(str(exc))}"
            ) from exc
        finally:
            if should_close:
                client.close()

        raw_embeddings = data.get("embeddings") if isinstance(data, dict) else None
        if not isinstance(raw_embeddings, list):
            raise EmbeddingError("Google Gemini embedding response missing 'embeddings' list.")

        vectors: list[list[float]] = []
        for entry in raw_embeddings:
            values = entry.get("values") if isinstance(entry, dict) else None
            if not isinstance(values, list):
                raise EmbeddingError("Google Gemini embedding entry missing 'values' vector.")
            vectors.append([float(v) for v in values])

        if len(vectors) != len(request.input):
            raise EmbeddingError(
                f"Google Gemini returned {len(vectors)} embeddings for {len(request.input)} inputs."
            )

        dim = len(vectors[0]) if vectors else (request.dimensions or 0)
        latency_ms = (time.perf_counter() - start) * 1000.0

        return EmbeddingResponse(
            embeddings=vectors,
            model=model,
            dimensions=dim,
            tokens_used=sum(len(t.split()) for t in request.input),
            latency_ms=latency_ms,
        )

    def health(self) -> ServiceHealth:
        if not self.api_key or not self.api_key.strip():
            return ServiceHealth(
                service_name=self.name,
                status=HealthStatus.DEGRADED,
                details="Missing GEMINI_API_KEY / GOOGLE_API_KEY",
            )

        client, should_close = self._get_client(timeout=DEFAULT_HEALTH_TIMEOUT_SECONDS)
        try:
            response = client.get(
                self._url("models"),
                headers=self._headers(accept="application/json"),
                params={"pageSize": 1},
                timeout=DEFAULT_HEALTH_TIMEOUT_SECONDS,
            )
            if 200 <= response.status_code < 300:
                return ServiceHealth(
                    service_name=self.name,
                    status=HealthStatus.HEALTHY,
                    details="Gemini API reachable",
                )
            detail, err_status = self._extract_error_detail(response)
            label = f" ({err_status})" if err_status else ""
            if response.status_code in (401, 403):
                return ServiceHealth(
                    service_name=self.name,
                    status=HealthStatus.UNHEALTHY,
                    details=f"Gemini authentication failed (HTTP {response.status_code}{label}): {detail}",
                )
            return ServiceHealth(
                service_name=self.name,
                status=HealthStatus.DEGRADED,
                details=f"Gemini API HTTP {response.status_code}{label}: {detail}",
            )
        except Exception as exc:
            return ServiceHealth(
                service_name=self.name,
                status=HealthStatus.UNHEALTHY,
                details=f"Gemini API unreachable: {self._sanitize(str(exc))}",
            )
        finally:
            if should_close:
                client.close()


__all__ = [
    "DEFAULT_GEMINI_API_VERSION",
    "DEFAULT_GEMINI_BASE_URL",
    "DEFAULT_GEMINI_EMBEDDING_MODEL",
    "DEFAULT_GEMINI_MODEL",
    "GoogleProvider",
]

