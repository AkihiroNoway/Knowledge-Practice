"""NoWay標準スライド/Word規約の定数(単一の正本)。"""

# 色(RGB 16進、#なし)
NAVY = "17365D"      # 主色・タイトル
BODY = "404040"      # 本文
BLACK = "000000"
ACCENT = "0070C0"    # アクセント(原則1色)
SUBBG = "F2F2F2"     # 補助背景
RULE = "D9D9D9"      # 罫線
WHITE = "FFFFFF"

FONT_JA = "Meiryo UI"        # 日本語・英数字
FONT_CODE = "Cascadia Code"  # コード
ALLOWED_FONTS = {FONT_JA, FONT_CODE}

# スライド寸法(16:9、13.333in x 7.5in)
EMU_PER_IN = 914400
EMU_PER_PT = 12700
SLIDE_W = 12192000
SLIDE_H = 6858000
MARGIN_X = int(SLIDE_W * 0.045)   # 左右余白4.5%
GAP = 8 * EMU_PER_PT              # 要素間隔8pt

# 文字サイズ(pt)
SIZE_COVER_TITLE = 36
SIZE_COVER_SUB = 22
SIZE_CHAPTER = 32
SIZE_TITLE = 28
SIZE_KEY = 24
SIZE_BODY_MAX = 22
SIZE_BODY_MIN = 18
SIZE_TABLE = 16
SIZE_TABLE_MIN = 14
SIZE_DIAGRAM = 18
SIZE_DIAGRAM_LABEL = 14
SIZE_CODE = 16
SIZE_CODE_MIN = 14
SIZE_FOOT = 11   # 出典・頁番号

# 縦方向のレイアウト(EMU)
TITLE_TOP = int(0.35 * EMU_PER_IN)
TITLE_H = int(0.85 * EMU_PER_IN)
RULE_Y = TITLE_TOP + TITLE_H + int(0.05 * EMU_PER_IN)
KEY_TOP = RULE_Y + int(0.12 * EMU_PER_IN)
KEY_H = int(0.65 * EMU_PER_IN)
FOOT_TOP = SLIDE_H - int(0.45 * EMU_PER_IN)
FOOT_H = int(0.3 * EMU_PER_IN)
BODY_BOTTOM = FOOT_TOP - int(0.08 * EMU_PER_IN)

# Word
DOCX_BODY_PT = 10.5
DOCX_CODE_PT = 9.5
DOCX_H1_PT = 18
DOCX_H2_PT = 14
DOCX_H3_PT = 12
DOCX_EXERCISE_GAP_PT = 18   # 練習問題・解説どうしの間隔(1行以上)
