# MEMORIA（雫月家 | System Record）

雫月家の記録用Webアプリ（PWA）。iPhone・Macのブラウザで動き、ホーム画面に追加して使う。

- 本番: https://did-taupe.vercel.app （`main` ブランチを Vercel が自動で公開する）
- 中身: HTML / CSS / JavaScript（Vite でまとめる）＋ Firebase（ログインとデータ保存）
- やることと進み具合: [`TODO.md`](TODO.md)（誰が何をやったか、何が終わっていないか）

## いちばん大事なこと（保存のしくみ）

- **ログイン必須**。アプリを開いたら、まずログインする。
- **記録は入れた瞬間に Firestore（クラウド）へ保存する**。「同期ボタン」はない。
- **電波がないとき**は、Firestore が端末の中にためておき、つながったら自動で送る（アプリを閉じても消えない）。
- **ほかの端末の変更はリアルタイムで届く**（Firestore の `onSnapshot`）。
- **「競合」という仕組みはない**。同じ記録を2台で直した場合は、あとから保存した方が残る。
- **同期しないもの**: 端末ID、旧方式の自動同期の設定だけ。ホーム情報（暮らし・病院・連絡先）、服薬、表示設定、メモの既読なども含め、ほかは全部クラウドに入る。

画面の右上に同期状態が出る: `✓ 同期済み` / `↻ 同期中` / `オフライン・同期待ち` / `! 同期エラー`

## 共同開発のルール

- 作業の前に [`AGENTS.md`](AGENTS.md) を読む（AI に頼むときも、まずこれを読ませる）。
- `main` に直接入れない。ブランチを切り、Pull Request を出す（テンプレートあり）。
- `index.html` の `const defaults=` の直前に、処理の「地図」のコメントがある。

## 開発のはじめかた

```bash
npm ci          # 必要な部品を入れる（初回だけ）
npm run dev     # 手元で動かす（表示されたURLをブラウザで開く）
npm test        # テストを動かす（下の「テスト」参照）
npm run build   # 公開用に組み立てる（dist/ にできる）
```

手元で練習用のFirebase（エミュレータ）につないで画面を試すとき:

```bash
npx firebase emulators:start --only firestore,auth
```

別の画面で `npm run dev` を動かし、表示されたURLの末尾に `?emulator` を付けて開く（例: `http://localhost:5173/?emulator`）。本番のデータには触れない。`?emulator` は localhost のときだけ効く。

テストとエミュレータには Java（21以上）が必要。

## ファイルの役割

| ファイル | 役割 |
| --- | --- |
| `index.html` | 画面とほとんどの処理。記録を変えたら `save()` を呼ぶ（これだけでクラウドに保存される） |
| `firebase.js` | Firebase への接続設定。端末内に控えを持つ設定（persistentLocalCache）もここ |
| `firebase-init.js` | ログイン状態の監視。`window.memoriaCloud`・`window.memoriaAccount`・`window.memoriaSocial` を画面に渡す |
| `social.js` | 他の家とのつながり（フレンドID、申請と承認、ブロック、見せる範囲、DM とグループ、パートナー、QR コードの作成と読み取り）。QR は `qrcode` と `jsqr` を使う |
| `account-delete.js` | アカウント削除（本人の確かめ直し → クラウドの記録を全部消す → ログイン情報を消す） |
| `cloud-store.js` | クラウドの保存形式、差分の計算、受信、書き込み |
| `cloud-session.js` | ログイン後の流れ（旧形式からの移行・端末の記録の取り込み・保存） |
| `profile-option-ids.js` | 性別・役割マスタの固定ID化 |
| `firebase-sync.js` / `sync-merge.js` | **旧形式**の読み込み専用（移行のためだけに残している） |
| `public/` | そのまま公開するファイル（`sw.js`、`manifest.json`、アイコン） |
| `firestore.rules` | Firestore のセキュリティルール。自分の記録は本人だけ。フレンド・共有・トーク・パートナーは、相手との関係（フレンドか、ブロックしていないか、パートナーの許可）を確かめてから読み書きを許す |
| `tests/` | 自動テスト |
| `AGENTS.md` / `CLAUDE.md` | AI と開発者への指示書（作業の決まり） |
| `.github/pull_request_template.md` | Pull Request のひな形 |

