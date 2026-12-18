# AIアシスタント（ChatGPT・Claude など）と開発者への指示書

このリポジトリで作業する人・AIは、作業の前に必ずこのファイルと `README.md` を読むこと。
AIに作業を頼むときは「AGENTS.md と README.md を読んでから作業して」と最初に伝える。

## このアプリについて

- MEMORIA: 解離性同一症の当事者の記録アプリ（交代記録・プロフィール・メモ・トーク・服薬など）。
- 扱うのは**とても個人的で繊細な記録**。データを消す・壊す変更は、どんなに小さくても慎重に。
- リポジトリは**公開されている**。本物の記録、バックアップJSON、パスワード、Firebaseの管理用の鍵を絶対にコミットしない。

## TODO.md（やることリスト）

- やること・進み具合・誰がやったかは、いちばん上の階層の `TODO.md` で管理する。
- 「TODOをやって」と頼まれたら、`TODO.md` の「作業中・未着手」を上から進める。「決まった仕様」に従い、「決まっていないこと」は作業せずに先に聞く。
- 作業が進んだら、その行の状態と担当を書き換え、「作業の記録」に1行足す。

## 保存のしくみ（必ず守る）

1. 記録を変えたら `save()` を呼ぶ。これだけでクラウド（Firestore）に即保存される。独自の保存処理を作らない。
2. 記録を作る・直すときは `stampSyncRecord(記録, 元の記録)` を通す（更新日時が付く）。
3. 新しい記録には必ず `id` を付ける（`uid()`）。
4. 記録の一覧（`id` を持つものの配列）を新しく増やしたら、`cloud-store.js` の `RECORD_LISTS` に追加する。
5. `data.settings` に新しい設定を足すだけなら、自動でクラウドに入る。端末ごとに分けたい設定だけ `DEVICE_ONLY_SETTINGS` に足す。
6. 「競合」「同期ボタン」「自動同期の設定」は**もう存在しない**。復活させない。同じ記録はあとから保存した方が残る。
7. `firebase-sync.js` と `sync-merge.js` は**旧形式の読み込み専用**。新しい機能を足さない。
8. Firestore の旧形式のデータ（`users/{uid}/snapshots` など）を消す処理を書かない。

## コードを書くときの決まり

- コメントは**日本語**で書く。「何をしているか」より「なぜそうしているか」を書く。
- `index.html` の先頭近く（`const defaults=` の直前）に「地図」のコメントがある。関数を増やしたら、そこにも1行足す。
- 新しいファイルを作ったら、ファイルの先頭に「このファイルの役割」を2〜3行で書き、`README.md` の「ファイルの役割」の表に足す。
- 画面の文言は、エンジニアでない人が読んでわかる言葉にする。
- 大きな変更（保存形式・ログイン・移行）は、1人で決めずに相手と相談する。

## 見た目を作るときの決まり

- 画面を作る・直すときは、`.claude/skills/design-rules/SKILL.md` を必ず読む（MEMORIA 向けのデザインルール）。
- 動きや手触りは `.claude/skills/apple-design/`、使いやすさの点検は `.claude/skills/ui-ux-pro-max/references/quick-reference.md` を見る。
- `.claude/skills/` には、RRPoker と Poker ART から持ってきたデザイン系のスキルが入っている（design, design-system, ui-styling, brand, banner-design, slides も）。ChatGPT などで作業する場合も、これらの `SKILL.md` を読ませるとよい。
- 作り直しはしない。今の色（`index.html` 冒頭の `:root`）と雰囲気を保ったまま整える。
- タブや切り替えボタンで「選んでいる印」を付けるときは、`GLIDER_GROUPS`（`index.html`）に入れ物と選ばれた印のクラスを足す。印が前の項目から次の項目へ滑って移る（PokerART のタブバーと同じ考え方）。
- 画面の入れ物（`#app` など）に translate / transform の動きを付けたら、終わったあとに必ずクラスを外す（`slideIn()` を使う）。値が残ると、中の `position:fixed`（メモ欄など）の位置がずれる。
- ダークモードは、`:root` の色を自動で置き換える。置き換えたくない `<style>` には `data-no-dark` を付け、自分で `html.dark` の色を書く。
- ガラスの見た目は `.glass` / `.navGlass` を使う。新しい部品で独自に `backdrop-filter` を書かない。
- 新しく書く部分に絵文字を使わない。アイコンは `lu('名前')`（Lucide の形）を使う。足りない形は `LUCIDE` に https://lucide.dev/icons から写して足す。

## 他の家とのつながり（フレンド・トーク・パートナー）

- 読み書きは `social.js` の関数だけを通す（画面からは `window.memoriaSocial`）。自分の記録（`users/{uid}`）を相手が直接読むことはない。相手に見せるのは `shares/` の写しだけ。
- パートナーが付けた記録は `partnerInbox/` に入り、DID 側の端末が取り込んで自分の記録にする。相手の `users/{uid}` には書かない。
- 関係を確かめる処理は `firestore.rules` にある。新しい集まりを足したら、ルールと `tests/rules.test.js` も足す。

## 作業の流れ

1. `main` に直接コミットしない。ブランチを切る（例: `feature/服薬の通知` → 英数字で `feature/med-reminder`）。
2. `npm test` を実行し、全部通ることを確かめる。保存や移行に関わる変更をしたら、`tests/` にテストを足す。
3. Pull Request を出す。テンプレートの項目を埋める。Vercel の確認用URLで、iPhone と Mac の実機で確かめる。
4. もう1人が中身を見てからマージする。
5. `firestore.rules` を変えた場合は、マージより先に `npx firebase deploy --only firestore:rules` を実行する。

### Coffiest の指示：作業が1つ終わるたびに本番に出す

Coffiest が AI に頼む作業は、1つ終わるたびに「Pull Request → マージ → 本番（https://did-taupe.vercel.app）で反映を確かめる」まで行う。いくつもまとめてから出さない。

- 上の 4.「もう1人が中身を見てからマージする」とぶつかる。Coffiest の作業では、この指示を優先して、見てもらう前にマージする。
- その代わり、マージ前に `npm test` が全部通ること、Vercel の確認用URLのビルドが成功していることを必ず確かめる。
- fleur-photo は、マージ済みの Pull Request をあとから見て、気になる点があれば伝える。
- `firestore.rules` を変える作業だけは、本番のルールを先に出す必要があるので、fleur-photo（Firebase の持ち主）に頼んでから出す。

## 今だれが何をしているか

作業を始める前に、GitHub の Pull Request 一覧と、作業中のブランチを確認する。
同じファイル（特に `index.html`）を2人が同時に大きく直すと、まとめるときにぶつかる。始める前に一言伝える。
