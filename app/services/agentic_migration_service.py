from __future__ import annotations

import json
import re
from typing import Any
from urllib.error import HTTPError, URLError
from pydantic import ValidationError

from pydantic import BaseModel, Field

from app.core.config import get_settings
from app.models.compatibility import CompatibilityReport
from app.models.ir import NormalizedDatabaseIR
from app.services.llm_service import (
    LLMProvider,
    OpenAICompatibleHTTPProvider,
)


class AgentAction(BaseModel):
    object_name: str = Field(..., min_length=1)
    object_type: str = Field(..., min_length=1)
    action: str = Field(..., min_length=1)
    risk: str = Field(default="medium")
    reason: str = Field(default="")
    dependencies: list[str] = Field(default_factory=list)
    sql_idea: str = Field(default="")
    rollback_idea: str = Field(default="")
    requires_human_review: bool = True


class AgenticPlanPayload(BaseModel):
    summary: str = ""
    actions: list[AgentAction] = Field(default_factory=list)
    blocked_actions: list[AgentAction] = Field(default_factory=list)
    execution_order: list[str] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)
    requires_human_review: bool = True


class AgentReviewPayload(BaseModel):
    approved: bool = False
    issues: list[str] = Field(default_factory=list)
    approved_actions: list[str] = Field(default_factory=list)
    blocked_actions: list[str] = Field(default_factory=list)
    reviewer_guidance: str = ""

    @classmethod
    def model_validate(cls, obj, **kwargs):
        if isinstance(obj, dict):
            normalized = dict(obj)
            for field_name in ("approved_actions", "blocked_actions"):
                values = normalized.get(field_name)
                if isinstance(values, list):
                    normalized[field_name] = [
                        value.get("object_name")
                        if isinstance(value, dict) and value.get("object_name")
                        else str(value)
                        for value in values
                    ]
        else:
            normalized = obj
        return super().model_validate(normalized, **kwargs)


class AgenticMigrationResult(BaseModel):
    llm_invoked: bool
    provider_used: str
    model_used: str | None
    fallback_reason: str | None = None
    plan: AgenticPlanPayload
    review: AgentReviewPayload
    agent_steps: int
    requires_human_review: bool = True


PLANNER_PROMPT = (
    "You are a PostgreSQL 14-to-17 migration planner. "
    "Analyze the supplied normalized schema metadata and compatibility findings. "
    "Propose an ordered, conservative migration plan. Never claim execution has happened. "
    "Every action must include object_name, object_type, action, risk, reason, dependencies, "
    "sql_idea, rollback_idea, and requires_human_review=true. "
    "Do not propose destructive SQL. Do not include table row data or credentials. "
    "Return a JSON object with this exact top-level shape: "
    '{"summary":string,"actions":[{"object_name":string,"object_type":string,"action":string,'
    '"risk":string,"reason":string,"dependencies":[string],"sql_idea":string,'
    '"rollback_idea":string,"requires_human_review":true}],'
    '"blocked_actions":[],"execution_order":[string],"assumptions":[string],'
    '"requires_human_review":true}'
)

REVIEWER_PROMPT = (
    "You are an independent PostgreSQL migration safety reviewer. "
    "Review the planner JSON. Reject nonexistent mappings, destructive SQL, "
    "unsupported objects, missing dependencies, and actions without a rollback idea. "
    "Return JSON with approved, issues, approved_actions, blocked_actions, and reviewer_guidance."
)