`public/` に置いていないファイルは、公開時に `dist/` へ入らない。

### ログインページ

- ログインしていない間は、ホームの代わりにログイン専用ページ（`renderAuthPage()`）が出る。
- URL の末尾で画面が変わる：`#login`（ログイン）、`#register`（新規登録）、`#reset`（パスワード再設定）。
- 確認メールは送らない。メールアドレスはログインIDとして使う。
- ログインに成功すると、記録を読み込んでからホーム画面に進む。
- 作りは RRPoker のログイン画面と同じ（ラベル付きの入力欄・大きなボタン・下に「新規登録はこちら」・ホームのイメージ）。色は MEMORIA のもの。
- ログイン後は、ヘッダー右上の三本線のメニューに、家の名前・ログイン中のメールアドレス・同期の状態・ログアウトがある。送れていない記録やエラーがあるときは、メニューボタンに小さな点が付く。

### 家（〇〇家）

- 1つのアカウント = 1つの家。人格はすべて、その家の中で管理する。
- 家の名前は `data.settings.systemName`、アイコン画像は `data.settings.systemIcon`（小さくした JPEG の data URL）。ほかの設定と同じようにクラウドに入るので、どの端末でも同じものが出る。
- 新規登録の直後だけ、ホームの前に「あなたの家をつくりましょう」画面（`renderHouseSetup()`）が出る。「あとで決める」も選べる。あとからは マスタ > 設定 の一番上から変えられる。
- 家の名前とアイコンは、右上のメニューにも出る。

### 設定（マスタ > 設定）

- iPhone の「設定」と同じ組み立て（`settingsPage()`）：家 → アカウント（メールアドレス・ログアウト）→ バックアップ（保存・復元）→ すべての記録を削除・アカウントを削除。
- 「すべての記録を削除」はアカウントを残して記録だけを消す。「アカウントを削除」（`openDeleteAccount()`）は、パスワードでもう一度本人を確かめてから、記録とログイン情報をすべて消す。旧形式の記録も消す。

### メモタブ

- 下の入力欄は、現在の人格が決まっていなくても送れる（書いた人は「不明」になる）。
- 右上の「＋」（`openNewMemo()`）からは、書いた人・宛先・日時を選んでメモを足せる。

### 画面のコードを書くときの決まり

- `data` を変えたら、必ず `save()` を呼ぶ。差分を計算して、変わった記録だけをクラウドに書く。
- 記録を新しく作るときは `id` を必ず付ける（`uid()`）。同じ `id` の記録は1つのドキュメントになる。
- 記録の一覧（`data.members` など）や、`data.settings` に新しい項目を足した場合は、`cloud-store.js` の `RECORD_LISTS` を確認する。`id` を持つ記録の一覧なら `RECORD_LISTS` に追加する。それ以外の設定はそのまま自動でクラウドに入る。
- クラウドに送りたくない「この端末だけ」の設定は、`DEVICE_ONLY_SETTINGS` に足す。

## データの保存場所（Firestore）

### 新形式（schemaVersion 5 / 今使っている形）

```
users/{uid}/sync/v5                          目印（移行の状態、旧形式をどこまで取り込んだか）
users/{uid}/v5/{種類}/items/{ID}              記録1件 = 1ドキュメント  { v: JSON文字列, pos: 並び順 }
users/{uid}/v5/settings/fields/{設定の名前}    設定1項目 = 1ドキュメント { v: JSON文字列 }
users/{uid}/v5/deleted/items/{種類/ID}        削除した記録の一覧（古い端末からの復活防止）  { at: 削除時刻 }
```

`{種類}`: `members` `switches` `notes` `messages` `meds` `doses` `sharedTasksMust` `sharedTasksPlease` `sharedTasksCare` `connections` `abilityItems` `switchMethodItems` `rouletteHistory` `genderItems` `roleItems`

値を JSON 文字列で入れているのは、Firestore が保存できない形（配列の中の配列など）を避けるため。

### 他の家とのつながり（social.js）

