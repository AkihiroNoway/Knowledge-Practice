"""検査パラメータ(しきい値)の定義と読み込み。

すべてのしきい値は JSON で上書きできる。値の意味と既定値の根拠は docs/検査仕様.md を参照。
"""
from __future__ import annotations

import json
import os
from dataclasses import asdict, dataclass, fields
from pathlib import Path


@dataclass
class Config:
    # --- 描画 ---
    render_dpi: int = 150            # 解析・OCR用に1回だけ描画する解像度
    analysis_dpi: int = 100          # 画像特徴(白紙・余白・傾き等)を計算する解像度
    preview_long_px: int = 1100      # 拡大表示用画像の長辺
    thumb_px: int = 200              # サムネイルの幅

    # --- ページサイズ・向き ---
    size_tolerance_mm: float = 3.0   # 多数派サイズとの差がこれを超えたら不統一

    # --- 白紙 ---
    blank_ink_ratio: float = 0.0015  # 文字・図の画素比率がこれ未満なら白紙
    blank_max_chars: int = 5         # テキスト層の文字数がこれ以下なら白紙候補
    blank_run_review: int = 3        # 連続白紙がこの枚数以上なら要確認

    # --- 重複・類似 ---
    prefilter_hamming: int = 60      # 256bit dHash の候補抽出しきい値
    dup_text_sim: float = 0.92       # テキスト3-gram Jaccard がこれ以上なら重複
    similar_text_sim: float = 0.60   # これ以上なら類似(要確認)
    dup_image_corr: float = 0.95     # 画像相関がこれ以上なら重複(テキストがない場合)
    similar_image_corr: float = 0.90
    min_text_for_sim: int = 40       # テキスト比較に必要な最小文字数

    # --- OCR ---
    low_ocr_ratio: float = 0.25      # 本文ページ中央値に対する比率がこれ未満なら極端に少ない
    low_ocr_min_chars: int = 30
    tesseract_cmd: str = "tesseract"
    pagenum_ocr: bool = True         # テキスト層に頁番号がない場合に Tesseract で帯領域を読む
    pagenum_band_ratio: float = 0.10 # 上下何割を頁番号領域とみなすか
    pagenum_min_conf: float = 55.0
    orient_check: bool = True        # 疑わしいページを 0/90/180/270° で OCR し、認識スコアで天地・向きを判定
    orient_check_max: int = 80       # 向き判定を行う最大ページ数
    orient_lang: str = "jpn"         # 向き判定に使う Tesseract 言語(未導入なら eng)
    orient_confirm_ratio: float = 2.5  # 最良角度のスコアが基準角度のこの倍以上で確定
    orient_review_ratio: float = 1.5

    # --- 解像度 ---
    min_dpi: int = 300               # 要件解像度。未満は確定不備
    dpi_variation_ratio: float = 0.8 # 中央値のこの割合未満は要確認

    # --- 傾き ---
    skew_review_deg: float = 0.7
    skew_confirm_deg: float = 2.0
    skew_search_deg: float = 6.0

    # --- 余白・黒領域 ---
    edge_margin_ratio: float = 0.012 # 内容が端からこの比率以内なら文字切れ疑い
    margin_deviation: float = 0.08   # 同じ奇偶ページの中央値から余白がこれ以上ずれたら要確認
    black_area_ratio: float = 0.02   # 黒い塊の面積比
    black_solidity: float = 0.55

    # --- ノンブル解析 ---
    anchor_min_run: int = 3          # 連続性の根拠とする最小連続ページ数
    roman_frontmatter: bool = True

    # --- 実行 ---
    workers: int = 0                 # 0 なら CPU 数

    def resolved_workers(self) -> int:
        return self.workers if self.workers > 0 else max(1, (os.cpu_count() or 2))

    def to_dict(self) -> dict:
        return asdict(self)

    @classmethod
    def load(cls, path: str | os.PathLike | None = None, **overrides) -> "Config":
        cfg = cls()
        if path:
            data = json.loads(Path(path).read_text(encoding="utf-8"))
            cfg = cfg.update(data)
        env_cmd = os.environ.get("BSQI_TESSERACT")
        if env_cmd:
            cfg.tesseract_cmd = env_cmd
        return cfg.update({k: v for k, v in overrides.items() if v is not None})

    def update(self, data: dict) -> "Config":
        valid = {f.name: f.type for f in fields(self)}
        for k, v in data.items():
            if k not in valid:
                raise ValueError(f"未知の設定項目: {k}")
            setattr(self, k, v)
        return self
