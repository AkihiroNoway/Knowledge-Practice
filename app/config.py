"""アプリケーション設定。

設定値は環境変数、またはプロジェクト直下の .env ファイルから読み込む。
APIキー等の秘密情報はデータベースやフロントエンドに保存・送信しない。
"""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

APP_NAME = "NoWay Knowledge Cockpit"
APP_VERSION = "1.0.0"
EXPORT_FORMAT = "noway-knowledge-cockpit-export"
EXPORT_FORMAT_VERSION = 1

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"
SAMPLE_FILE = BASE_DIR / "sample_data" / "sample.json"


def _load_dotenv(path: Path) -> dict[str, str]:
    """最小限の .env パーサー(KEY=VALUE 形式、# はコメント)。外部ライブラリに依存しない。"""
    values: dict[str, str] = {}
    if not path.is_file():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        value = value.strip().strip('"').strip("'")
        values[key.strip()] = value
    return values


def _env(name: str, default: str, dotenv: dict[str, str]) -> str:
    return os.environ.get(name, dotenv.get(name, default))


@dataclass
class Config:
    host: str = "127.0.0.1"
    port: int = 8765
    data_dir: Path = BASE_DIR / "data"
    auto_backup_keep: int = 14
    auto_backup_interval_hours: int = 24
    ai_provider: str = "local"  # local | anthropic
    ai_model: str = "claude-opus-5-5"
    allowed_hosts: list[str] = field(default_factory=list)

    @property
    def db_path(self) -> Path:
        return self.data_dir / "cockpit.db"

    @property
    def backup_dir(self) -> Path:
        return self.data_dir / "backups"

    @classmethod
    def from_env(cls, **overrides) -> "Config":
        dotenv = _load_dotenv(BASE_DIR / ".env")
        data_dir = Path(_env("KC_DATA_DIR", str(BASE_DIR / "data"), dotenv)).expanduser()
        cfg = cls(
            host=_env("KC_HOST", "127.0.0.1", dotenv),
            port=int(_env("KC_PORT", "8765", dotenv)),
            data_dir=data_dir,
            auto_backup_keep=int(_env("KC_AUTO_BACKUP_KEEP", "14", dotenv)),
            auto_backup_interval_hours=int(_env("KC_AUTO_BACKUP_INTERVAL_HOURS", "24", dotenv)),
            ai_provider=_env("KC_AI_PROVIDER", "local", dotenv).lower(),
            ai_model=_env("KC_AI_MODEL", "claude-opus-5-5", dotenv),
            allowed_hosts=[h.strip() for h in _env("KC_ALLOWED_HOSTS", "", dotenv).split(",") if h.strip()],
        )
        # APIキーは環境変数としてのみ扱い、Config には保持しない(SDK が環境変数から読む)。
        if "ANTHROPIC_API_KEY" in dotenv and "ANTHROPIC_API_KEY" not in os.environ:
            os.environ["ANTHROPIC_API_KEY"] = dotenv["ANTHROPIC_API_KEY"]
        for key, value in overrides.items():
            setattr(cfg, key, value)
        return cfg
