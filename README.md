# MEMORIA（雫月家 | System Record）

雫月家の記録用Webアプリ（PWA）。iPhone・Macのブラウザで動き、ホーム画面に追加して使う。

- 本番: https://did-taupe.vercel.app （`main` ブランチを Vercel が自動で公開する）
- 中身: HTML / CSS / JavaScript（Vite でまとめる）＋ Firebase（ログインとクラウド同期）

## 主な機能

- 現在の人・交代記録・交代履歴、人格プロフィール、呼び出し（ルーレット・呼び出し待ち）
- 個人メモ・共有メモ、内部チャット（グループ・個別）
- 暮らし・病院・連絡先のホーム情報、服薬の登録・記録
- キーワード検索、JSON形式のバックアップ・復元
- Mac・iPhone 間のクラウド同期（自動・手動）

## 開発のはじめかた

```bash
npm ci          # 必要な部品を入れる（初回だけ）
npm run dev     # 手元で動かす（表示されたURLをブラウザで開く）
npm test        # テストを動かす（下の「テスト」参照）
npm run build   # 公開用に組み立てる（dist/ にできる）
```

テストには Java が必要。Firebase エミュレータ（練習用の偽物のFirebase）の上で動くので、本番のデータには一切触れない。

## ファイルの役割

| ファイル | 役割 |
| --- | --- |
| `index.html` | 画面とほとんどの処理。端末内の保存（IndexedDB）もここ |
| `firebase.js` | Firebase への接続設定 |
| `firebase-init.js` | ログイン状態の監視、同期機能を画面に渡す |
| `firebase-sync.js` | クラウドとの読み書き（保存場所・差分書き込み・リアルタイム受信・旧形式からの移行） |
| `sync-merge.js` | 2つの端末のデータを1つにまとめる規則（競合の判定もここ） |
| `history-storage.js` / `roulette-storage.js` | 削除記録・競合記録・ルーレット履歴の保存形式 |
| `public/` | そのまま公開するファイル（`sw.js`、`manifest.json`、アイコン） |
| `firestore.rules` | Firestore のセキュリティルール（誰が何を読み書きできるか） |
| `tests/` | 自動テスト |

`public/` に置いていないファイルは、公開時に `dist/` へ入らない。オフライン用の `sw.js` や `manifest.json` を動かしたいときは必ず `public/` に置く。

## データの保存場所

### 端末の中

すべての記録は、まず端末の中（IndexedDB）に保存する。ネットがなくても記録できる。

### クラウド（Firestore）: 新形式（schemaVersion 4 / live）

```
users/{uid}/sync/live                 目印（いつ・どこから移行したか）
users/{uid}/live/current/members/{ID} 人格プロフィール
users/{uid}/live/current/switches/{ID}
users/{uid}/live/current/notes/{ID}
users/{uid}/live/current/messages/{ID}
users/{uid}/live/current/meds/{ID}
users/{uid}/live/current/doses/{ID}
users/{uid}/live/current/rouletteHistory/{ID}
users/{uid}/live/current/tombstones/{番号}  削除した記録の一覧（復活防止）
users/{uid}/live/current/conflicts/{番号}   競合の一覧
users/{uid}/live/current/profile/main      設定・共有メモ・件数情報
```

- 記録は1件ずつ保存し、**変わった分だけ**書き込む。
- ログイン中はクラウドの変更を**リアルタイムで受け取る**（Firestore の `onSnapshot`）。ほかの端末の変更が届くと、すぐに自動同期が走る。
- ホーム情報（暮らし・病院・連絡先）はクラウドに送らない。

### クラウド: 旧形式（schemaVersion 1〜3 / snapshots）※消さずに残している

```
users/{uid}/sync/main                 旧形式の目印
users/{uid}/snapshots/{uploadId}/...  同期のたびに作られた全件コピー
users/{uid}/syncStaging/{uploadId}    旧形式の送信記録
```

旧形式は「同期のたびに全件を読み、全件をコピーし直す」方式で、読み書きの回数と保存容量が増え続けていた。新形式に切り替えたが、**旧形式のデータは1件も削除していない**。移行元・控えとしてそのまま残っている。

### 旧形式から新形式への移行（自動）

1. 新しいバージョンのアプリが初めて同期するとき、端末の中に「同期方式変更前の控え」を1回だけ保存する（設定 → バックアップと復元 →「同期方式変更前の控えを保存」で JSON として書き出せる）。
2. `sync/live` がまだなければ、旧形式の最新コピー（`sync/main` が指すもの）を読み、新形式へ書き写す。
3. 移行後も、まだ更新していない古いアプリの端末が旧形式に同期した場合は、その分を新形式に取り込む（`legacyImportedUploadId` で管理）。

## 同期と競合のしくみ

- 記録を編集するたびに `syncMeta`（更新日時・端末ID・版番号）を付け、**どの版を元に編集したか**を `syncMeta.ancestors` に残す。
- 2台のデータをまとめるとき、片方がもう片方を元に編集された版なら、新しい方を採用する（競合にしない）。
- **同じ記録を2台で別々に直したときだけ**「競合」として両方を残し、画面で選んでもらう。
- 削除した記録は `tombstones` に残し、別の端末から復活しないようにする。
- `ancestors` を持たない古い記録同士で内容が違う場合は、これまでどおり競合として扱う（データを勝手に捨てないため）。

## テスト

```bash
npm test
```

| テスト | 確かめること |
| --- | --- |
| `tests/rules.test.js` | 本人だけが自分のデータを読み書きでき、他人・未ログインは何もできない |
| `tests/sync.test.js` | 旧形式からの移行で旧データが残る／差分だけ書く／別々の更新は競合にしない／本当の競合は両方残す／リアルタイム受信／旧アプリの端末からの取り込み／削除の反映と復活防止／初回アップロードで上書きしない |

`tests/fixtures/legacy-firebase-sync.js` は旧バージョンの同期処理のコピーで、「古いアプリを使い続けている端末」をテストで再現するためだけに使う。

## 本番に出すときの手順（大事）

1. 変更は `main` に直接入れず、ブランチを切って Pull Request を出す。Vercel が確認用URLを自動で作る。
2. `npm test` が通ることを確かめる。
3. Firestore のルールを変えた場合は、**アプリより先に**ルールを本番へ反映する。

   ```bash
   npx firebase login
   npx firebase deploy --only firestore:rules
   ```

4. 確認用URLで、Mac と iPhone の実機で同期を試す。
5. 問題なければ `main` にマージする（Vercel が本番に公開する）。

## データについての注意

- バックアップJSONには個人的な記録が含まれる。**リポジトリにはアップロードしない**（`.gitignore` で除外している）。
- このリポジトリは公開されている。個人情報や記録、Firebase の管理用の鍵などを置かない。
- `firebase.js` の接続設定（apiKey など）は公開されても問題ない種類のもの。データを守っているのは `firestore.rules`。
