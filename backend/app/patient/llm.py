"""Thin OpenAI wrapper: the only module that calls the API."""

import json
import os
from functools import cache
from typing import Protocol

DEFAULT_MODEL = "gpt-4.1-mini"
# USD per 1M tokens (input, cached input, output), from developers.openai.com/api/docs/pricing, 2026-11-28
PRICES = {"gpt-4.1-mini": (0.40, 0.10, 1.60)}


class LLMError(RuntimeError):
    """The model call failed or returned unusable output."""


class LLMRefusal(LLMError):
    """The model's safety layer refused (e.g. a student mentions cancer). Usually passes on retry."""


class LLM(Protocol):
    def complete_json(self, messages: list[dict], schema: dict, name: str) -> dict: ...


class OpenAILLM:
    def __init__(
        self, model: str | None = None, base_url: str | None = None, max_tokens: int | None = None
    ) -> None:
        if not os.getenv("OPENAI_API_KEY"):
            raise LLMError("OPENAI_API_KEY is not set (see .env.example)")
        from openai import OpenAI

        # Defaults: the patient chat settings from .env (OPENAI_BASE_URL e.g. local Ollama for testing)
        self.client = OpenAI(base_url=base_url or os.getenv("OPENAI_BASE_URL") or None)
        self.model = model or os.getenv("CHAT_MODEL") or DEFAULT_MODEL
        self.max_tokens = max_tokens

    def complete_json(self, messages: list[dict], schema: dict, name: str) -> dict:
        from openai import OpenAIError

        try:
            resp = self.client.chat.completions.create(
                model=self.model,
                messages=messages,
                response_format={
                    "type": "json_schema",
                    "json_schema": {"name": name, "strict": True, "schema": schema},
                },
                max_completion_tokens=self.max_tokens,
            )
        except OpenAIError as e:
            raise LLMError(f"OpenAI request failed: {e}") from e
        self.print_cost(resp.usage)
        msg = resp.choices[0].message
        if msg.refusal:
            raise LLMRefusal(f"model refused: {msg.refusal}")
        try:
            return json.loads(msg.content or "")
        except json.JSONDecodeError as e:
            raise LLMError("model returned invalid JSON") from e

    def print_cost(self, usage) -> None:
        if not usage:
            return
        details = usage.prompt_tokens_details
        cached = (details.cached_tokens if details else 0) or 0
        tokens = f"(in {usage.prompt_tokens}, cached {cached}, out {usage.completion_tokens})  {self.model}"
        if self.model not in PRICES:  # e.g. Ollama: free, no price known
            print(f"cost n/a  {tokens}", flush=True)
            return
        p_in, p_cached, p_out = PRICES[self.model]
        cost = (
            (usage.prompt_tokens - cached) * p_in + cached * p_cached + usage.completion_tokens * p_out
        ) / 1e6
        print(f"cost ${cost:.5f}  {tokens}", flush=True)


@cache
def get_llm() -> LLM:
    # FastAPI dependency for the patient; tests override it with a fake
    tokens = os.getenv("CHAT_MAX_TOKENS")
    return OpenAILLM(max_tokens=int(tokens) if tokens else None)


@cache
def get_generate_llm() -> LLM:
    # Case creator: own model and endpoint, falling back to the chat settings; no reply token cap
    return OpenAILLM(
        model=os.getenv("GENERATE_MODEL") or None, base_url=os.getenv("GENERATE_BASE_URL") or None
    )
