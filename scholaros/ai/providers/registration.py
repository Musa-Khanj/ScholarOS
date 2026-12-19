from scholaros.ai.llm.anthropic import AnthropicLLM
from scholaros.ai.llm.base import LLM
from scholaros.ai.llm.mock import MockLLM
from scholaros.ai.llm.ollama import OllamaLLM
from scholaros.ai.llm.openai import OpenAILLM
from scholaros.ai.llm.provider_adapter import ProviderLLM
from scholaros.ai.prompt.executor import PromptExecutor
from scholaros.ai.providers.google import DEFAULT_GEMINI_BASE_URL, DEFAULT_GEMINI_MODEL, GoogleProvider
from scholaros.config.defaults import DEFAULT_LLM_BASE_URL
from scholaros.config.model import LLMConfig
from scholaros.container import Container
from scholaros.container.lifetime import ServiceLifetime


def register_ai_services(
    container: Container,
) -> None:
    def llm_factory() -> LLM:
        if container.registry.contains(LLMConfig):
            cfg = container.resolve(LLMConfig)
            provider_name = cfg.provider.strip().lower()
            if provider_name == "openai":
                return OpenAILLM(
                    api_key=cfg.api_key or "sk-test",
                    model=cfg.model,
                    base_url=cfg.base_url,
                )
            elif provider_name == "anthropic":
                return AnthropicLLM(
                    api_key=cfg.api_key or "test",
                    model=cfg.model,
                    base_url=cfg.base_url,
                )
            elif provider_name in ("google", "gemini"):
                gemini_base_url = (
                    cfg.base_url
                    if cfg.base_url and cfg.base_url.rstrip("/") != DEFAULT_LLM_BASE_URL.rstrip("/")
                    else DEFAULT_GEMINI_BASE_URL
                )
                gemini_model = cfg.model or DEFAULT_GEMINI_MODEL
                google_provider = GoogleProvider(
                    api_key=cfg.api_key,
                    default_model=gemini_model,
                    base_url=gemini_base_url,
                    timeout=cfg.timeout,
                )
                return ProviderLLM(
                    provider=google_provider,
                    model=gemini_model,
                    timeout=cfg.timeout,
                    temperature=cfg.temperature,
                )
            elif provider_name == "mock":
                return MockLLM(model=cfg.model)
            else:
                return OllamaLLM(
                    model=cfg.model,
                    base_url=cfg.base_url,
                )
        return OllamaLLM()

    container.add_factory(
        LLM,
        llm_factory,
        lifetime=ServiceLifetime.SINGLETON,
    )

    container.add_singleton(
        PromptExecutor,
        PromptExecutor,
    )
