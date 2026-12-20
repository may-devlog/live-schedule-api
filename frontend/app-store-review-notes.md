# App Store審査メモ（ビルド8の記録）

ビルド8の再審査に向けた資料です。次回の提出時は、新規登録の状態とアプリ内課金の仕様に合わせて本文と録画を更新してください。

以下をApp Store Connectの「App Reviewに関する情報」>「メモ」に貼り付け、`[SCREEN_RECORDING_URL]`を実際の動画URLに置き換える。
ユーザー名とパスワードはメモ本文ではなく、同じ画面の「サインイン情報」欄に入力する。

---

Thank you for reviewing GenBGT. We tested the submitted build on a physical iPad running the latest available iPadOS.

1. Physical-device screen recording

Recording URL: [SCREEN_RECORDING_URL]

The recording starts by launching GenBGT from the iPad Home Screen and demonstrates login, the calendar, viewing and editing a sample live schedule, managing transportation and accommodation information, the yearly archive, notification settings, and the in-app account-deletion screen.

Account registration is not offered in the iOS app. The iOS app provides login for an existing account and in-app account deletion. There is no public user search, public sharing, user-generated-content feed, purchase flow, checkout link, subscription-management link, or prompt to purchase in the iOS app.

2. Purpose, target audience, problem, and value

GenBGT is a personal organizer for people who attend concerts and other live events, particularly users who travel to events in Japan. It solves the problem of event schedules, transportation, accommodation, venues, and related expenses being scattered across separate calendars, notes, and booking records. The app lets each user privately manage this information in one place.

3. Setup and access instructions

- Launch the app and sign in with the demo credentials supplied in the App Review Information sign-in fields.
- The demo account is verified and contains a private sample schedule named “GenBGT Sample Live.”
- On Home, use the calendar or “NEXT LIVE” card to open the sample schedule.
- The schedule detail screen shows the event date, venue, transportation, accommodation, and expense information.
- Use the create/edit controls to add or update a schedule.
- Open Archive to review schedules by year.
- Open the bell icon or Account menu to review notification settings.
- To access account deletion, open the Account menu, select “退会,” and follow the confirmation flow. Reviewers may cancel before the final deletion so the supplied demo account remains available throughout review.

No sample file is required. The backend API and demo account will remain available throughout the review period.

4. External services, tools, and platforms

- GenBGT backend API hosted on Amazon Web Services (AWS): authentication and private user data storage.
- Expo / React Native / EAS: application framework and build delivery.
- Expo Notifications and Apple Push Notification service (APNs): optional push notifications.
- Resend: transactional email such as email verification and password reset.
- Stripe is used only on the separately operated web service. The submitted iOS app has no payment, purchase, checkout, plan-change, external-payment link, or call to action for paid services.
- Anthropic Claude is used only by an optional schedule-import feature on the web service. That feature is not available in the submitted iOS build.

5. Regional differences

The app is distributed in Japan and provides the same iOS features to all users in the supported region. The primary user interface language is Japanese. There are no region-specific feature or content differences within the supported region.

6. Regulated industries and protected third-party material

GenBGT is a personal schedule and travel-expense organizer. It does not provide medical, financial, legal, gambling, or other regulated services. The submitted app does not bundle or distribute protected third-party media. Event names, venues, transportation, accommodation, and expenses are private records entered by the user for personal organization.

---

## iPad実機録画手順

録画前に、TestFlightで最新のビルド6をインストールし、iPadOSを利用可能な最新版へ更新する。

1. iPadのホーム画面を表示する。
2. コントロールセンターから画面収録を開始し、3秒のカウントダウンを待つ。
3. GenBGTをタップして起動する。
4. 審査用アカウントでログインする。
5. ホーム画面のカレンダーと「NEXT LIVE」を表示する。
6. 「GenBGT Sample Live」を開き、予定詳細を下までゆっくり表示する。
7. 編集画面を開き、編集可能であることを示して保存せず戻る。
8. 交通・宿泊情報を開いて内容を表示する。
9. アーカイブ画面を開く。
10. 通知設定を開く。
11. アカウントメニューから「退会」を開き、最終確認の直前でキャンセルする。
12. iPadのホーム画面へ戻り、画面収録を停止する。

目安は2〜4分。パスワード入力部分は録画に映さないか、提出前に確実にマスクする。

## Appleのアプリ内課金を含むビルドの準備

ビルド8の説明は当時の記録です。次回の審査メモでは購入機能がない旨の説明を差し替え、App Store Connectの販売地域・機能・新規登録の設定に合わせて録画とメモを更新します。 iOSのアカウントメニューからプレミアム会員が共有を有効にしてWebの公開URLを作成できることと、出発地・到着地をマスクできることも記載します。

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
