import json
from types import SimpleNamespace

from app.models.compatibility import CompatibilityReport, CompatibilitySummary
from app.models.ir import IRColumn, IRTable, NormalizedDatabaseIR
from app.services.agentic_migration_service import AgenticMigrationService
from app.services.agentic_migration_service import AgentReviewPayload


class _FakeProvider:
    name = "fake"
    model = "fake-agent-v1"

    def __init__(self, responses: list[str]) -> None:
        self.responses = iter(responses)

    def generate_json(self, system_prompt: str, user_prompt: str) -> str:
        return next(self.responses)


def test_agentic_plan_requires_review_and_rejects_destructive_sql(monkeypatch):
    ir = NormalizedDatabaseIR(
        project_id="project",
        input_id="input",
        schemas=["public"],
        tables=[
            IRTable(
                name="employees",
                columns=[IRColumn(name="id", data_type="integer")],
            )
        ],
    )
    compat = CompatibilityReport(
        project_id="project",
        input_id="input",
        ir_version="1.0.0",
        source_version="14",
        target_version="17",
        summary=CompatibilitySummary(total_objects_evaluated=1),
    )
    planner = json.dumps(
        {
            "summary": "Create or reconcile the employees table.",
            "actions": [
                {
                    "object_name": "public.employees",
                    "object_type": "table",
                    "action": "reconcile",
                    "risk": "high",
                    "reason": "Target structure differs.",
                    "dependencies": [],
                    "sql_idea": "DROP TABLE public.employees",
                    "rollback_idea": "Restore from backup",
                    "requires_human_review": True,
                }
            ],
            "blocked_actions": [],
            "execution_order": ["public.employees"],
            "assumes": [],
            "requires_human_review": True,
        }
    )
    reviewer = json.dumps(
        {
            "approved": True,
            "issues": [],
            "approved_actions": ["public.employees"],
            "blocked_actions": [],
            "reviewer_guidance": "Review required.",
        }
    )
    provider = _FakeProvider([planner, reviewer])
    monkeypatch.setattr(AgenticMigrationService, "_providers", lambda: [provider])
    monkeypatch.setattr(
        "app.services.agentic_migration_service.get_settings",
        lambda: SimpleNamespace(
            llm_enabled=True,
            llm_model="fake-agent-v1",
            llm_max_prompt_chars=12000,
        ),
    )

    result = AgenticMigrationService.create_plan(ir, compat)

    assert result.llm_invoked is True
    assert result.agent_steps == 2
    assert result.plan.requires_human_review is True
    assert result.review.approved is False
    assert len(result.plan.blocked_actions) == 1
    assert any("destructive" in issue.lower() for issue in result.review.issues)


def test_reviewer_normalizes_object_entries_to_action_names():
    review = AgentReviewPayload.model_validate(
        {
            "approved": True,
            "approved_actions": [
                {"object_name": "public.employees", "object_type": "table"}
            ],
            "blocked_actions": [],
            "issues": [],
        }
    )
    assert review.approved_actions == ["public.employees"]
