import React from 'react';
import { Platform } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { StaticInfoPage } from '@/components/StaticInfoPage';

export default function GuideScreen() {
  const { section } = useLocalSearchParams<{ section?: string }>();
  if (section === 'premium') {
    return <StaticInfoPage
      title="GenBGT プレミアム"
      lead="プレミアムプランで使える機能をご案内します。"
      sections={[
        { heading: 'アーカイブの期間無制限', body: '登録した過去のライブを年数制限なく閲覧できます。' },
        { heading: 'アーカイブのグループ化', body: 'グループやエリア、お目当てなどで分類して振り返れます。' },
        { heading: '予定の共有', body: '共有ページのURLを発行できます。交通・宿泊の共有を切り替えたり、出発地・到着地をマスクしたりできます。' },
        { heading: 'スケジュール新規作成時の自動入力（Web版）', body: 'スケジュールの新規作成時に、イベント情報から入力候補を作成してフォームに反映できます。iOSで購入した場合も、同じアカウントでWeb版にログインすると利用できます。' },
      ]}
    />;
  }

  return <StaticInfoPage title="GenBGTの使い方" lead="ライブの予定はもちろん、当日の移動や宿泊、費用まで、まとめてひとつの場所で管理できます。" sections={[
    {
      heading: '1. ライブの予定を登録する',
      body: '公演名・日時・会場・出演者・グループなどを登録します。グループ・カテゴリ・エリア・お目当てなどの選択肢は自分で自由に作成でき、色や並び順（五十音順・カスタム順）も自由にカスタマイズできます。出演者は、別の出演者の上にドラッグするとグループにまとめられ、グループ名も変えられます。登録した予定はカレンダーとNEXT LIVEに反映されます。',
      images: [
        { source: require('@/assets/images/guide/schedule-new-form.png'), caption: 'ライブの登録画面', aspectRatio: 16 / 9 },
        { source: require('@/assets/images/guide/select-options-reorder.png'), caption: '選択肢は自分で作成でき、ドラッグで並び順も自由に変更できます', aspectRatio: 1332 / 1818 },
        { source: require('@/assets/images/guide/select-options-color.png'), caption: '選択肢ごとに色も自由にカスタマイズできます', aspectRatio: 1333 / 1600 },
      ],
    },
    {
      heading: '2. 交通・宿泊情報を紐づける',
      body: 'スケジュール詳細から交通（区間・往復・費用）と宿泊（チェックイン・チェックアウト・料金・取消料発生日時）を追加できます。費用は自動集計され、遠征全体の合計金額としてまとめて確認できます。',
      images: [
        { source: require('@/assets/images/guide/schedule-traffic-stay.png'), caption: '交通・宿泊情報を紐づけると遠征費合計が自動で計算されます', aspectRatio: 16 / 9 },
      ],
    },
    {
      heading: '3. 関連スケジュールで同一遠征をまとめる',
      body: '同じ遠征（遠征初日・2日目や、同じ旅程の複数公演など）のスケジュール同士を「関連スケジュール」として紐づけられます。詳細画面から他の日程へすぐに移動でき、遠征全体を見渡せます。',
      images: [
        { source: require('@/assets/images/guide/related-schedule-picker.png'), caption: '関連スケジュールの選択画面。同一遠征の予定をまとめて紐づけられます', aspectRatio: 16 / 9 },
      ],
    },
    {
      heading: '4. 共有ページを公開する',
      body: 'アカウントメニューの「共有化」をONにすると、専用URLからスケジュールを公開できます。家族や友人はログインなしで、カレンダーや遠征の詳細を閲覧できます。共有ページの公開はプレミアムプラン限定の機能です。',
      images: [
        { source: require('@/assets/images/guide/share-page-anonymous.png'), caption: '共有ページはログインなしで閲覧できます', aspectRatio: 16 / 9 },
      ],
    },
    {
      heading: '5. 出発地・到着地をマスクして安全に共有する',
      body: '設定画面で自分の最寄駅などをあらかじめ登録しておくと、共有ページ上ではその駅名が「***」に置き換わって表示されます。宿泊先のホテル名も、ログインしていない閲覧者には表示されません。行動範囲を知られる心配なく、安心して予定を共有できます。',
      images: [
        { source: require('@/assets/images/guide/masked-locations.png'), caption: 'マスクしたい駅名をあらかじめ登録', aspectRatio: 16 / 9 },
        { source: require('@/assets/images/guide/share-page-masked.png'), caption: '共有ページでは出発駅が「***」に、宿泊先の名前は非表示になります', aspectRatio: 16 / 9 },
      ],
    },
    {
      heading: '6. カレンダー・アーカイブで振り返る',
      body: 'カレンダー表示で日程を一目で確認できるほか、終了したライブは年別アーカイブからいつでも振り返れます。アーカイブの「宿泊」タブはログイン中のみ表示され、共有ページでは表示されません。',
      images: [
        { source: require('@/assets/images/guide/calendar.png'), caption: '登録した予定はカレンダーに反映されます', aspectRatio: 16 / 9 },
        { source: require('@/assets/images/guide/archive-stay-tab.png'), caption: 'アーカイブの「宿泊」タブ。ログイン中のみ表示されます', aspectRatio: 16 / 9 },
      ],
    },
    {
      heading: '7. 通知を受け取る',
      body: '宿泊の取消料発生日時や交通の予約開始日時が近づくと、メールまたはアプリのプッシュ通知でお知らせします。設定画面からON・OFFを切り替えられます（プッシュ通知はスマートフォンアプリのみの対応です）。',
      images: [
        { source: require('@/assets/images/guide/notification-settings.png'), caption: '通知設定画面', aspectRatio: 16 / 9 },
      ],
    },
    {
      heading: '8. 外観を変えられる',
      body: 'アカウントメニューの「外観」から、ライト・ダークの切り替えとアクセントカラーの変更ができます。自分好みの見た目にカスタマイズして使えます。',
      images: [
        { source: require('@/assets/images/guide/appearance-settings.png'), caption: '外観設定画面。ライト・ダークとアクセントカラーを選べます', aspectRatio: 16 / 9 },
      ],
    },
    ...(Platform.OS === 'web' ? [{
      heading: '9. プレミアムプランでできること',
      body: 'プレミアムプラン（月額400円、初回1ヶ月の無料トライアルあり）に登録すると、共有ページの公開と、アーカイブの無制限閲覧（無料プランは直近2年分まで）が可能になります。さらにアーカイブ画面では、メイン・サブの2軸でグループ・カテゴリ・エリア・お目当てなどを組み合わせてグループ化でき、過去のライブを自分の見たい切り口で振り返れます。設定はアカウントメニューからいつでも変更できます。無料トライアルは終了すると自動で有料プランへ移行するため、継続しない場合は終了前（App Storeでお申し込みの場合は終了の24時間以上前）に解約してください。トライアルはWebとアプリをあわせて1アカウント1回までです。',
      images: [
        { source: require('@/assets/images/guide/account-menu-premium.png'), caption: '共有化やプレミアムプランの設定はアカウントメニューから', aspectRatio: 440 / 900 },
        { source: require('@/assets/images/guide/archive-grouping.png'), caption: 'アーカイブ画面。メインを「お目当て」、サブを「グループ」にしてまとめて表示' },
      ],
    }] : []),
  ]} />;
}
