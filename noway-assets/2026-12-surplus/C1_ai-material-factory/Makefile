SHELL := /bin/bash
PY ?= python3
DATE ?= $(shell date +%Y%m%d)
VD := deliverables/violation_demo

.PHONY: all test sample violations

# テスト(ログ保存) -> サンプル原稿のビルド -> 違反サンプルの検査・修正
all: test sample violations

test:
	mkdir -p logs
	set -o pipefail; $(PY) -m pytest -v -p no:cacheprovider tests 2>&1 | tee logs/$(DATE)_C1_テストログ.txt

sample:
	$(PY) factory.py build samples/git_basics.md --out deliverables/sample_git_basics --date $(DATE)

violations:
	mkdir -p $(VD)
	$(PY) tests/fixtures/make_violations.py $(VD)/$(DATE)_C1_違反サンプル.pptx
	$(PY) factory.py audit $(VD)/$(DATE)_C1_違反サンプル.pptx --fix $(VD)/$(DATE)_C1_違反サンプル_修正後.pptx \
		--render $(VD)/render --md $(VD)/$(DATE)_C1_違反サンプル_検査レポート.md --json $(VD)/$(DATE)_C1_違反サンプル_検査レポート.json
