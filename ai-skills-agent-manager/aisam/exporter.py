"""各AIプラットフォーム向けの出力とZIPパッケージ生成。

出力のたびに検査を行い、出力レポート(Markdown)を作成する。
レポートには確認済み・未確認のルールを区別して記載し、未確認項目の互換性は保証しない。
"""

from __future__ import annotations

import posixpath
from datetime import date

from . import __version__, checks, frontmatter
from .platforms import entry_file_for, staleness_days
from .zipsafe import build_zip

STALE_DAYS = 90


def _fmt(s: str, name: str) -> str:
    return s.replace("{name}", name)


def map_files(files: dict, kind: str, name: str, profile: dict):
    """パッケージのファイルを出力先パスへ対応付ける。戻り値: (出力ファイル, 除外ファイル)。"""
    ex = profile["export"]
    entry = entry_file_for(profile, kind)
    root = _fmt(ex.get("root", ""), name).strip("/")
    out, skipped = {}, []
    for path, content in files.items():
        if path == entry:
            dest = _fmt(ex["entry_dest"], name)
            if ex.get("strip_frontmatter"):
                text = checks.decode(content)
                if text is not None:
                    fm = frontmatter.parse(text.replace("\r\n", "\n"))
                    if fm.present:
                        content = fm.body.lstrip("\n").encode("utf-8")
        else:
            if not ex.get("include_other_files"):
                skipped.append(path)
                continue
            sub = ex.get("other_files_root", "")
            dest = posixpath.join(sub, path) if sub else path
        full = posixpath.join(root, dest) if root else dest
        out[full] = content
    return out, skipped


def build_report(pkg: dict, version: dict, profile: dict, result: dict, out_paths, skipped, today=None) -> str:
    today = today or date.today()
    pf = result["platforms"].get(profile["id"], [])
    common = result["common"]
    errs = [f for f in common + pf if f["level"] == "error"]
    warns = [f for f in common + pf if f["level"] == "warning"]
    unv = [f for f in pf if f["level"] == "unverified"]
    stale = staleness_days(profile, today)
    lines = [
        f"# 出力レポート: {pkg['display_name']}({pkg['name']})",
        "",
        f"- 出力先: {profile['label']}(設定ID: {profile['id']})",
        f"- 対象の版: 版{version['number']}(作成 {version['created_at']})",
        f"- 出力日: {today.isoformat()}",
        f"- 生成ツール: AI Skills & Agent Manager {__version__}",
        f"- 仕様の確認日: {profile['spec_checked_on']}(経過 {stale} 日)",
        f"- 判定: {result['platform_summary'].get(profile['id'], {}).get('verdict', '-')}",
        "",
        "## 互換性について",
        "",
        "本レポートは、設定ファイルに記録した公式仕様のうち「確認済み」のルールで検査した結果です。",
        "「未確認」の項目、および設定に含まれない仕様については互換性を保証しません。",
        "利用前に各プラットフォームの最新の公式文書を確認してください。",
    ]
    if stale > STALE_DAYS:
        lines += ["", f"注意: 仕様の確認から{STALE_DAYS}日以上経過しています。設定ファイルの再確認を推奨します。"]
    lines += ["", "## 根拠とした公式文書", ""]
    for s in profile["sources"]:
        note = f"(備考: {s['note']})" if s.get("note") else ""
        lines.append(f"- {s['title']} <{s['url']}> 確認日 {s['checked_on']}{note}")
    if profile.get("unverified_notes"):
        lines += ["", "## 未確認事項", ""] + [f"- {n}" for n in profile["unverified_notes"]]
    lines += ["", "## 検査結果", "", f"- エラー: {len(errs)} 件 / 警告: {len(warns)} 件 / 未確認ルール該当: {len(unv)} 件", ""]
    for label, fs in (("エラー", errs), ("警告", warns), ("未確認ルール該当", unv)):
        if fs:
            lines.append(f"### {label}")
            lines.append("")
            for f in fs:
                loc = f"{f['path']}{':' + str(f['line']) if f.get('line') else ''}"
                lines.append(f"- [{loc}] {f['message']}")
            lines.append("")
    lines += ["## 出力ファイル", ""] + [f"- {p}" for p in sorted(out_paths)]
    if skipped:
        lines += ["", "## 出力対象外のファイル", ""] + [f"- {p}" for p in sorted(skipped)]
    return "\n".join(lines) + "\n"


def export(pkg: dict, version: dict, files: dict, profile: dict, profiles: dict, allow_errors=False, today=None):
    """出力を作成する。エラーがある場合は allow_errors=True のときのみ出力する。"""
    kind, name = pkg["kind"], pkg["name"]
    if kind not in profile["kinds"]:
        return {"ok": False, "message": f"{profile['label']} は種別「{kind}」に対応していません。"}
    result = checks.run_all(files, kind, name, {profile["id"]: profile})
    mapped, skipped = map_files(files, kind, name, profile)
    report = build_report(pkg, version, profile, result, mapped.keys(), skipped, today)
    n_err = sum(1 for f in result["common"] + result["platforms"].get(profile["id"], []) if f["level"] == "error")
    if n_err and not allow_errors:
        return {"ok": False, "message": f"エラーが{n_err}件あるため出力を中止しました。内容を確認のうえ「エラーを承知で出力」を選んでください。",
                "report": report, "result": result}
    data = build_zip(mapped)
    fname = f"{name}_v{version['number']}_{profile['id']}.zip"
    return {"ok": True, "zip": data, "filename": fname, "report": report, "result": result,
            "files": sorted(mapped), "skipped": skipped, "error_count": n_err}
