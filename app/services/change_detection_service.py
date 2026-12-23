from __future__ import annotations

import hashlib
import json
from typing import Any

from app.agents.migration.connections import source_connection, target_connection
from app.api.database_browser import _snapshot


class ChangeDetectionService:
    @staticmethod
    def _canonical_snapshot(snapshot: dict[str, Any]) -> dict[str, Any]:
        ignored = {"database_name", "server_version"}
        return {
            key: value
            for key, value in snapshot.items()
            if key not in ignored
        }

    @classmethod
    def snapshot_hash(cls, snapshot: dict[str, Any]) -> str:
        canonical = json.dumps(
            cls._canonical_snapshot(snapshot),
            sort_keys=True,
            separators=(",", ":"),
            default=str,
        )
        return hashlib.sha256(canonical.encode("utf-8")).hexdigest()

    @classmethod
    def capture(cls, schema_name: str) -> dict[str, Any]:
        with source_connection() as source, target_connection(read_only=True) as target:
            source_snapshot = _snapshot(source, schema_name)
            target_snapshot = _snapshot(target, schema_name)
        return {
            "schema_name": schema_name,
            "source": source_snapshot,
            "target": target_snapshot,
            "source_hash": cls.snapshot_hash(source_snapshot),
            "target_hash": cls.snapshot_hash(target_snapshot),
        }

    @staticmethod
    def _object_map(items: list[Any], key_name: str = "name") -> dict[str, Any]:
        result: dict[str, Any] = {}
        for item in items:
            if isinstance(item, dict):
                key = item.get(key_name) or item.get("signature") or item.get("table")
                if key:
                    result[str(key)] = item
            elif isinstance(item, str):
                result[item] = item
        return result

    @classmethod
    def compare_snapshots(
        cls,
        baseline: dict[str, Any],
        current: dict[str, Any],
    ) -> dict[str, Any]:
        sections = (
            "tables",
            "views",
            "routines",
            "constraints",
            "indexes",
            "triggers",
            "sequences",
            "types",
            "extensions",
        )
        changes: dict[str, Any] = {}
        for side in ("source", "target"):
            side_changes: dict[str, Any] = {}
            baseline_side = baseline.get(side) if isinstance(baseline, dict) else {}
            current_side = current.get(side) if isinstance(current, dict) else {}
            for section in sections:
                baseline_items = cls._object_map(baseline_side.get(section, []) if isinstance(baseline_side, dict) else [])
                current_items = cls._object_map(current_side.get(section, []) if isinstance(current_side, dict) else [])
                added = sorted(set(current_items) - set(baseline_items))
                removed = sorted(set(baseline_items) - set(current_items))
                modified = sorted(
                    key
                    for key in set(baseline_items) & set(current_items)
                    if baseline_items[key] != current_items[key]
                )
                if added or removed or modified:
                    side_changes[section] = {
                        "added": added,
                        "removed": removed,
                        "modified": modified,
                    }
            changes[side] = side_changes

        source_changed = bool(changes["source"])
        target_changed = bool(changes["target"])
        return {
            "changes_detected": source_changed or target_changed,
            "source_changed": source_changed,
            "target_changed": target_changed,
            "source_changes": changes["source"],
            "target_changes": changes["target"],
        }
