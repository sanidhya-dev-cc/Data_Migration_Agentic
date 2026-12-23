from app.services.change_detection_service import ChangeDetectionService


def _snapshot(table_name: str, column_name: str, row_count: int) -> dict:
    return {
        "schema_name": "public",
        "tables": [
            {
                "name": table_name,
                "columns": [{"name": column_name, "type": "integer"}],
                "row_count": row_count,
            }
        ],
        "views": [],
        "routines": [],
        "constraints": [],
        "indexes": [],
        "triggers": [],
        "sequences": [],
        "types": [],
        "extensions": [],
    }


def test_change_detection_reports_new_columns_and_rows():
    baseline = {
        "source": _snapshot("employees", "id", 10),
        "target": _snapshot("employees", "id", 10),
    }
    current = {
        "source": _snapshot("employees", "employee_id", 12),
        "target": _snapshot("employees", "id", 10),
    }

    result = ChangeDetectionService.compare_snapshots(baseline, current)

    assert result["changes_detected"] is True
    assert result["source_changed"] is True
    assert result["target_changed"] is False
    assert result["source_changes"]["tables"]["modified"] == ["employees"]


def test_change_detection_reports_no_changes_for_matching_snapshots():
    snapshot = {
        "source": _snapshot("employees", "id", 10),
        "target": _snapshot("employees", "id", 10),
    }

    result = ChangeDetectionService.compare_snapshots(snapshot, snapshot)

    assert result["changes_detected"] is False
    assert result["source_changes"] == {}
    assert result["target_changes"] == {}