```
profiles/{uid}                    家の名前・アイコン・自己紹介・種類（did / partner。作成後は変えられない）
friendIds/{ID}                    フレンドID の持ち主（小文字英数字と _ の 4〜20 文字）
friendRequests/{申請者_相手}        フレンド申請
friendships/{小さいuid_大きいuid}   フレンド
blocks/{ブロックした人_された人}
shares/{見せる人_見る人}            見せる範囲で選んだ内容の写し（60秒ごとと保存時に更新）
partnerLinks/{DID_パートナー}       パートナーの許可（服薬の記録・交代の記録）
partnerInbox/{ID}                 パートナーが付けた記録。DID 側の端末が開いたときに記録に入り、消える
chats/{ID}/messages/{ID}          DM（dm_ + 二人の uid）とグループ（10人まで）
```

アカウントを削除すると、これらも本人の分は消える。

### 旧形式（消さずに残している）

```
users/{uid}/sync/main                 旧形式（schemaVersion 1〜3）の目印
users/{uid}/snapshots/{uploadId}/...  旧方式で同期のたびに作られた全件コピー
users/{uid}/syncStaging/{uploadId}    旧方式の送信記録
```

**旧形式のデータは、移行のときには1件も削除していない**。移行元・控えとしてそのまま残っている。消えるのは、本人が「アカウントを削除」を選んだときだけ。

## 新形式への移行（自動・1回だけ）

ログインしたとき、`cloud-session.js` の `openSession()` が次を行う。

1. 端末の中に「切り替え前の控え」を1回だけ保存する（設定 → バックアップと復元 →「切り替え前の控えを保存」で JSON として書き出せる。この JSON は「バックアップから復元」で読み込める）。
2. `sync/v5` がなければ、最初の1台が移行する。旧形式の最新データ（`sync/main` が指すもの）と、その端末に残っていた記録を合わせて新形式に書く。
3. 2台目以降の端末は、その端末に残っていた記録を1回だけ取り込む（クラウドにないものを足し、同じ記録は新しい方を残す。削除済みは復活させない）。
4. まだ古いアプリのままの端末が旧形式に同期した場合も、次に開いたときに取り込む。
5. 性別・役割マスタは固定IDに移す。2台目の端末から来た古い形式のプロフィールも固定IDに直す。

別のアカウントでログインした場合、その端末の記録は取り込まない。

## テスト

```bash
npm test
```

| テスト | 確かめること |
| --- | --- |
| `test-profile-option-migration.local.mjs` | 性別・役割マスタの固定ID化 |
| `tests/rules.test.js` | 本人だけが自分のデータを読み書きでき、他人・未ログインは何もできない |
| `tests/cloud.test.js` | 保存形式の変換／差分だけ書く／旧形式からの移行で旧データが残る／2台目の取り込み／リアルタイム受信／あとから保存した方が残る（競合なし）／削除と復活防止／古いアプリの端末からの取り込み／2台目のプロフィールの固定ID化 |

`tests/fixtures/legacy-firebase-sync.js` は旧バージョンの同期処理のコピーで、「古いアプリを使い続けている端末」をテストで再現するためだけに使う。

## 本番に出すときの手順

1. 変更は `main` に直接入れず、ブランチを切って Pull Request を出す。Vercel が確認用URLを自動で作る。
2. `npm test` が通ることを確かめる。
3. `firestore.rules` を変えた場合は、**アプリより先に**ルールを本番へ反映する。

   ```bash
   npx firebase login
   npx firebase deploy --only firestore:rules
   ```

4. 確認用URLで、Mac と iPhone の実機で試す。
5. 問題なければ `main` にマージする（Vercel が本番に公開する）。

## データについての注意

- バックアップJSONには個人的な記録が含まれる。**リポジトリにはアップロードしない**（`.gitignore` で除外している）。
- このリポジトリは公開されている。個人情報や記録、Firebase の管理用の鍵などを置かない。
- `firebase.js` の接続設定（apiKey など）は公開されても問題ない種類のもの。データを守っているのは `firestore.rules`。
- 「すべてのデータを削除」は、クラウドからも消え、ほかの端末からも消える。
