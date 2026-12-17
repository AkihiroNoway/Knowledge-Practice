"""問題文の文字数を確認する簡易スクリプト(サンプル)。"""
import sys

LIMIT = 300  # 1問あたりの推奨上限文字数(投影時の可読性を考慮)


def main(path):
    with open(path, encoding="utf-8") as f:
        for no, line in enumerate(f, 1):
            if len(line.rstrip()) > LIMIT:
                print(f"{no}行目: {len(line.rstrip())}文字(上限{LIMIT})")


if __name__ == "__main__":
    main(sys.argv[1])
