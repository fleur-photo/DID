# 雫月家 | System Record

雫月家の記録用Webアプリ（PWA）です。HTML / CSS / JavaScriptのみで構成しています。

## 主な機能

- 現在の人・交代記録・交代履歴
- 人格プロフィール
- 個人メモ・共有メモ（複数登録、個別修正・削除、全体の開閉）
- 内部チャット
- 暮らし・病院・連絡先のホーム情報
- 服薬登録・記録
- キーワード検索
- JSON形式のバックアップ・復元
- IndexedDBによる端末内保存、Service Workerによるオフライン起動

## GitHub Pagesで公開する場合

1. GitHubの `DID` リポジトリを開きます。
2. `Add file` → `Upload files` を選びます。
3. このフォルダ内の `index.html`、`manifest.json`、`sw.js`、`icon.svg`、`README.md`、`.nojekyll`、`.gitignore` をアップロードします（フォルダごとではなく中身を選択）。
4. `Commit changes` を押します。
5. リポジトリの `Settings` → `Pages` を開き、`Deploy from a branch`、`main`、`/(root)` を選んで保存します。
6. 公開URLが表示されたら、そのURLをSafariで開けます。

## データについて

通常の記録はブラウザ内のIndexedDBに保存され、GitHubへ送信されません。別の端末・ブラウザへの自動同期はありません。機種変更やブラウザのデータ消去に備えて、アプリ内のJSONバックアップを定期的に保存してください。

**注意:** バックアップJSONには個人的な記録が含まれます。GitHubリポジトリにはアップロードしないでください。公開リポジトリに個人情報や記録を置かないでください。

## ローカルで確認する場合

`index.html` をブラウザで開いて画面を確認できます。PWAのホーム画面追加とService Workerによるオフライン機能にはHTTPSでの公開が必要です（localhostを除く）。