class AgenticMigrationService:
    _dangerous = re.compile(
        r"\b(DROP\s+(DATABASE|SCHEMA|TABLE)|TRUNCATE|DELETE\s+FROM|"
        r"UPDATE\s+.+\s+SET|ALTER\s+SYSTEM|COPY\s+.+\s+FROM|"
        r"CREATE\s+DATABASE|DROP\s+COLUMN)\b",
        re.IGNORECASE,
    )

    @staticmethod
    def _providers() -> list[LLMProvider]:
        settings = get_settings()
        providers: list[LLMProvider] = []
        supported = {"openai", "openai_compatible", "groq", "openrouter", "gemini"}
        if settings.llm_api_key and settings.llm_provider in supported:
            providers.append(
                OpenAICompatibleHTTPProvider(
                    base_url=settings.llm_base_url,
                    api_key=settings.llm_api_key,
                    model=settings.llm_model,
                    timeout_seconds=settings.llm_timeout_seconds,
                    name=settings.llm_provider,
                )
            )
        if (
            settings.llm_fallback_enabled
            and settings.llm_fallback_api_key
            and settings.llm_fallback_provider in supported
        ):
            providers.append(
                OpenAICompatibleHTTPProvider(
                    base_url=settings.llm_fallback_base_url,
                    api_key=settings.llm_fallback_api_key,
                    model=settings.llm_fallback_model,
                    timeout_seconds=settings.llm_fallback_timeout_seconds,
                    name=settings.llm_fallback_provider,
                )
            )
        return providers

    @classmethod
    def _bounded_context(
        cls,
        ir: NormalizedDatabaseIR,
        compat: CompatibilityReport,
    ) -> str:
        context: dict[str, Any] = {
            "source_version": compat.source_version,
            "target_version": compat.target_version,
            "schema_names": ir.schemas,
            "tables": [
                {
                    "name": table.name,
                    "schema": table.schema_name,
                    "columns": [
                        {
                            "name": column.name,
                            "type": column.data_type,
                            "nullable": column.nullable,
                            "default": column.default,
                        }
                        for column in table.columns
                    ],
                }
                for table in ir.tables
            ],
            "routines": [
                {
                    "name": routine.name,
                    "schema": routine.schema_name,
                    "kind": routine.routine_type,
                    "definition_present": bool(routine.definition),
                }
                for routine in ir.routines
            ],
            "findings": [
                finding.model_dump(mode="json")
                for finding in compat.findings
            ],
        }
        serialized = json.dumps(context, ensure_ascii=False)
        limit = get_settings().llm_max_prompt_chars
        return serialized[:limit]

    @classmethod
    def _validate_plan(cls, plan: AgenticPlanPayload) -> tuple[AgenticPlanPayload, list[str]]:
        issues: list[str] = []
        safe_actions: list[AgentAction] = []
        for action in plan.actions:
            if cls._dangerous.search(action.sql_idea):
                issues.append(f"{action.object_name}: destructive SQL idea rejected")
                plan.blocked_actions.append(action)
                continue
            if not action.rollback_idea.strip():
                issues.append(f"{action.object_name}: rollback idea is required")
                plan.blocked_actions.append(action)
                continue
            action.requires_human_review = True
            safe_actions.append(action)
        plan.actions = safe_actions
        plan.requires_human_review = True
        return plan, issues

    @staticmethod
    def _extract(raw: str) -> dict[str, Any]:
        text = raw.strip()
        fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL | re.IGNORECASE)
        if fenced:
            text = fenced.group(1)
        elif "{" in text and "}" in text:
            start = text.find("{")
            end = text.rfind("}")
            text = text[start:end + 1]
        value = json.loads(text)
        if not isinstance(value, dict):
            raise ValueError("Agent output must be a JSON object.")
        return value

    @classmethod
    def create_plan(
        cls,
        ir: NormalizedDatabaseIR,
        compat: CompatibilityReport,
    ) -> AgenticMigrationResult:
        settings = get_settings()
        fallback_plan = AgenticPlanPayload(
            summary="Deterministic migration planning active.",
            assumptions=[
                "LLM is unavailable or disabled.",
                "Existing deterministic agents remain authoritative.",
            ],
        )
        fallback_review = AgentReviewPayload(
            approved=False,
            issues=["No live LLM planner/reviewer result was produced."],
            reviewer_guidance="Human review remains required.",
        )

        providers = cls._providers()
        if not settings.llm_enabled or not providers:
            return AgenticMigrationResult(
                llm_invoked=False,
                provider_used="none",
                model_used=None,
                fallback_reason="LLM disabled or no API key configured.",
                plan=fallback_plan,
                review=fallback_review,
                agent_steps=0,
            )

        context = cls._bounded_context(ir, compat)
        failures: list[str] = []
        for provider in providers:
            try:
                raw_plan = provider.generate_json(
                    PLANNER_PROMPT,
                    json.dumps(
                        {"step": "plan", "context": json.loads(context)},
                        ensure_ascii=False,
                    ),
                )
                plan = AgenticPlanPayload.model_validate(cls._extract(raw_plan))
                plan, deterministic_issues = cls._validate_plan(plan)

                raw_review = provider.generate_json(
                    REVIEWER_PROMPT,
                    json.dumps(
                        {
                            "step": "review",
                            "planner_output": plan.model_dump(mode="json"),
                            "deterministic_issues": deterministic_issues,
                        },
                        ensure_ascii=False,
                    ),
                )
                review = AgentReviewPayload.model_validate(cls._extract(raw_review))
                if deterministic_issues:
                    review.approved = False
                    review.issues = list(dict.fromkeys([*review.issues, *deterministic_issues]))

                return AgenticMigrationResult(
                    llm_invoked=True,
                    provider_used=provider.name,
                    model_used=getattr(provider, "model", settings.llm_model),
                    fallback_reason=None,
                    plan=plan,
                    review=review,
                    agent_steps=2,
                )
            except (
                json.JSONDecodeError,
                KeyError,
                TypeError,
                ValidationError,
                HTTPError,
                URLError,
                OSError,
                ValueError,
            ) as exc:
                failures.append(f"{provider.name}: {exc}")

        return AgenticMigrationResult(
            llm_invoked=True,
            provider_used=providers[-1].name,
            model_used=getattr(providers[-1], "model", settings.llm_model),
            fallback_reason=f"Agent providers failed ({'; '.join(failures)}); deterministic fallback used.",
            plan=fallback_plan,
            review=fallback_review,
            agent_steps=len(providers),
        )
