# Google Playの購入状況確認

購入画面を開く直前に終了した場合などは、Google Playの取引がまだ見つからなくても、購入予約を自動では解除しません。アカウントメニューの「購入状況の確認を依頼する」から、購入予約番号付きの問い合わせが届きます。

1. GenBGTアカウントの本人確認を行い、問い合わせの購入予約番号を該当アカウントに残っている Google Play の予約IDの末尾12文字と照合します。
2. 購入を開始した Google Play アカウントで、処理中の購入画面、注文履歴、定期購入の承認待ちを確認します。注文情報がある場合は Play Console でも照合し、購入の復元を案内します。アプリの復元一覧が空であることだけでは解除を判断しません。
3. 購入画面が閉じており、取引が開始されていないか取り消し済みであることを確認できた場合に限り、次のSQLで該当予約を解除します。確認できない場合は予約を保持します。

SQLの値は、確認済みアカウントの内部ユーザーIDと、問い合わせ番号に一致した予約IDの全文をパラメータに設定してください。

```sql
BEGIN IMMEDIATE;
DELETE FROM billing_attempts
WHERE user_id = :verified_user_id
  AND provider = 'google_play'
  AND attempt_id = :verified_attempt_id
  AND expires_at IS NULL
  AND EXISTS (
      SELECT 1 FROM users_with_billing_plan
      WHERE id = billing_attempts.user_id AND NOT subscription_in_progress
  )
RETURNING attempt_id;
COMMIT;
```

結果が0件のときは予約または現在の購読状態を再確認してください。後から作られた予約や確認中の購読を解除するために条件を変更しないでください。
