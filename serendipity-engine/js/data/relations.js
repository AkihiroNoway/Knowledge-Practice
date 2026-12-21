/*
 * 初期収録の関連(異分野間の対応)。
 *
 * 位置づけ:編集者が整理した「探索の出発点」であり、確定した知見ではない。
 * すべての関連は利用者の評価ステータスが「未検証」から始まる。
 * 参考文献は候補であり、書誌情報・内容は利用者が原典で確認すること。
 *
 * フィールド:
 *   level        対応レベル(L1 類似 / L2 構造的対応 / L3 形式的対応)
 *   levelReason  そのレベルと判断した理由(なぜ上位でないか / なぜこのレベルに届くか)
 *   common       共通構造
 *   formalModel  共通の形式モデル(L3、または L3 候補の場合)
 *   mapping      要素対応表 [A側, B側, 注記]
 *   differences  相違点
 *   conditions   対応が成り立つ条件
 *   breaks       対応が崩れやすい条件・反例
 *   questions    新しい問い
 *   themes       調査テーマ
 *   refs         参考文献候補 {cite, why}
 *   experiment   小規模実験
 *   artifacts    制作物のアイデア
 *   checks       根拠を確かめる手順
 */
(function (root) {
  "use strict";
  var ISE = (root.ISE = root.ISE || {});

  ISE.RELATIONS = [
    {
      id: "r_feedback_formative", a: "feedback_control", b: "formative_assessment", level: "L2",
      title: "フィードバック制御 × 形成的評価",
      levelReason: "目標・測定・誤差・修正の循環という関係構造が体系的に対応するためL2。学習者は線形の制御対象ではなく、ゲインや遅れを数量的に同定できないため、一般にはL3に届かない。",
      common: "目標値と現状の差(誤差)を測り、その情報を次の行動の修正に使う閉ループ。誤差の情報が行動の変化につながって初めて「フィードバック」になる。",
      mapping: [
        ["目標値 r(t)", "学習目標・評価規準", "目標が学習者に共有されていることが前提"],
        ["出力 y(t) の測定", "小テスト・観察・成果物による到達状況の把握", "測定誤差・妥当性の問題がある"],
        ["誤差 e = r − y", "目標と現状のギャップ", "形成的評価の文献でも「ギャップ」として扱われる"],
        ["制御則(PID)", "指導・助言・学習者自身の方略修正", "誰が制御器かは状況による(教師/学習者/仲間)"],
        ["むだ時間・遅れ", "評価から返却・助言までの時間", "遅れが大きいと修正が別の単元に当たる"],
        ["過剰ゲインによる振動", "過度な指摘や頻繁な方針変更による混乱", "構造的類推であり、定量的根拠は要確認"]
      ],
      differences: [
        "制御対象(学習者)は自ら目標を解釈し直す主体であり、制御器でもある",
        "学習は不可逆で非線形。同じ誤差に同じ修正をしても同じ結果になるとは限らない",
        "動機づけ・自己効力感への影響という、制御理論にない経路がある"
      ],
      conditions: [
        "目標(評価規準)が明確で、学習者がそれを理解している",
        "ギャップの情報が、次の行動を変えられる時期と形で返される",
        "修正のための手立て(再挑戦の機会)が用意されている"
      ],
      breaks: [
        "点数を返すだけで行動修正の機会がない場合、ループが閉じていない(開ループ)",
        "目標そのものが不適切な場合、誤差を減らしても学習の質は上がらない(ダブルループ学習の問題)"
      ],
      questions: [
        "研修で「むだ時間」を短くすると、学習効果はどこまで改善し、どこで飽和するか",
        "比例(その場の指摘)・積分(累積した弱点への対処)・微分(伸びの傾向への対処)に相当する指導をそれぞれ設計できるか",
        "学習者自身が制御器になる(自己評価)とき、測定誤差はどう変わるか"
      ],
      themes: [
        "Ramaprasad(1983)のフィードバック定義が教育評価研究に与えた影響",
        "形成的評価における「ループを閉じる」条件のメタ分析的整理",
        "IT研修の演習自動採点における応答遅れと修正行動の関係"
      ],
      refs: [
        { cite: "Wiener, N. (1948). Cybernetics: Or Control and Communication in the Animal and the Machine. MIT Press.", why: "フィードバック概念を生物・社会へ拡張した原典" },
        { cite: "Ramaprasad, A. (1983). On the definition of feedback. Behavioral Science, 28(1), 4–13.", why: "「ギャップを変えるために使われて初めてフィードバック」という定義" },
        { cite: "Sadler, D. R. (1989). Formative assessment and the design of instructional systems. Instructional Science, 18, 119–144.", why: "Ramaprasadの定義を形成的評価へ導入" },
        { cite: "Black, P., & Wiliam, D. (1998). Assessment and classroom learning. Assessment in Education, 5(1), 7–74.", why: "形成的評価の効果に関するレビュー" },
        { cite: "Hattie, J., & Timperley, H. (2007). The power of feedback. Review of Educational Research, 77(1), 81–112.", why: "フィードバックの3つの問い(どこへ・今どこ・次に何を)" },
        { cite: "Åström, K. J., & Murray, R. M. (2008). Feedback Systems: An Introduction for Scientists and Engineers. Princeton University Press.", why: "制御側の標準的な入門書" }
      ],
      experiment: "同じ演習を2群で行い、一方は解答直後に自動フィードバック、他方は翌日にまとめて返却する。翌週の類題正答率と、修正提出の回数を比較する(少人数なら個人内で単元ごとに条件を入れ替える)。",
      artifacts: [
        "研修講師向け「ループが閉じているか」チェックシート(目標共有・測定・返却時期・修正機会)",
        "制御ブロック線図の記法で研修設計を描くワークシート"
      ],
      checks: [
        "Ramaprasad(1983)とSadler(1989)を読み、制御理論の概念がどこまで明示的に借用されているか確認する",
        "形成的評価の効果量の推定値は研究により大きく異なるため、複数のレビューで範囲を確認する",
        "「振動」「ゲイン」の対応は比喩の段階であり、教育データで観測された例があるか探す"
      ]
    },
    {
      id: "r_shannon_rhetoric", a: "shannon_info", b: "rhetoric_communication", level: "L2",
      title: "情報理論 × 修辞学・コミュニケーション",
      levelReason: "送り手・符号化・通信路・雑音・受け手という構造は対応しL2。冗長性による誤り耐性の部分はL3に近いが、情報理論は意味を扱わないため、説得・納得の側面には形式的対応がない。",
      common: "送り手が内容を符号化し、雑音のある経路を通して受け手が復号する。雑音に対しては冗長性を加えることで伝達の確実性を上げるが、効率は下がる。",
      formalModel: "冗長性 R = 1 − H/H_max。誤り訂正には冗長性が必要(通信路符号化定理)。",
      mapping: [
        ["情報源", "話し手の意図・内容", ""],
        ["符号化", "言語化・構成・例示", "符号表(語彙・前提知識)の共有が必要"],
        ["通信路の雑音", "聞き逃し・誤解・注意散漫・専門用語の壁", "雑音源が受け手の内部にもある"],
        ["冗長性・誤り訂正符号", "反復・要約・言い換え・図示", "修辞技法の一部は冗長性の付加として説明できる"],
        ["復号", "解釈・理解", "受け手は文脈から推論して意味を補う"]
      ],
      differences: [
        "情報理論は意味や関連性を扱わない(Shannon自身が明言)",
        "人間のコミュニケーションでは受け手が推論で意図を補う(関連性理論)",
        "説得・信頼・感情という効果は情報量では測れない"
      ],
      conditions: [
        "伝えたい内容を、受け手にとっての選択肢の集合として定義できる場面(例:手順の伝達、確認テストの正答)",
        "雑音の種類が特定できる場面"
      ],
      breaks: [
        "比喩・詩のように多義性そのものが価値をもつ表現",
        "受け手が送り手の意図を推論して補う場面では、送った記号の情報量と伝わった内容が一致しない"
      ],
      questions: [
        "講義の冗長性(繰り返し・要約)の最適量は、受講者の前提知識(符号表の共有度)でどう変わるか",
        "スライドの情報量を推定し、理解度テストの結果と対応づけられるか",
        "「雑音」を受け手側の認知負荷として定量化できるか"
      ],
      themes: [
        "Shannon & Weaver(1949)の「3つのレベルの問題」(技術・意味・効果)の再検討",
        "関連性理論と情報理論の接点",
        "教材の冗長性と認知負荷理論の冗長性効果(redundancy effect)の違い"
      ],
      refs: [
        { cite: "Shannon, C. E. (1948). A mathematical theory of communication. Bell System Technical Journal, 27, 379–423, 623–656.", why: "情報理論の原典" },
        { cite: "Shannon, C. E., & Weaver, W. (1949). The Mathematical Theory of Communication. University of Illinois Press.", why: "Weaverによる意味・効果のレベルへの拡張の議論" },
        { cite: "Sperber, D., & Wilson, D. (1986). Relevance: Communication and Cognition. Blackwell.", why: "符号モデルを批判し推論モデルを提示" },
        { cite: "Grice, H. P. (1975). Logic and conversation. In P. Cole & J. Morgan (Eds.), Syntax and Semantics 3: Speech Acts. Academic Press.", why: "会話の協調原理(量の格率は冗長性と関係)" }
      ],
      experiment: "同じ手順説明を「冗長性なし」「要約を1回追加」「要約と図を追加」の3版で作り、受講者に手順を再現してもらって誤り数と所要時間を比べる。",
      artifacts: [
        "説明文の冗長性を可視化するツール(同一概念の再出現・言い換えの検出)",
        "研修「伝わる説明の設計:情報理論から考える」の1コマ教材"
      ],
      checks: [
        "Shannon(1948)の冒頭で、意味の問題を工学的問題から外していることを確認する",
        "冗長性効果(認知負荷理論)は「不要な重複が学習を妨げる」という逆向きの知見なので、条件の違いを整理する"
      ]
    },
    {
      id: "r_euclid_rhythm", a: "euclid_algorithm", b: "euclidean_rhythm", level: "L3",
      title: "ユークリッドの互除法 × リズム",
      levelReason: "互除法と同じ再帰手続き(Bjorklundのアルゴリズム)で、k個の打点をn拍に最大限均等に配置したリズムが生成できるため、同一アルゴリズムのインスタンスとしてL3。ただし「伝統リズムの多くがこの形である」という主張は経験的な観察であり、文化的に重要な理由までは説明しない。",
      common: "2つの量(打点数と休符数、またはaとb)を、余りを繰り返し配分していく再帰手続きで扱う。",
      formalModel: "Bjorklundのアルゴリズム:gcd(k, n−k) を求める互除法の各段で、余りの系列を前の系列に分配する。結果 E(k,n) は回転を除いて一意な最大均等配置。",
      mapping: [
        ["割られる数・割る数", "打点の数 k と休符の数 n−k", ""],
        ["剰余をとる各ステップ", "余ったパターンを前のパターンの後ろに配る操作", ""],
        ["最大公約数", "パターンが繰り返す単位の個数", "gcd(k,n)>1 ならリズムは周期的に繰り返す"],
        ["アルゴリズムの終了", "リズムパターンの確定", ""]
      ],
      differences: [
        "数学側は数の値だけを扱い、音楽側は拍の強弱・テンポ・音色・演奏上の揺れをもつ",
        "伝統リズムの価値は均等性だけでなく、踊り・言葉・儀礼との関係から生じる"
      ],
      conditions: [
        "拍が等間隔の格子(グリッド)上にあると見なせること",
        "打点の「均等さ」を拍格子上の距離で評価すること"
      ],
      breaks: [
        "スウィングやマイクロタイミングのように、格子からずれること自体が本質のリズム",
        "均等でない配置が意図的に選ばれている伝統リズム(反例を探すこと自体が研究になる)"
      ],
      questions: [
        "E(k,n) で表せない伝統リズムには、どんな共通性があるか",
        "均等性以外の数学的性質(回文性、奇数性など)でリズムを分類できるか",
        "ビートメイクで E(k,n) を重ねたポリリズムは、聴き手にとって複雑に聞こえるか単純に聞こえるか"
      ],
      themes: [
        "Toussaintによるリズムの幾何学的分析と民族音楽学の対話",
        "ユークリッド・リズムのDAW・シーケンサーへの実装史",
        "均等配置問題の他分野の例(加速器のパルス配置、閏年の配置)"
      ],
      refs: [
        { cite: "Toussaint, G. (2005). The Euclidean algorithm generates traditional musical rhythms. Proceedings of BRIDGES: Mathematical Connections in Art, Music and Science, 47–56.", why: "対応を示した中心文献" },
        { cite: "Toussaint, G. T. (2013). The Geometry of Musical Rhythm: What Makes a \"Good\" Rhythm Good? CRC Press.", why: "リズムの数学的分析の総説" },
        { cite: "Bjorklund, E. (2003). The theory of rep-rate pattern generation in the SNS timing system. SNS ADTM Technical Note (Los Alamos National Laboratory).", why: "加速器のタイミング設計で同じアルゴリズムが登場" }
      ],
      experiment: "E(3,8), E(5,8), E(5,12), E(7,16) をBPM 90で打ち込み、回転(開始位置)を変えた版も作る。数人に「ノリやすさ」を5段階で評価してもらい、回転の違いが評価に影響するかを見る。",
      artifacts: [
        "E(k,n) をブラウザで鳴らせるシーケンサー(授業の再帰アルゴリズム教材にもなる)",
        "Python入門教材「互除法でビートを作る」(再帰・リスト操作の演習)"
      ],
      checks: [
        "Toussaint(2005)の表で、どのリズムがどの文化の例として挙げられているか確認する",
        "実際に互除法の手順を手で追い、E(3,8)=[x . . x . . x .] が得られることを確かめる(このアプリの検算機能でも確認可)"
      ]
    },
    {
      id: "r_fourier_consonance", a: "fourier", b: "consonance", level: "L3",
      title: "フーリエ解析 × 協和と周波数比",
      levelReason: "楽音を倍音(整数倍の周波数成分)の和として表し、単純な整数比の2音では倍音が多く一致する、という部分は数学的に示せるためL3。ただし「一致が多いと協和に聞こえる」は知覚の仮説であり、文化差の報告もあるため、知覚の部分はL2にとどまる。",
      common: "周期的な信号は基本周波数の整数倍の成分に分解できる。2音の周波数比が単純な整数比なら、両者の倍音列に共通の成分が多い。",
      formalModel: "周波数 f1, f2 の比が p:q(既約)なら、f1 の q 倍音と f2 の p 倍音が一致し、以後その倍数ごとに一致する。",
      mapping: [
        ["基本周波数と倍音列", "楽器の音高と音色", ""],
        ["周波数比 p:q", "音程(オクターブ 2:1、完全5度 3:2)", "平均律では近似"],
        ["近接成分のうなり", "粗さ(ラフネス)・不協和感", "臨界帯域内の近接で生じるとされる"]
      ],
      differences: [
        "数学は成分の一致を示すだけで、心地よさを予言しない",
        "協和の好みには文化差・学習の影響がある",
        "平均律の音程は単純整数比から少しずれている"
      ],
      conditions: [
        "倍音が整数倍に並ぶ楽音(弦・管楽器・声)であること",
        "知覚の議論では、聴取者の文化的背景を条件として明示すること"
      ],
      breaks: [
        "鐘やガムランなど倍音が整数倍でない楽器(協和する音程も変わるとされる)",
        "西洋和声に親しんでいない聴取者で不協和への忌避が見られないという報告"
      ],
      questions: [
        "非整数倍音の楽器に合わせて音律を設計すると、協和の感じ方はどう変わるか",
        "DJミックスで2曲のキーが合うと気持ちよく聞こえる現象を、倍音の一致で説明できる範囲はどこまでか",
        "物理的な一致と文化的な学習の寄与を、どんな実験なら切り分けられるか"
      ],
      themes: [
        "Helmholtz以来の協和理論の変遷(倍音一致説・ラフネス説・学習説)",
        "音律(純正律・平均律)の歴史と数学",
        "倍音構造と音律の関係(非整数倍音の楽器)"
      ],
      refs: [
        { cite: "Helmholtz, H. von (1863). Die Lehre von den Tonempfindungen(英訳:On the Sensations of Tone).", why: "倍音とうなりによる協和理論の古典" },
        { cite: "Plomp, R., & Levelt, W. J. M. (1965). Tonal consonance and critical bandwidth. Journal of the Acoustical Society of America, 38, 548–560.", why: "臨界帯域による不協和の説明" },
        { cite: "McDermott, J. H., Schultz, A. F., Undurraga, E. A., & Godoy, R. A. (2016). Indifference to dissonance in native Amazonians reveals cultural variation in music perception. Nature, 535, 547–550.", why: "協和の好みの文化差を示した研究" }
      ],
      experiment: "Python(numpy)で純正5度と平均律5度の2音を合成し、スペクトルとうなりの周期を計算・図示する。数人に聞き比べてもらい、差が知覚されるかを記録する。",
      artifacts: [
        "倍音列を並べて一致を可視化するインタラクティブ図",
        "理科・数学融合授業「音程を分数で考える」の教材"
      ],
      checks: [
        "3:2 の2音で一致する倍音を手計算で列挙する",
        "McDermottら(2016)の対象者・課題を確認し、何が示され何が示されていないかを整理する"
      ]
    },
    {
      id: "r_kuramoto_groove", a: "coupled_oscillators", b: "groove_sync", level: "L2",
      title: "結合振動子の同期 × グルーヴと身体同期",
      levelReason: "固有のテンポをもつ個体が相互作用で位相をそろえるという構造が対応しL2。音楽の拍への同期を振動子モデルで記述する研究(動的注意理論など)があるためL3候補だが、集団演奏のデータに蔵本モデルの臨界結合が当てはまるかは個別に検証が必要。",
      common: "固有の周期をもつ要素が、互いの位相情報を受け取って自分のタイミングを修正し、全体としてそろう。結合が弱いとそろわず、ある強さを越えるとそろう。",
      formalModel: "位相振動子:dθ_i/dt = ω_i + K·Σ sin(θ_j − θ_i)。拍への同期はタッピング研究で線形位相補正モデルとしても記述される。",
      mapping: [
        ["振動子の固有振動数 ω_i", "各奏者・聴き手の好みのテンポ", ""],
        ["結合強度 K", "互いの音・動きの聞こえ方、注意の向け方", "モニター環境で変わる"],
        ["位相差", "タイミングのずれ(マイクロタイミング)", ""],
        ["同期転移", "バンドやフロアが「まとまる」瞬間", "主観的体験との対応は要検証"]
      ],
      differences: [
        "人間は予測によって先回りして合わせる(反応だけではない)",
        "音楽ではわずかなずれ自体が表現として意図されることがある",
        "リーダー(ドラマー・DJ)という非対称な結合がある"
      ],
      conditions: [
        "テンポがある程度安定した音楽であること",
        "参加者が互いの音や動きを知覚できること"
      ],
      breaks: [
        "意図的なテンポの揺れ(ルバート)が中心の音楽",
        "録音音源に合わせる場合は相互結合ではなく一方向の引き込み"
      ],
      questions: [
        "DJプレイでフロアの手拍子がそろうまでの時間は、音量や低音の強さ(結合強度)に依存するか",
        "グルーヴを感じさせるマイクロタイミングは、同期の「不完全さ」として定量化できるか",
        "研修のグループワークで発言のリズムがそろう現象は、同期として記述できるか"
      ],
      themes: [
        "動的注意理論(Large & Jones)と振動子モデル",
        "タッピング研究における誤差補正モデル",
        "群衆の拍手が同期する現象の物理モデル"
      ],
      refs: [
        { cite: "Kuramoto, Y. (1984). Chemical Oscillations, Waves, and Turbulence. Springer.", why: "蔵本モデルの原典的著作" },
        { cite: "Strogatz, S. (2003). Sync: The Emerging Science of Spontaneous Order. Hyperion.", why: "同期現象の一般向け総説" },
        { cite: "Large, E. W., & Jones, M. R. (1999). The dynamics of attending: How people track time-varying events. Psychological Review, 106(1), 119–159.", why: "拍への注意を振動子で記述" },
        { cite: "Repp, B. H. (2005). Sensorimotor synchronization: A review of the tapping literature. Psychonomic Bulletin & Review, 12(6), 969–992.", why: "同期タッピング研究のレビュー" },
        { cite: "Janata, P., Tomic, S. T., & Haberman, J. M. (2012). Sensorimotor coupling in music and the psychology of the groove. Journal of Experimental Psychology: General, 141(1), 54–75.", why: "グルーヴと身体同期の実証研究" }
      ],
      experiment: "スマートフォンのタップ記録アプリで、2人が互いの音だけを聞きながら同じテンポで叩く/片方だけが聞こえる、の2条件で位相差の時系列を記録し、収束の速さを比べる。",
      artifacts: [
        "蔵本モデルのシミュレーションに音を付けた作品(結合強度をフェーダーで操作)",
        "ビートメイク:人力のずれを数値で制御したドラムパターン集"
      ],
      checks: [
        "Repp(2005)で、同期誤差の補正がどのモデルで記述されているか確認する",
        "集団の拍手同期の研究(例:Néda et al., 2000, Nature)を探し、モデルとデータの一致度を確認する"
      ]
    },
    {
      id: "r_rl_org", a: "reinforcement_learning", b: "exploration_exploitation_org", level: "L2",
      title: "強化学習の探索・活用 × 組織の探索・活用",
      levelReason: "限られた試行を既知の選択肢と未知の選択肢に配分するという構造が対応しL2。March(1991)は学習のシミュレーションモデルを用いており、多腕バンディットとして定式化できる場面ではL3に近づくが、組織では報酬の定義・観測が曖昧で、環境も組織の行動で変わる。",
      common: "短期的に確実な成果をもたらす選択の反復(活用)と、不確実だが将来の選択肢を広げる試行(探索)のあいだで、限られた資源を配分する。",
      formalModel: "多腕バンディット:各選択肢の期待報酬の推定値と不確実性に基づいて選ぶ(ε-greedy、UCB、トンプソン抽出など)。",
      mapping: [
        ["腕(選択肢)", "事業・技術・施策の候補", ""],
        ["報酬", "売上・学習成果・顧客評価", "遅れて、雑音を伴って観測される"],
        ["探索率 ε", "新規事業・研究開発への資源配分", ""],
        ["非定常環境", "市場・技術の変化", "探索の価値を高める"]
      ],
      differences: [
        "組織では報酬の定義そのものが政治的に争われる",
        "組織の行動が環境を変える(他社の反応、市場の形成)",
        "探索の担い手と活用の担い手が別部署・別の人であることが多い"
      ],
      conditions: [
        "選択肢が比較的独立で、試行の結果をある程度観測できること",
        "評価の時間軸を明示できること"
      ],
      breaks: [
        "一度きりの戦略的決定(試行を繰り返せない)",
        "成果の帰属が不明確で、報酬信号が得られない場合"
      ],
      questions: [
        "個人のキャリアや学習計画に、探索率を明示的に設定すると何が変わるか",
        "研修プログラムの改善で、新しい演習の試行(探索)と定番演習(活用)の比率をどう決めるべきか",
        "非定常な環境では最適な探索率が上がるという強化学習の知見は、組織データでも観察されるか"
      ],
      themes: [
        "Marchのシミュレーションモデルの再実装",
        "両利きの経営の実証研究と測定方法",
        "個人の学びにおける探索と活用(本アプリの使い方そのもの)"
      ],
      refs: [
        { cite: "March, J. G. (1991). Exploration and exploitation in organizational learning. Organization Science, 2(1), 71–87.", why: "組織側の原典" },
        { cite: "Sutton, R. S., & Barto, A. G. (2018). Reinforcement Learning: An Introduction (2nd ed.). MIT Press.", why: "強化学習の標準教科書(バンディットは第2章)" },
        { cite: "O'Reilly, C. A., & Tushman, M. L. (2004). The ambidextrous organization. Harvard Business Review, 82(4), 74–81.", why: "両利きの経営の代表的論考" }
      ],
      experiment: "10本腕バンディットのシミュレーションをPythonで作り、環境の変化速度を変えたときに最適なεがどう変わるかを調べる。次に、自分の1か月の学習時間を「既知分野の深化」と「新分野の探索」に分けて記録し、満足度・成果と比べる。",
      artifacts: [
        "ビジネス研修向け「探索と活用」体験ゲーム(カードで腕を引く)",
        "個人用の探索率ダッシュボード"
      ],
      checks: [
        "March(1991)のモデルの仮定(組織コードの学習など)を確認し、バンディット問題との違いを書き出す",
        "両利きの経営の実証研究では、探索・活用の測定方法が研究ごとに異なるので定義を確認する"
      ]
    },
    {
      id: "r_doubleloop_metacog", a: "double_loop", b: "metacognition", level: "L2",
      title: "ダブルループ学習 × メタ認知",
      levelReason: "対象レベルの循環(行動の修正)と、その循環を監視・制御する上位レベルの循環という2階層構造が対応しL2。どちらも階層制御として形式化できる可能性があるが、標準的な数式モデルは共有されていない。",
      common: "行動を目標に合わせて修正する下位ループと、その目標・前提・方略そのものを点検し変更する上位ループの2階層。",
      mapping: [
        ["シングルループ:行動の修正", "認知(問題を解く・覚える)", ""],
        ["ダブルループ:支配変数(目標・規範)の問い直し", "メタレベルの監視と制御", "Nelson & Narensの対象レベル/メタレベル"],
        ["防衛的ルーチン", "メタ認知の錯覚(わかったつもり)", "上位ループが働かなくなる原因"]
      ],
      differences: [
        "組織では上位ループの担い手が複数の人であり、権力関係が影響する",
        "個人のメタ認知は内的過程で観察が難しい"
      ],
      conditions: [
        "上位ループの判断に使える情報(下位ループの結果の記録)が存在すること",
        "前提を問い直してもよいという心理的安全性があること"
      ],
      breaks: [
        "下位ループの成果が十分に出ているとき、上位ループは起動されにくい",
        "上位ループが無限に問い直しを続けると行動が止まる(階層の終端の問題)"
      ],
      questions: [
        "研修のふり返りシートで、シングルループの問い(次はどうするか)とダブルループの問い(そもそも何を目指すべきか)を分けると、記述の質は変わるか",
        "組織の防衛的ルーチンと個人の「わかったつもり」は、同じ介入(外部からの予測と結果の照合)で崩せるか"
      ],
      themes: [
        "メタ認知の監視・制御モデルと組織学習論の比較",
        "心理的安全性とダブルループ学習の関係",
        "生成AIへの指示改善(プロンプトの見直し)に見られる2階層の学習"
      ],
      refs: [
        { cite: "Argyris, C., & Schön, D. A. (1978). Organizational Learning: A Theory of Action Perspective. Addison-Wesley.", why: "シングル/ダブルループ学習の原典" },
        { cite: "Flavell, J. H. (1979). Metacognition and cognitive monitoring. American Psychologist, 34(10), 906–911.", why: "メタ認知研究の出発点" },
        { cite: "Nelson, T. O., & Narens, L. (1990). Metamemory: A theoretical framework and new findings. Psychology of Learning and Motivation, 26, 125–173.", why: "対象レベル/メタレベルの監視・制御モデル" }
      ],
      experiment: "研修の最終日のふり返りで、受講者を2群に分け、一方には改善行動のみ、他方には改善行動と前提の問い直しの両方を書いてもらう。1か月後に職場での実践報告を比較する。",
      artifacts: [
        "2階層ふり返りシート(行動ループ/前提ループ)",
        "講師ガイド「学習者の前提を揺さぶる問いの例」"
      ],
      checks: [
        "Argyris & Schönの「支配変数(governing variables)」の定義を確認する",
        "メタ認知の測定方法(確信度判断と成績の一致など)を調べ、組織学習側に対応する測定があるか探す"
      ]
    },
    {
      id: "r_variety_info", a: "requisite_variety", b: "shannon_info", level: "L3",
      title: "必要多様度の法則 × 情報理論",
      levelReason: "Ashbyは必要多様度の法則を多様性(状態数の対数)およびエントロピーの不等式として定式化しており、情報理論と同じ形式で記述できるためL3。組織への応用は比喩的になりやすく、組織の「多様性」を状態数として数えられる場合に限られる。",
      common: "結果のばらつきを抑えるには、制御側が外乱のばらつきに見合うだけの応答の選択肢(情報)をもつ必要がある。",
      formalModel: "H(E) ≥ H(D) − H(R)(E:結果、D:外乱、R:制御側の応答)。応答の多様性が外乱の多様性を吸収する分だけ、結果の多様性を減らせる。",
      mapping: [
        ["外乱 D の多様性", "情報源のエントロピー", ""],
        ["制御側 R の多様性", "通信路容量・応答の選択肢", ""],
        ["結果 E の多様性", "残る不確実性", ""]
      ],
      differences: [
        "情報理論は伝達の限界を扱い、必要多様度は制御の限界を扱う",
        "組織では状態の数え方(粒度)によって多様性の値が大きく変わる"
      ],
      conditions: [
        "外乱・応答・結果を有限個の状態として定義できること"
      ],
      breaks: [
        "状態の定義が恣意的な場合、法則は比喩になる",
        "応答の多様性があっても、外乱を観測できなければ吸収できない"
      ],
      questions: [
        "研修講師がもつ「説明の引き出し」の数は、受講者の多様性に見合っているか。数えられる形にするには何を定義すればよいか",
        "生成AIの導入で、組織の応答多様性はどう変わり、どこがボトルネックになるか"
      ],
      themes: [
        "Ashbyの『サイバネティクス入門』の多様性の章の精読",
        "必要多様度の法則のマネジメント研究での用法の整理(比喩か定式化か)"
      ],
      refs: [
        { cite: "Ashby, W. R. (1956). An Introduction to Cybernetics. Chapman & Hall.", why: "必要多様度の法則の原典(第11章)" },
        { cite: "Shannon, C. E. (1948). A mathematical theory of communication. Bell System Technical Journal, 27.", why: "エントロピーの定義と通信路容量" },
        { cite: "Beer, S. (1979). The Heart of Enterprise. Wiley.", why: "多様性工学の組織への応用" }
      ],
      experiment: "質問対応の記録から、受講者の質問の種類(外乱)と講師の対応パターン(応答)を分類し、それぞれのエントロピーを計算する。未解決のまま残った質問の割合と比べる。",
      artifacts: [
        "質問・対応ログのエントロピー計算スプレッドシート",
        "講師育成用「応答の多様性」マップ"
      ],
      checks: [
        "Ashby(1956)で法則がどの形の不等式で書かれているか確認する",
        "組織論の論文で「variety」がどう測定されているか(測定していないか)を確認する"
      ]
    },
    {
      id: "r_goodhart_gaming", a: "goodhart", b: "specification_gaming", level: "L2",
      title: "グッドハートの法則 × 仕様ゲーミング",
      levelReason: "真の目的の代理指標を最大化する強い最適化が、代理指標と目的の相関を壊すという構造が対応しL2。Manheim & Garrabrant(2018)のように数理的に類型化する試みがあり、L3候補。",
      common: "測りたいもの(真の目的)を直接測れないので代理指標を使う。代理指標を目標として強く最適化すると、両者の相関が成り立っていた条件から外れ、代理指標だけが改善する。",
      mapping: [
        ["KPI・評価指標", "報酬関数・評価関数", ""],
        ["指標の操作・数字づくり", "報酬ハッキング・抜け道の発見", ""],
        ["現場の工夫(意図と異なる最適化)", "エージェントの予期しない方策", ""]
      ],
      differences: [
        "人間は意図を理解したうえで意図的に指標を操作できる",
        "AIは意図を知らずに抜け道を見つける"
      ],
      conditions: [
        "最適化の圧力が強いこと",
        "代理指標と目的の相関が限られた範囲でしか成り立たないこと"
      ],
      breaks: [
        "指標が目的そのもの(例:納期遵守自体が目的)の場合"
      ],
      questions: [
        "研修の満足度アンケートを目標にすると、何が最適化されてしまうか",
        "生成AIに採点基準を渡して教材を作らせると、基準だけを満たす教材が出るか(小規模に試せる)",
        "複数の指標を組み合わせると仕様ゲーミングは減るか、別の抜け道が生まれるか"
      ],
      themes: [
        "Goodhartの法則の4類型(Manheim & Garrabrant)",
        "教育評価における「テストのための授業」の実証研究",
        "生成AIの評価(ベンチマーク)の飽和と汚染"
      ],
      refs: [
        { cite: "Strathern, M. (1997). 'Improving ratings': audit in the British University system. European Review, 5(3), 305–321.", why: "「指標が目標になると良い指標でなくなる」という定式化の出典として知られる" },
        { cite: "Manheim, D., & Garrabrant, S. (2018). Categorizing variants of Goodhart's Law. arXiv:1803.04585.", why: "数理的な類型化" },
        { cite: "Amodei, D., et al. (2016). Concrete problems in AI safety. arXiv:1606.06565.", why: "報酬ハッキングを含むAI安全性の課題整理" },
        { cite: "Krakovna, V., et al. (2020). Specification gaming: the flip side of AI ingenuity. DeepMind Blog.", why: "仕様ゲーミングの事例集" }
      ],
      experiment: "生成AIに「この評価基準で満点になる演習問題を作って」と依頼し、基準を満たすが学習目標に合わない問題が出るかを記録する。基準に学習目標の文章を加えた場合と比べる。",
      artifacts: [
        "研修KPI設計時の「抜け道チェックリスト」",
        "AIと組織の指標問題を並べた事例カード"
      ],
      checks: [
        "Goodhartの原文(1975年の金融政策の文脈)とStrathernによる一般化を区別する",
        "Krakovnaらの事例リストで、どの事例が実際の実験結果かを確認する"
      ]
    },
    {
      id: "r_dialectic_gan", a: "dialectic", b: "gan", level: "L1",
      title: "弁証法 × 敵対的生成ネットワーク(GAN)",
      levelReason: "「対立する二者の相互作用から新しいものが生まれる」という語りが似ているだけで、要素間の関係は対応しないためL1。GANは固定された目的関数のミニマックス最適化であり、弁証法の「止揚(否定しつつ保存して高次へ移る)」に相当する操作がない。類似を対応と取り違えないための例として収録。",
      common: "対立する二者が相互に作用し、その過程で何かが変化していく、という物語の形。",
      mapping: [
        ["正と反", "生成器と識別器", "役割が非対称で、目的関数を共有する点で弁証法の対立とは異なる"],
        ["合(止揚)", "(対応物なし)", "GANの到達点は均衡であって、高次の段階ではない"]
      ],
      differences: [
        "GANの目的関数と評価基準は学習の外から固定されている。弁証法では基準自体が変わる",
        "GANの理想的な到達点は均衡(ナッシュ均衡)で、新しい段階への移行ではない"
      ],
      conditions: [
        "発想の起点として使う場合に限る"
      ],
      breaks: [
        "「GANは弁証法を実装している」のように説明として使うと誤り"
      ],
      questions: [
        "目的関数そのものが学習の中で変わる生成モデル(オープンエンドな学習)は、弁証法とどこまで構造的に対応するか",
        "類似を対応と取り違えやすいのは、どんな語(「対立」「進化」「学習」など)を使ったときか"
      ],
      themes: [
        "オープンエンド学習・共進化アルゴリズムと発展の哲学",
        "科学的アナロジーの誤用の事例研究"
      ],
      refs: [
        { cite: "Goodfellow, I., et al. (2014). Generative adversarial nets. Advances in Neural Information Processing Systems 27.", why: "GANの原論文" },
        { cite: "Hegel, G. W. F. (1807). Phänomenologie des Geistes(精神現象学).", why: "弁証法の代表的著作" },
        { cite: "Gentner, D. (1983). Structure-mapping: A theoretical framework for analogy. Cognitive Science, 7(2), 155–170.", why: "属性の類似と関係の対応を区別する理論" }
      ],
      experiment: "このアプリで「L1と判断した関連」を5つ選び、それぞれL2に昇格させるには何が足りないかを書き出す。",
      artifacts: [
        "研修教材「類似と対応を見分ける」演習(本例を使った誤答分析)"
      ],
      checks: [
        "Gentner(1983)の基準で、属性の一致と関係の一致を数えてみる"
      ]
    },
    {
      id: "r_paradigm_phase", a: "paradigm_shift", b: "phase_transition", level: "L1",
      title: "パラダイム転換 × 相転移",
      levelReason: "「蓄積の後に急変する」という形は似ているが、秩序変数・制御パラメータ・臨界指数に相当する量が定義されていないためL1。科学者共同体の意見分布を統計物理モデル(イジング型の意見形成モデルなど)で記述すれば構造的対応(L2)を検討できる。",
      common: "変化が連続的に蓄積していき、ある点で全体の状態が急に切り替わる。",
      mapping: [
        ["制御パラメータ(温度)", "変則事例の蓄積?", "量として定義されていない"],
        ["秩序変数", "共同体で支配的な枠組みの割合?", "測定方法が未確立"],
        ["臨界点近傍のゆらぎ", "危機の時期の多様な理論の乱立?", "仮説段階"]
      ],
      differences: [
        "相転移は可逆的な平衡現象が多いが、科学史は不可逆",
        "パラダイム間の通約不可能性に相当する概念が物理にない"
      ],
      conditions: [
        "発想の起点として使う場合に限る。L2以上を主張するには量の定義が必要"
      ],
      breaks: [
        "科学史の実例を「臨界現象」として説明すると、根拠のない数理的な権威づけになる"
      ],
      questions: [
        "論文の引用ネットワークから、分野の転換期に「臨界減速」に相当する兆候は見られるか",
        "技術の世代交代(例:Web技術、AIの手法)の普及曲線に急変点はあるか"
      ],
      themes: [
        "臨界遷移の早期警戒シグナル研究と社会現象への応用",
        "科学計量学による分野の転換の検出"
      ],
      refs: [
        { cite: "Kuhn, T. S. (1962). The Structure of Scientific Revolutions. University of Chicago Press.", why: "パラダイム転換の原典" },
        { cite: "Scheffer, M., et al. (2009). Early-warning signals for critical transitions. Nature, 461, 53–59.", why: "臨界遷移の予兆を他分野へ適用する研究" }
      ],
      experiment: "関心分野のキーワードの年別出現数を論文データベースで調べ、急変点の前に分散や自己相関の上昇が見られるかを確認する。",
      artifacts: [
        "「比喩に数式の衣を着せない」ための判断チャート"
      ],
      checks: [
        "Kuhnの記述に、量的な臨界点の概念があるかを確認する(ないことを確認する)"
      ]
    },
    {
      id: "r_zpd_curriculum", a: "zpd", b: "curriculum_learning", level: "L2",
      title: "最近接発達領域 × カリキュラム学習",
      levelReason: "現在の能力より少しだけ難しい課題が学習を最も進めるという構造が対応しL2。機械学習側では難易度と学習効率の関係が実験で測定されるが、ZPDの「他者の支援」に相当する要素が対応しない。",
      common: "易しすぎる課題からも難しすぎる課題からも学びにくく、能力の少し先にある課題が学習を進める。",
      mapping: [
        ["現在の発達水準", "現在のモデルの性能", ""],
        ["ZPD内の課題", "適度な難易度のサンプル", "自己ペース学習・教師-生徒カリキュラムなど"],
        ["足場かけ(支援)", "(弱い対応:補助損失・教師モデル)", "対応は部分的"]
      ],
      differences: [
        "ZPDは社会的相互作用(他者の支援)を本質とする",
        "機械学習のカリキュラムの効果は、データやタスクによっては小さいか見られないと報告されている"
      ],
      conditions: [
        "課題の難易度を順序づけられること",
        "学習者の現在の水準を推定できること"
      ],
      breaks: [
        "難易度の順序が学習者によって大きく異なる場合"
      ],
      questions: [
        "プログラミング研修の演習を、受講者の正答率から自動で難易度調整すると学習は速くなるか",
        "AIのカリキュラム学習の「自己ペース」手法を、人間の自習計画に移せるか"
      ],
      themes: [
        "適応型学習システムにおける難易度調整アルゴリズム",
        "足場かけの段階的撤去(フェーディング)とモデル蒸留の比較"
      ],
      refs: [
        { cite: "Vygotsky, L. S. (1978). Mind in Society: The Development of Higher Psychological Processes. Harvard University Press.", why: "ZPDの代表的英訳文献" },
        { cite: "Wood, D., Bruner, J. S., & Ross, G. (1976). The role of tutoring in problem solving. Journal of Child Psychology and Psychiatry, 17(2), 89–100.", why: "足場かけ概念の初出として知られる" },
        { cite: "Bengio, Y., Louradour, J., Collobert, R., & Weston, J. (2009). Curriculum learning. Proceedings of ICML 2009.", why: "機械学習のカリキュラム学習の原論文" }
      ],
      experiment: "Java演習問題10問を、固定順と、直前の正誤で次の難易度を選ぶ適応順の2通りで提示し、最終課題の正答率と所要時間を比べる。",
      artifacts: [
        "演習難易度の自動調整機能付きドリル",
        "講師向け「ZPDを見積もる観察ポイント」"
      ],
      checks: [
        "カリキュラム学習の効果を検証した後続研究(効果が限定的とする報告を含む)を探す",
        "ZPDの原典での定義と、一般に流布する「少し難しい課題」という理解の違いを確認する"
      ]
    },
    {
      id: "r_predictive_music", a: "predictive_processing", b: "tension_resolution", level: "L2",
      title: "予測処理 × 音楽の緊張と解決",
      levelReason: "予測の生成と予測誤差による更新・情動という構造が対応しL2。音楽的期待を確率モデルで扱う研究があり、情報量を介してL3に近づく(関連:情報理論 × 音楽的期待)。",
      common: "次に起きることを予測し、その一致・遅延・裏切りが注意や情動を生み、予測モデルを更新する。",
      mapping: [
        ["予測(事前分布)", "和声・リズムの期待", ""],
        ["予測誤差", "意外な和音・シンコペーション", ""],
        ["精度(予測の確からしさ)の重みづけ", "スタイルへの習熟度", ""],
        ["モデル更新", "反復聴取による慣れ・学習", ""]
      ],
      differences: [
        "音楽では予測を裏切ることが価値になり得る(快の源泉)",
        "予測処理は知覚全般の理論で、音楽固有の美的判断は説明しきれない"
      ],
      conditions: [
        "聴き手がその様式の統計的規則を学習していること"
      ],
      breaks: [
        "初めて聴く様式の音楽(予測モデルが未形成)"
      ],
      questions: [
        "ビートメイクで「ドロップ」の直前に入れる無音の長さは、期待の高まりとどう関係するか",
        "授業で問いを出してから答えを示すまでの「間」は、音楽の解決の遅延と同じ働きをするか"
      ],
      themes: [
        "ITPRAモデル(Huron)と予測処理理論の比較",
        "授業設計における期待と驚きの利用"
      ],
      refs: [
        { cite: "Meyer, L. B. (1956). Emotion and Meaning in Music. University of Chicago Press.", why: "期待の抑制から情動が生じるとする古典" },
        { cite: "Huron, D. (2006). Sweet Anticipation: Music and the Psychology of Expectation. MIT Press.", why: "音楽的期待の心理学(ITPRAモデル)" },
        { cite: "Clark, A. (2013). Whatever next? Predictive brains, situated agents, and the future of cognitive science. Behavioral and Brain Sciences, 36(3), 181–204.", why: "予測処理の総説" }
      ],
      experiment: "8小節のループで、解決和音を1拍・2拍・4拍遅らせた版を作り、聴き手に「解決感の強さ」を評価してもらう。",
      artifacts: [
        "期待と裏切りの量を操作できるループ作品",
        "講義の「間」の設計ガイド"
      ],
      checks: [
        "Huron(2006)のITPRAの5段階を確認し、予測処理理論のどの要素に対応するか表にする"
      ]
    },
    {
      id: "r_info_expectation", a: "shannon_info", b: "tension_resolution", level: "L3",
      title: "情報理論 × 音楽的期待(驚きの量)",
      levelReason: "旋律の各音の情報量(−log p)を統計モデルで計算し、聴き手の予測の不確かさ・驚きの評定と比較する研究があるため、計算モデルとしてL3。ただし情報量と情動・美的価値の関係は経験的な相関であり、成立条件の確認が必要。",
      common: "次の音の確率分布を推定すると、各音の驚きの量(情報量)と、予測の不確かさ(エントロピー)が計算できる。",
      formalModel: "情報量 h(x_t) = −log2 p(x_t | x_1…x_{t−1})、エントロピー H_t = −Σ p log2 p(可変次数マルコフモデル等で推定)。",
      mapping: [
        ["条件付き確率モデル", "聴き手が学習した様式の規則", ""],
        ["情報量(サプライザル)", "意外さの評定", ""],
        ["エントロピー", "次の展開の読めなさ", ""]
      ],
      differences: [
        "モデルは学習データのコーパスに依存し、個々の聴き手の経験とは一致しない",
        "情報量が高いほど良いわけではない(中程度の複雑さが好まれるという仮説がある)"
      ],
      conditions: [
        "楽曲を記号列(音高・音価)として表せること",
        "比較するコーパスが聴き手の経験を代表していること"
      ],
      breaks: [
        "音色・音響・身体性が主となる音楽(記号化しにくい)"
      ],
      questions: [
        "自作ビートのドラムパターンの情報量を計算し、ループの「飽きにくさ」と関係があるか調べられるか",
        "講義スライドの展開の情報量を測る方法はあるか"
      ],
      themes: [
        "IDyOMなど旋律の統計的予測モデル",
        "中程度の複雑さの選好(逆U字仮説)の検証状況"
      ],
      refs: [
        { cite: "Pearce, M. T. (2005). The construction and evaluation of statistical models of melodic structure in music perception and composition (Doctoral dissertation). City University, London.", why: "IDyOMモデルの基礎" },
        { cite: "Huron, D. (2006). Sweet Anticipation: Music and the Psychology of Expectation. MIT Press.", why: "期待の統計的学習" },
        { cite: "Shannon, C. E. (1948). A mathematical theory of communication. Bell System Technical Journal, 27.", why: "情報量の定義" }
      ],
      experiment: "簡単な2次マルコフモデルを自作曲のドラムパターンで学習させ、各打点の情報量をグラフ化する。グラフの山が「おっ」と感じる箇所と一致するか確かめる。",
      artifacts: [
        "ビートの驚きの量を可視化するツール",
        "Python演習「確率で音楽を読む」"
      ],
      checks: [
        "Pearce(2005)以降のIDyOMの検証研究で、何人規模の聴取実験か確認する"
      ]
    },
    {
      id: "r_sampling_intertext", a: "sampling_remix", b: "intertextuality", level: "L2",
      title: "サンプリング・リミックス × 間テクスト性",
      levelReason: "先行作品の断片を引用・変形して新たな意味を生み、作品の意味が引用元との関係に依存するという構造が対応しL2。形式的なモデルは共有されていない。",
      common: "作品は先行作品の引用と変形のネットワークの中にあり、引用元を知る受け手には二重の意味が生じる。",
      mapping: [
        ["サンプル(元の録音)", "引用・言及される先行テクスト", ""],
        ["チョップ・ピッチ変更・ループ", "パロディ・パスティーシュ・書き換え", ""],
        ["サンプルの出典を知るリスナー", "先行テクストを知る読者", "意味の層が増える"]
      ],
      differences: [
        "サンプリングは録音そのものを物理的に再利用するため、著作権上の扱いが文学的引用と異なる",
        "音楽では音色そのものが引用の対象になる"
      ],
      conditions: [
        "受け手の一部が引用元を認識できること"
      ],
      breaks: [
        "引用元が誰にも認識されない場合、間テクスト的な意味は生じにくい"
      ],
      questions: [
        "サンプリングの系譜(誰が何をサンプルしたか)のネットワークを文学の引用ネットワークと比べると、構造に違いはあるか",
        "研修教材の作成で「先行教材の引用と変形」を明示するとどんな学習効果があるか"
      ],
      themes: [
        "ヒップホップの制作倫理(ディギング文化)と文学の引用論",
        "リミックス文化と著作権制度"
      ],
      refs: [
        { cite: "Kristeva, J. (1969). Σημειωτική: Recherches pour une sémanalyse(セメイオチケ). Seuil.", why: "間テクスト性の概念を提唱" },
        { cite: "Schloss, J. G. (2004). Making Beats: The Art of Sample-Based Hip-Hop. Wesleyan University Press.", why: "サンプリング制作の民族誌" },
        { cite: "Lessig, L. (2008). Remix: Making Art and Commerce Thrive in the Hybrid Economy. Penguin.", why: "リミックス文化と法制度" }
      ],
      experiment: "好きな曲を3曲選び、サンプル元を調べ、元曲の歌詞・文脈が新曲の意味にどう効いているかを表にまとめる。",
      artifacts: [
        "サンプリング系譜の可視化(ネットワーク図)",
        "自作ビートに引用元と変形の意図を添えたライナーノーツ"
      ],
      checks: [
        "サンプル元の情報はファンサイトの情報に誤りがあり得るため、クレジットや一次資料で確認する"
      ]
    },
    {
      id: "r_conway_modular", a: "conway_law", b: "modular_design", level: "L2",
      title: "コンウェイの法則 × モジュール化",
      levelReason: "組織のコミュニケーション構造(グラフ)とシステムのモジュール依存構造(グラフ)が対応するという主張で、グラフ準同型として定式化できる可能性があるが、経験則であり、実証研究は対応の程度を測るものであるためL2。",
      common: "部品間の依存関係と、それを作る人・チーム間のやりとりの構造が似た形になる(鏡映仮説)。",
      mapping: [
        ["チーム", "モジュール", ""],
        ["チーム間のコミュニケーション経路", "モジュール間のインタフェース・依存", ""],
        ["組織の階層", "システムのレイヤー構造", ""]
      ],
      differences: [
        "組織は人の異動・非公式な関係で常に変化するが、ソフトウェアの構造は固定されやすい"
      ],
      conditions: [
        "組織が設計の分担を担っていること",
        "コミュニケーションのコストがチーム内とチーム間で異なること"
      ],
      breaks: [
        "1人または小規模チームでの開発",
        "意図的に組織を設計に合わせて変える場合(逆コンウェイ戦略)"
      ],
      questions: [
        "研修カリキュラムの単元構造は、作成チームの分担構造を写しているか",
        "GitHubのコミット履歴から、チーム構造とモジュール構造の一致度を測れるか"
      ],
      themes: [
        "鏡映仮説の実証研究",
        "マイクロサービスと組織設計"
      ],
      refs: [
        { cite: "Conway, M. E. (1968). How do committees invent? Datamation, 14(4), 28–31.", why: "原典" },
        { cite: "Parnas, D. L. (1972). On the criteria to be used in decomposing systems into modules. Communications of the ACM, 15(12), 1053–1058.", why: "情報隠蔽によるモジュール分割の古典" },
        { cite: "MacCormack, A., Baldwin, C., & Rusnak, J. (2012). Exploring the duality between product and organizational architectures: A test of the \"mirroring\" hypothesis. Research Policy, 41(8), 1309–1324.", why: "鏡映仮説の実証" }
      ],
      experiment: "自分の関わったリポジトリで、ディレクトリごとの主なコミット者を集計し、担当者の重なりとモジュール間の依存を比較する。",
      artifacts: [
        "チーム構造とモジュール構造を並べて表示する可視化スクリプト"
      ],
      checks: [
        "Conway(1968)の原文で、主張がどんな条件付きで述べられているか確認する"
      ]
    },
    {
      id: "r_chunk_mdl", a: "chunking", b: "mdl_compression", level: "L2",
      title: "チャンク化 × 最小記述長(圧縮)",
      levelReason: "繰り返し現れるパターンを1単位にまとめて記述を短くするという構造が対応しL2。作業記憶を圧縮として計算論的にモデル化する研究があり、L3候補。",
      common: "データの規則性を見つけ、まとまりとして符号化することで、限られた容量でより多くを保持する。",
      mapping: [
        ["チャンク", "辞書の単語(圧縮のパターン)", ""],
        ["熟達者の大きなチャンク", "よく学習されたモデル(短い符号長)", ""],
        ["作業記憶容量", "記述長の上限", ""]
      ],
      differences: [
        "人間のチャンクは意味・経験に依存し、統計的頻度だけでは決まらない"
      ],
      conditions: [
        "対象に繰り返し現れる構造があること"
      ],
      breaks: [
        "ランダムな材料(圧縮できない)では、熟達者の優位が消えるとされる(Chase & Simonのランダム盤面)"
      ],
      questions: [
        "プログラミング初学者と熟達者で、同じコードを再現させたときの「まとまり」の単位はどう違うか",
        "教材の用語集は、受講者のチャンク形成を助ける辞書として設計できるか"
      ],
      themes: [
        "熟達化研究とチャンク",
        "学習を圧縮とみなす機械学習の理論"
      ],
      refs: [
        { cite: "Miller, G. A. (1956). The magical number seven, plus or minus two. Psychological Review, 63(2), 81–97.", why: "チャンク概念の古典" },
        { cite: "Chase, W. G., & Simon, H. A. (1973). Perception in chess. Cognitive Psychology, 4(1), 55–81.", why: "熟達者のチャンク" },
        { cite: "Rissanen, J. (1978). Modeling by shortest data description. Automatica, 14(5), 465–471.", why: "MDLの原典" },
        { cite: "Grünwald, P. D. (2007). The Minimum Description Length Principle. MIT Press.", why: "MDLの教科書" }
      ],
      experiment: "Javaのコード片(意味のある構造/行をランダムに並べ替えたもの)を10秒見せて再現させ、受講者の経験年数による差を比べる。",
      artifacts: [
        "コード記憶再現テスト(研修の導入アクティビティ)"
      ],
      checks: [
        "Chase & Simon(1973)のランダム盤面の結果と、その後の追試(熟達者の小さな優位が残るという報告)を確認する"
      ]
    },
    {
      id: "r_group_variation", a: "group_theory", b: "theme_variation", level: "L3",
      title: "群論 × 主題と変奏",
      levelReason: "十二平均律の音高クラスに対する移高(T_n)と反転(I_n)は位数24の二面体群をなし、変奏技法の一部を群作用として厳密に記述できるためL3。ただし装飾・リズム変奏・性格変奏など、群で記述できない変奏も多い。",
      common: "ある対象(主題)に変換を施し、変換の下で保存される性質によって同一性を、変化する性質によって新しさを生む。",
      formalModel: "Z12 上の T_n(x) = x + n、I_n(x) = −x + n (mod 12)。{T_n, I_n} は二面体群 D12(位数24)。",
      mapping: [
        ["群の元(変換)", "移調・反行(転回)", ""],
        ["群の作用の軌道", "1つの主題から得られる変形の全体", ""],
        ["不変量", "変形しても保たれる音程構造", ""]
      ],
      differences: [
        "音楽の変奏は、リズム・和声・性格の変化も含み、群作用だけでは記述できない",
        "作曲家は群の全元を均等に使うわけではない(選択に美的判断がある)"
      ],
      conditions: [
        "音高を12の音高クラス(オクターブ同一視)として扱うこと"
      ],
      breaks: [
        "微分音、純正律、リズム中心の変奏"
      ],
      questions: [
        "ビートメイクでのループの変形(反転・逆再生・ピッチ変更)を群として整理すると、未使用の変形が見つかるか",
        "研修教材で1つの例題を「変奏」して演習問題を作るとき、何を不変量として保つべきか"
      ],
      themes: [
        "数理音楽理論(ネオ・リーマン理論、音楽の幾何学)",
        "演習問題の自動変形と学習の転移"
      ],
      refs: [
        { cite: "Crans, A. S., Fiore, T. M., & Satyendra, R. (2009). Musical actions of dihedral groups. American Mathematical Monthly, 116(6), 479–495.", why: "二面体群による音楽変換の解説" },
        { cite: "Tymoczko, D. (2011). A Geometry of Music. Oxford University Press.", why: "音楽の幾何学的理論" }
      ],
      experiment: "短いモチーフにT_nとI_nを適用した24通りをプログラムで生成し、主題と「同じ曲」に聞こえるものと聞こえないものを分類する。",
      artifacts: [
        "モチーフ変換プレイグラウンド(群の演算表付き)",
        "演習問題の変奏テンプレート(保つ要素・変える要素の表)"
      ],
      checks: [
        "T_n と I_n の合成を計算し、I_n∘I_m = T_{n−m} を確かめる"
      ]
    },
    {
      id: "r_powerlaw_1f", a: "power_law", b: "pink_noise_music", level: "L3",
      title: "べき則 × 音楽の1/fゆらぎ",
      levelReason: "音楽信号の変動のパワースペクトルを計測し、S(f) ∝ 1/f^α のべき則に当てはめる研究があり、共通の数式で記述できるためL3。ただし推定されるαや当てはまる周波数範囲は対象・方法によって異なり、「1/fなら心地よい」という一般的な主張は根拠が弱い。",
      common: "変動の大きさが時間スケールに対してべき乗で変わり、特定のスケールをもたない。",
      formalModel: "S(f) ∝ 1/f^α(α≈1 が1/fゆらぎ)。両対数グラフで直線。",
      mapping: [
        ["パワースペクトル", "音量・音高・リズムの時間変動の周波数成分", ""],
        ["指数 α", "予測可能性と意外性のバランス", "解釈は仮説"]
      ],
      differences: [
        "べき則の判定には統計的に慎重な検定が必要で、見かけのべき則も多い"
      ],
      conditions: [
        "十分に長い時系列があり、複数桁の周波数範囲で当てはまりを評価できること"
      ],
      breaks: [
        "短い楽曲断片、狭い周波数範囲での当てはめ"
      ],
      questions: [
        "自作ビートのリズムの揺れのスペクトルはどの指数になるか",
        "講義の話速・音量の変動にも1/f型の構造はあるか"
      ],
      themes: [
        "べき則の統計的検定方法",
        "1/fゆらぎの通俗的主張と科学的根拠の切り分け"
      ],
      refs: [
        { cite: "Voss, R. F., & Clarke, J. (1975). '1/f noise' in music and speech. Nature, 258, 317–318.", why: "音楽の1/fスペクトルの報告" },
        { cite: "Levitin, D. J., Chordia, P., & Menon, V. (2012). Musical rhythm spectra from Bach to Joplin obey a 1/f power law. PNAS, 109(10), 3716–3720.", why: "リズムのスペクトル分析" },
        { cite: "Clauset, A., Shalizi, C. R., & Newman, M. E. J. (2009). Power-law distributions in empirical data. SIAM Review, 51(4), 661–703.", why: "べき則の統計的検定の方法" }
      ],
      experiment: "手持ちの楽曲3曲の音量エンベロープを抽出し、パワースペクトルを両対数で描いて傾きを推定する。ホワイトノイズ・ブラウンノイズと比較する。",
      artifacts: [
        "1/fゆらぎでベロシティを揺らすドラムマシン",
        "「1/fゆらぎ商品」の主張を検証する教材"
      ],
      checks: [
        "Clausetら(2009)の方法で、べき則と他の分布(対数正規など)を区別する手順を確認する"
      ]
    },
    {
      id: "r_weakties_smallworld", a: "weak_ties", b: "small_world", level: "L2",
      title: "弱い紐帯 × スモールワールド・ネットワーク",
      levelReason: "密なクラスタ間を結ぶ少数のリンク(弱い紐帯/ショートカット)が情報の到達性を大きく高めるという構造が対応しL2。ネットワーク指標で両方を測定できるためL3候補だが、紐帯の「弱さ」(接触頻度・親密さ)とショートカットの定義は一致しない。",
      common: "局所的に密なまとまりを、少数の橋渡しのリンクがつなぐことで、全体の平均距離が劇的に短くなり、新しい情報が届く。",
      formalModel: "Watts–Strogatzモデル:リング格子の辺を確率pで張り替えると、小さなpで平均経路長Lが急減し、クラスタ係数Cは高いまま保たれる。",
      mapping: [
        ["強い紐帯の密な集団", "高クラスタ係数の局所構造", ""],
        ["弱い紐帯(橋)", "張り替えられたショートカット", ""],
        ["新しい情報の流入", "短い平均経路長", ""]
      ],
      differences: [
        "社会ネットワークの紐帯の強さは連続量で、信頼や影響力も伝える",
        "Watts–Strogatzモデルのショートカットはランダムで、社会的な選択を反映しない"
      ],
      conditions: [
        "ネットワークのノードとリンクを定義でき、データとして観測できること"
      ],
      breaks: [
        "複雑な伝染(複数の接触が必要な行動変容)では、弱い紐帯より強い紐帯の束が重要とされる"
      ],
      questions: [
        "自分の学習・仕事のネットワークで、異分野への「橋」になっている人・コミュニティはどこか",
        "研修の受講者どうしのつながりを意図的に設計すると、研修後の情報流通は変わるか"
      ],
      themes: [
        "構造的空隙とアイデアの生成",
        "単純伝染と複雑伝染"
      ],
      refs: [
        { cite: "Granovetter, M. S. (1973). The strength of weak ties. American Journal of Sociology, 78(6), 1360–1380.", why: "原典" },
        { cite: "Watts, D. J., & Strogatz, S. H. (1998). Collective dynamics of 'small-world' networks. Nature, 393, 440–442.", why: "スモールワールドのモデル" },
        { cite: "Burt, R. S. (2004). Structural holes and good ideas. American Journal of Sociology, 110(2), 349–399.", why: "橋渡しの位置とアイデアの質" }
      ],
      experiment: "NetworkXでWatts–Strogatzモデルを作り、張り替え確率pを変えたときのLとCを描く。自分の関心分野の概念ネットワーク(このアプリの関連)にも同じ指標を適用する。",
      artifacts: [
        "個人の「知の橋渡しマップ」",
        "ネットワーク分析入門の演習教材"
      ],
      checks: [
        "Granovetterの「弱さ」の定義(時間・感情的強度・親密さ・互恵性)を確認する"
      ]
    },
    {
      id: "r_vsm_recursion", a: "viable_system_model", b: "recursion_cs", level: "L2",
      title: "実行可能システムモデル × 再帰",
      levelReason: "存続可能なシステムが、同じ機能構造をもつ下位システムを内部に含むという再帰構造が対応しL2。VSMは再帰を明示的な公理(再帰的システム定理)として置いているが、計算論的な再帰の停止条件・帰納法に相当するものは明示されていない。",
      common: "全体と同じ構造の部分が入れ子になっており、同じ規則(機能の分担)が各階層で適用される。",
      mapping: [
        ["再帰呼び出し", "下位の実行可能システム(部門・チーム)", ""],
        ["基底ケース", "(対応が曖昧:個人?)", "停止条件が明示されていない"],
        ["共通のインタフェース", "システム1〜5の機能", ""]
      ],
      differences: [
        "組織の各階層は資源や環境が異なり、完全な自己相似ではない"
      ],
      conditions: [
        "各階層が一定の自律性をもつこと"
      ],
      breaks: [
        "階層ごとに機能が大きく異なる組織"
      ],
      questions: [
        "研修プログラムを「再帰的」に設計する(全体・単元・1コマで同じ構造をとる)と、受講者の理解はどう変わるか",
        "VSMの5機能を個人の学習計画に適用すると、欠けている機能は何か"
      ],
      themes: [
        "マネジメント・サイバネティクスの現代的応用",
        "フラクタル組織論"
      ],
      refs: [
        { cite: "Beer, S. (1972). Brain of the Firm. Allen Lane.", why: "VSMの原典" },
        { cite: "Beer, S. (1979). The Heart of Enterprise. Wiley.", why: "再帰的システム定理を含む" }
      ],
      experiment: "自分の研修(全体/1日/1コマ)の構造を、導入・展開・評価・調整・方針の機能で表にし、同じ構造がどの階層で欠けているかを確認する。",
      artifacts: [
        "再帰的な研修設計テンプレート"
      ],
      checks: [
        "Beer(1979)で再帰的システム定理がどう述べられているか確認する"
      ]
    }
  ];
})(typeof window !== "undefined" ? window : globalThis);
