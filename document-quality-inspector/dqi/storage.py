"""ローカル保存領域(検査履歴・ルールセット・設定)と、バックアップ/復元。

保存先は既定で ./dqi-data(環境変数 DQI_DATA で変更可)。外部送信は行わない。
削除は即時削除せず trash/ へ移動し、復元可能にする。
"""
from __future__ import annotations

import json
import os
import re
import secrets
import shutil
import tempfile
import zipfile
from datetime import datetime
from pathlib import Path, PurePosixPath

from . import APP_NAME, __version__
from .rules import RuleError, default_rules_path, parse_ruleset

SAFE_NAME = re.compile(r"^[\w\-.ぁ-んァ-ヶー一-龥々]{1,80}$")


def default_data_dir() -> Path:
    return Path(os.environ.get("DQI_DATA") or (Path.cwd() / "dqi-data")).resolve()


def _now() -> str:
    return datetime.now().strftime("%Y%m%d_%H%M%S")


class Storage:
    def __init__(self, root: Path | None = None):
        self.root = Path(root or default_data_dir()).resolve()
        for d in ("results", "rulesets", "backups", "trash"):
            (self.root / d).mkdir(parents=True, exist_ok=True)

    # ---------------- 設定
    @property
    def settings_path(self) -> Path:
        return self.root / "settings.json"

    def settings(self) -> dict:
        try:
            return json.loads(self.settings_path.read_text(encoding="utf-8"))
        except (FileNotFoundError, json.JSONDecodeError):
            return {"ruleset": "default", "visual": True}

    def save_settings(self, data: dict) -> dict:
        cur = self.settings()
        cur.update({k: v for k, v in data.items() if k in ("ruleset", "visual", "formats")})
        _atomic_write(self.settings_path, json.dumps(cur, ensure_ascii=False, indent=2))
        return cur

    # ---------------- ルールセット
    def list_rulesets(self) -> list[dict]:
        out = [{"name": "default", "builtin": True, "path": str(default_rules_path())}]
        for p in sorted((self.root / "rulesets").glob("*.yaml")):
            out.append({"name": p.stem, "builtin": False, "path": str(p)})
        return out

    def ruleset_path(self, name: str) -> Path:
        if name == "default":
            return default_rules_path()
        if not SAFE_NAME.match(name):
            raise ValueError("ルールセット名に使用できない文字が含まれています")
        return self.root / "rulesets" / f"{name}.yaml"

    def read_ruleset_text(self, name: str) -> str:
        p = self.ruleset_path(name)
        if not p.exists():
            raise FileNotFoundError(name)
        return p.read_text(encoding="utf-8")

    def load_ruleset(self, name: str):
        return parse_ruleset(self.read_ruleset_text(name), source=name)

    def save_ruleset(self, name: str, text: str) -> dict:
        """検証に通ったルールのみ保存。既存は backups/ に退避してから上書き。"""
        if name == "default":
            raise ValueError("組み込みの default は変更できません。別名で保存してください")
        rs = parse_ruleset(text, source=name)  # RuleError を送出
        p = self.ruleset_path(name)
        backup = None
        if p.exists():
            backup = self.root / "backups" / f"ruleset_{name}_{_now()}_{secrets.token_hex(2)}.yaml"
            shutil.copy2(p, backup)
        _atomic_write(p, text)
        return {"name": name, "rules": len(rs.rules), "exceptions": len(rs.exceptions), "warnings": rs.warnings,
                "backup": str(backup) if backup else None}

    def delete_ruleset(self, name: str) -> str:
        p = self.ruleset_path(name)
        if name == "default" or not p.exists():
            raise ValueError("削除できないルールセットです")
        dest = self.root / "trash" / f"ruleset_{name}_{_now()}.yaml"
        shutil.move(str(p), dest)
        return str(dest)

    # ---------------- 検査結果
    def new_result_dir(self) -> tuple[str, Path]:
        rid = f"{_now()}_{secrets.token_hex(3)}"
        d = self.root / "results" / rid
        (d / "original").mkdir(parents=True)
        return rid, d

    def result_dir(self, rid: str) -> Path:
        if not re.fullmatch(r"\d{8}_\d{6}_[0-9a-f]{6}", rid or ""):
            raise ValueError("不正な結果IDです")
        d = self.root / "results" / rid
        if not d.exists():
            raise FileNotFoundError(rid)
        return d

    def save_result(self, rid: str, result: dict, meta: dict) -> None:
        d = self.root / "results" / rid
        _atomic_write(d / "result.json", json.dumps(result, ensure_ascii=False, indent=1))
        _atomic_write(d / "meta.json", json.dumps(meta, ensure_ascii=False, indent=1))

    def load_result(self, rid: str) -> dict:
        return json.loads((self.result_dir(rid) / "result.json").read_text(encoding="utf-8"))

    def load_meta(self, rid: str) -> dict:
        return json.loads((self.result_dir(rid) / "meta.json").read_text(encoding="utf-8"))

    def original_file(self, rid: str) -> Path:
        files = list((self.result_dir(rid) / "original").iterdir())
        if not files:
            raise FileNotFoundError("原本の控えがありません")
        return files[0]

    def list_results(self) -> list[dict]:
        out = []
        for d in sorted((self.root / "results").iterdir(), reverse=True):
            try:
                meta = json.loads((d / "meta.json").read_text(encoding="utf-8"))
                res = json.loads((d / "result.json").read_text(encoding="utf-8"))
            except (FileNotFoundError, json.JSONDecodeError):
                continue
            out.append({"id": d.name, "file_name": res["file_name"], "file_kind": res["file_kind"], "started_at": res["started_at"],
                        "summary": res["summary"], "ruleset": res["ruleset_name"], "is_sample": res.get("is_sample", False),
                        "visual": res.get("visual", {}).get("status"), "fixed": meta.get("fixed", [])})
        return out

    def delete_result(self, rid: str) -> str:
        d = self.result_dir(rid)
        dest = self.root / "trash" / f"result_{rid}"
        shutil.move(str(d), dest)
        return str(dest)

    def list_trash(self) -> list[str]:
        return sorted(p.name for p in (self.root / "trash").iterdir())

    def restore_from_trash(self, name: str) -> str:
        src = self.root / "trash" / name
        if not src.exists() or "/" in name or "\\" in name:
            raise FileNotFoundError(name)
        if name.startswith("result_"):
            dest = self.root / "results" / name[len("result_"):]
        elif name.startswith("ruleset_"):
            stem = re.sub(r"_\d{8}_\d{6}\.yaml$", "", name[len("ruleset_"):])
            dest = self.root / "rulesets" / f"{stem}.yaml"
        else:
            raise ValueError("復元できない項目です")
        if dest.exists():
            raise FileExistsError(f"復元先が既に存在します: {dest.name}")
        shutil.move(str(src), dest)
        return str(dest)

    # ---------------- バックアップ / 復元
    def backup(self, dest: Path | None = None, include_originals: bool = True) -> Path:
        dest = dest or (self.root / "backups" / f"dqi_backup_{_now()}_{secrets.token_hex(2)}.zip")
        if dest.exists():
            raise FileExistsError(f"バックアップ先が既に存在します: {dest}")
        dest.parent.mkdir(parents=True, exist_ok=True)
        manifest = {"app": APP_NAME, "version": __version__, "created": datetime.now().isoformat(timespec="seconds"),
                    "include_originals": include_originals}
        with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as z:
            z.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=1))
            for sub in ("results", "rulesets"):
                for p in sorted((self.root / sub).rglob("*")):
                    if p.is_file():
                        rel = p.relative_to(self.root).as_posix()
                        if not include_originals and "/original/" in rel:
                            continue
                        z.write(p, rel)
            if self.settings_path.exists():
                z.write(self.settings_path, "settings.json")
        return dest

    def restore(self, zip_path: Path) -> dict:
        """バックアップから復元する。復元前に現状を自動バックアップする。"""
        if not zipfile.is_zipfile(zip_path):
            raise ValueError("ZIP ファイルではありません")
        with zipfile.ZipFile(zip_path) as z:
            names = z.namelist()
            if "manifest.json" not in names:
                raise ValueError("DQI のバックアップではありません(manifest.json がありません)")
            manifest = json.loads(z.read("manifest.json"))
            if manifest.get("app") != APP_NAME:
                raise ValueError("DQI のバックアップではありません")
            for n in names:
                pp = PurePosixPath(n)
                if pp.is_absolute() or ".." in pp.parts or not (n == "manifest.json" or n == "settings.json"
                                                                 or n.startswith(("results/", "rulesets/"))):
                    raise ValueError(f"不正なパスを含むため復元を中止しました: {n}")
            for n in names:
                if n.startswith("rulesets/") and n.endswith(".yaml"):
                    try:
                        parse_ruleset(z.read(n).decode("utf-8"), source=n)
                    except RuleError as e:
                        raise ValueError(f"バックアップ内のルールセット {n} が不正です: {e}") from e
            pre = self.backup(self.root / "backups" / f"pre_restore_{_now()}_{secrets.token_hex(2)}.zip")
            with tempfile.TemporaryDirectory(dir=self.root) as tmp:
                z.extractall(tmp)
                for sub in ("results", "rulesets"):
                    cur = self.root / sub
                    old = self.root / "trash" / f"{sub}_before_restore_{_now()}_{secrets.token_hex(2)}"
                    shutil.move(str(cur), old)
                    src = Path(tmp) / sub
                    if src.exists():
                        shutil.move(str(src), cur)
                    else:
                        cur.mkdir()
                if (Path(tmp) / "settings.json").exists():
                    shutil.copy2(Path(tmp) / "settings.json", self.settings_path)
        return {"restored_from": str(zip_path), "pre_restore_backup": str(pre), "manifest": manifest,
                "results": len(list((self.root / "results").iterdir()))}


def _atomic_write(path: Path, text: str):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + f".{secrets.token_hex(3)}.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)
