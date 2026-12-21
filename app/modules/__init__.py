"""機能モジュールの登録。

モジュールを追加する場合は、MODULE / RESOURCES / MIGRATIONS を持つファイルを作成し、
下記 MODULES に追加する。マイグレーションは (モジュールID, 版数, SQL) で管理され、
起動時に未適用分のみ適用される。
"""
from __future__ import annotations

from ..resource import Registry
from . import ai, interests, knowledge, learning, projects, reading, reviews

# 依存関係順(参照先モジュールを先に)
MODULES = [projects, learning, knowledge, reading, ai, reviews, interests]


def build_registry() -> Registry:
    registry = Registry()
    for mod in MODULES:
        registry.register_module(mod.MODULE, mod.RESOURCES)
    return registry


def all_migrations() -> list[tuple[str, int, str]]:
    result = []
    for mod in MODULES:
        result.extend(mod.MIGRATIONS)
    return result
