# App Store審査メモ（ビルド14用）

以下をApp Store Connectの「App Reviewに関する情報」>「メモ」に貼り付けます（上限4,000文字）。
ユーザー名とパスワードはメモ本文ではなく、同じ画面の「サインイン情報」欄に入力します。

---

Thank you for reviewing GenBGT. We tested the submitted build on a physical iPad running the latest iPadOS.

1. Screen recording

A physical-device recording is attached in the App Review Information section. It starts after signing in with the demo account and shows the calendar, editing the sample schedule, reordering options by dragging, starting the free trial and restoring the purchase, the trial status with the Premium sharing and location-masking items, and the account-deletion screen. The demo account was returned to the free plan after recording.

2. Purpose and value

GenBGT is a personal organizer for people who attend concerts and live events in Japan. It brings schedules, transportation, accommodation, venues, and expenses into one private place.

3. Setup and access

- Please sign in with the demo credentials in the sign-in fields. The app includes a registration screen, but new registrations are paused until the public release.
- The demo account is verified, on the free plan, and contains a private sample schedule "GenBGT Sample Live" (March 20, 2027).
- On Home, open it from the calendar or the "NEXT LIVE" card. The detail screen shows date, venue, transportation, accommodation, and expenses.
- Use the create/edit controls to add or update schedules. New in this build: options such as categories can be reordered by dragging in the option editor. Open Archive to review schedules by year.

4. In-app purchase (GenBGT Premium, auto-renewable monthly subscription)

- New in this build: a 1-month free trial (introductory offer). In the Account menu, tap "1か月無料で始める" to start it with StoreKit. The demo account has not used the trial and is configured for sandbox purchases.
- The menu states the trial length, the price after it, automatic renewal, and how to avoid charges before the purchase sheet opens.
- The trial is limited to once per GenBGT account across iOS, Android, and web. If it was already used, the button shows "月額 (price) で登録する" and the regular price applies from the start.
- "購入を復元" (restore purchases) and "Appleの購読を管理する" (manage or cancel) are in the same menu. "プレミアムの機能を見る" lists the Premium features.
- Premium enables a shareable web URL for the user's own schedules (Account menu > "共有化") and masking of departure/arrival locations ("出発地・到着地マスク設定").
- In the sandbox, the app may show the price in another currency than the purchase sheet, and the shortened trial makes the renewal date shown in the app the same day. Prices come from App Store Connect.
- Users who subscribed on our separate website can use the same account. The iOS app does not link to or encourage external purchases.

5. Sharing

Sharing is off by default and available only to Premium users. Before it is enabled, the app shows the public sharing rules and the user must agree to them. Sharing publishes only the user's own schedules as a web page, and we can stop a page that violates the rules. The iOS app does not display other users' content and has no user search or feed.

6. Account deletion

Account menu > "退会", then follow the confirmation flow. Please cancel before the final confirmation so the demo account remains available. If it is deleted, please contact us and we will restore it.

7. External services

- AWS: backend API and private data storage.
- Apple StoreKit / App Store Server API: subscription purchase and verification.
- Expo / React Native / EAS: app framework.
- Expo Notifications and APNs: optional push notifications.
- Resend: transactional email.
- Stripe: used only on the separate website.
- Anthropic Claude: optional import feature on the website only.

8. Region and regulated industries

Distributed in Japan with the same features for all users. The primary UI language is Japanese. GenBGT does not provide medical, financial, legal, gambling, or other regulated services, and does not bundle or distribute protected third-party media.

---

## iPad実機録画手順

録画前に、審査に出すビルドをiPadにインストールします。審査用アカウントは無料プラン・トライアル未使用の状態にします。

TestFlight版の購入は、iPadの普段のAppleアカウントで処理されます。そのアカウントでトライアルを使ったことがあると、無料の案内が表示されません。その場合は、同じ中身のビルドをXcodeからiPadに入れ、「設定」→「App Store」→「サンドボックスアカウント」に、トライアル未使用のサンドボックステスターでサインインして録画します。

