"""Java アダプター(将来対応のための枠組み)。

実装方針(ARCHITECTURE.md「Java への拡張」参照):
- javac でコンパイルし、JDI(Java Debug Interface)を使うトレーサーを別プロセスの JVM で起動する。
- StepRequest / MethodEntry / MethodExit / ExceptionEvent を、Python 版と同じトレース形式
  (line / call / return / exception、frames、heap)に変換して標準出力に JSON で返す。
- int などのプリミティブはインライン値、配列・オブジェクト・String はヒープ参照として表現する。
- 差分計算(pev/core/diff.py)と画面表示は共通部品をそのまま利用できる。
"""

from ..base import LanguageAdapter, empty_trace


class JavaAdapter(LanguageAdapter):
    id = "java"
    name = "Java"
    available = False
    note = "今後対応予定です(トレース形式とアダプターの枠組みは用意済み)。"
    file_extension = ".java"

    def run(self, code, stdin, limits):
        return empty_trace(self.id, code, "unsupported",
                           {"type": "Unsupported", "message": "Java の実行可視化は今後対応予定です。", "line": None})
