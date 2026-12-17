/* 自動生成:samples/sample-userdata.json と同内容(file:// でも読み込めるようスクリプト化)。scripts/build-sample.js で再生成 */
(function (g) { (g.SES || (g.SES = {})).sampleUserData = {
  "schema": "ses-userdata",
  "version": 1,
  "dataKind": "sample",
  "app": "Science & Engineering Simulator",
  "description": "サンプルデータ(学習用の例)。インポートすると条件セットに「サンプル」と表示され、利用者が保存したデータと区別されます。",
  "settings": {
    "theme": "auto",
    "autoRun": true,
    "animSpeed": 1
  },
  "presets": [
    {
      "id": "sample-sho-1",
      "expId": "sho",
      "name": "長周期の重い質量(m=10 kg)",
      "params": {
        "m": 10,
        "k": 10,
        "x0": 0.2,
        "v0": 0,
        "method": "rk4",
        "dt": 0.02,
        "tEnd": 60
      },
      "note": "周期が√10倍になることを確認する例"
    },
    {
      "id": "sample-damped-1",
      "expId": "damped",
      "name": "計測器向け ζ≈0.7",
      "params": {
        "m": 1,
        "c": 4.427,
        "k": 10,
        "x0": 0.1,
        "v0": 0,
        "method": "rk4",
        "dt": 0.005,
        "tEnd": 5
      },
      "note": "オーバーシュートと応答速度のバランス"
    },
    {
      "id": "sample-qc-1",
      "expId": "quartercar",
      "name": "スポーツ車寄り(硬いばね・強い減衰)",
      "params": {
        "ms": 280,
        "mu": 35,
        "ks": 35000,
        "cs": 3000,
        "kt": 220000,
        "input": "step",
        "h": 0.03,
        "method": "rk4",
        "dt": 0.001,
        "tEnd": 3
      },
      "note": "乗用車標準と比較する例"
    }
  ],
  "notes": {
    "sho": "【サンプルメモ】m を4倍にすると周期は2倍(T∝√m)。数値実験でも確認できた。"
  }
}; })(typeof globalThis !== 'undefined' ? globalThis : this);