1. GenBGTで審査用アカウントにログインしてから、画面収録を始めます。ログイン画面は録画しません。
2. カレンダーと「NEXT LIVE」を表示し、「GenBGT Sample Live」の詳細を表示します。
3. 編集画面を開き、カテゴリなどの選択肢をドラッグで並び替えて見せます。保存せずに戻ります。
4. アカウントメニューで無料トライアルの説明を表示し、「1か月無料で始める」から購入します。
5. トライアル中の表示と「購入を復元」を見せます。共有化と「出発地・到着地マスク設定」が表示されていることも映します。
6. 「退会」を開き、最終確認の直前でキャンセルして、画面収録を止めます。

録画の内容を変えたときは、英語メモの「1. Screen recording」も合わせて直します。

録画後は、審査用アカウントを無料プラン・トライアル未使用に戻してから提出します。

## Appleのアプリ内課金を含むビルドの準備

提出のたびに、販売地域・機能・新規登録の設定に合わせて録画とメモを更新します。iOSのアカウントメニューからプレミアム会員が共有を有効にしてWebの公開URLを作成できることと、出発地・到着地をマスクできることも記載します。

1. App Store ConnectでGenBGTプレミアムの自動更新サブスクリプションを作成します。日本で月額440円の価格ポイントを確認し、商品ID、ローカライズ、審査用スクリーンショットを登録します。Appleの標準EULAを使用する場合は、ストアの説明欄にも標準EULAへのリンクを掲載します。
2. サーバー起動時に `APPLE_IAP_PRODUCT_ID`、`APPLE_IAP_ISSUER_ID`、`APPLE_IAP_KEY_ID`、`APPLE_IAP_PRIVATE_KEY_FILE` を指定します。鍵ファイルはサーバー実行ユーザーだけが読み取れる場所に置きます。Bundle IDの既定値は `com.genbgt.app` です。変更する場合は `APPLE_IAP_BUNDLE_ID` を指定します。
3. App Store Server Notifications V2の本番・Sandbox URLを、それぞれ対象環境の `/billing/apple/notifications` に設定します。テスト用および審査用のGenBGTアカウントの内部IDを、接続先サーバーの `APPLE_SANDBOX_USER_IDS` にカンマ区切りで設定し、サーバーを再起動します。審査用アカウントは無料プランを用意し、認証情報はApp Reviewの専用欄に入力します。
4. StoreKitを組み込んだ新しいiOSビルドをTestFlightに配信し、実機で確認します。TestFlightのアプリ内課金はSandboxで処理されます。XcodeのローカルStoreKit取引はApp Store Server APIで照会できないため、サーバーへの購入反映の確認にはSandboxを使用します。
5. 「アカウント」から月額表示、購入、購入の復元、Appleの購読管理を確認します。同じGenBGTアカウントでWebにログインしてプレミアムが有効であること、別のアカウントでは同じ購入を復元できないこと、Stripe会員はiOSで再購入せず使えることを確認します。Sandboxで更新、解約後の有効期限、返金、支払い失敗、退会前の購読管理案内も確認します。
6. 初回商品と購読グループをアプリビルドと同じ審査提出に含めます。審査メモには「アカウント」から購入・復元に進む手順、Web契約でも同じGenBGTアカウントで権限が有効になること、課金通知の利用を記載します。

### 決済の同時開始を防ぐ運用

- Stripe Checkoutの通知に `checkout.session.completed` と `checkout.session.expired` を含めます。公開済みのCheckoutは作成から約32分で失効し、通知が届かなかった場合も、次回の購入開始時にStripeへ失効を照会します。
- Appleの購入準備だけで中断した場合は、同じGenBGTアカウントで既存の購入枠を再利用できます。StoreKitの起動を許可していない枠は約5分で失効します。起動許可の応答が届かなかった場合は、同じiPadで再試行すると保存済みの起動IDで再照会できます。準備を再試行してから初めて購入シートを開いた場合も、キャンセルで枠を解除します。すでに一度起動を許可した手続きのキャンセルは、先行した購入の状態が不明なため枠を維持します。承認待ちと確認できた場合は新たな購入開始を止め、検証済み取引の同期を待ちます。承認の否認などで取引が届かない場合は、承認も請求も発生しないことをサポートで確認してから枠を解除します。
- 初回導入時は、新しい購入処理を有効にする前に、旧コードで発行済みのStripe Checkoutが完了または失効していることを確認します。新しい処理では、購入枠に紐付いたCheckoutだけを利用者に返します。

### Apple購入の中断後にWebで登録したい場合

以前の起動結果が不明な状態で再開した購入をキャンセルすると、アプリは枠を保持したことを表示し、「お問い合わせ」に案内します。StoreKit 2には、中断した起動について未承認の購入が存在しないと確定する照会方法がないため、取引一覧が空であることだけを根拠に解除しません。

1. サポートは該当のGenBGTユーザーを確認し、`python3 backend/scripts/review-apple-purchase.py <DBファイル> hold <ユーザーID>` で新たな起動許可を止めます。すでに起動許可を受けた端末には引き続き購入画面が表示される可能性があります。
2. `hold` の後で、該当のGenBGTアカウントでApple購入を試したすべての端末を利用者に確認します。開いているApple購入画面は購入を確定せずキャンセルし、許可済みの購入操作がすべて終了したことを確認します。別端末にアクセスできないなど、終了を確認できない場合は枠を解除しません。
3. すべての購入操作の終了を確認した後で、Apple側に承認待ちや請求済みの購入がないことを改めて確認します。両方を確認できた場合に限り、`python3 backend/scripts/review-apple-purchase.py <DBファイル> release <ユーザーID> <レビューID> --confirmed-all-apple-purchase-flows-ended --confirmed-no-pending-or-charge` を実行します。確認中にアプリから承認待ちが報告されたり、購入済みの取引が同期されたりした場合は、このレビューIDでの解除は拒否されます。
4. 確認できず、利用者がAppleでの再試行を希望する場合は、`python3 backend/scripts/review-apple-purchase.py <DBファイル> resume <ユーザーID> <レビューID>` で確認状態を終了します。Appleの購入枠は保持されるため、Stripeでの購入は引き続きブロックされます。

### 無料トライアルの設定

無料トライアルは、Web・Android・iOSを通してGenBGTのアカウントにつき1回です。次の順に設定します。

1. バックエンドを先に公開し、その後でWebとアプリを更新します。Webのトライアルは設定なしで有効になります。Stripeの設定で、トライアル終了前のお知らせメールを有効にし、「設定」→「Billing」→「カスタマーポータル」の「キャンセル」で、顧客によるキャンセルが有効で、適用タイミングが「請求期間の終了時」になっていることを確認します。「即時」だと、解約した時点でプレミアムが終わり、利用規約の説明と食い違います。Webhookの対象に `customer.subscription.created`、`customer.subscription.updated`、`customer.subscription.deleted` を含めます。
2. Google Play Consoleで、月額の基本プランに「新規の定期購入者」向けの特典を作り、1か月の無料期間を1つだけ設定します。対応前のAndroidアプリは、特典があっても通常の月額プランだけを案内します。
3. App Store Connectでお試しオファー（無料、1か月）を作るときは、サーバーに `APPLE_INTRO_OFFER_ENABLED=true` を設定して再起動してから、オファーを有効にします。設定しないと、他の決済方法でトライアルを使った人にもAppleの無料期間が適用されます。
4. `APPLE_INTRO_OFFER_ENABLED=true` の間、トライアル利用済みの人が対応前のiOSアプリやiOS 15で購入しようとすると、購入を開始できません。対応済みのビルドを公開してから有効にします。
5. Sandboxで、未利用のアカウントには無料期間が表示され、利用済みのアカウントには通常の月額だけが表示されることを確認します。
