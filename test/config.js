// スタッフポータル【テスト環境】の設定（/test/ 専用。公開してよい値だけ・秘密情報は置かない）
// 画面（index.html・app.js）は本番と同じファイルを /test/ に置き、この設定だけ差し替える。
// API はテスト用デプロイ（AKfycbw_K11…・同じGASプロジェクトの別デプロイ）。本番デプロイ AKfycbxOa… と本番画面（/ 直下）は変更しない。
// 今後の改修（Supabase 連携・高速化を含む）も: GAS を push → create-version → テスト用デプロイを update-deployment → /test/ の index.html・app.js を上書き → 確認後に本番へ。
window.SP_CONFIG = {
  LIFF_ID: '2012494782-RNGBt7gk',   // 本番と同じ LIFF アプリ（エンドポイント配下の /test/ を開く: https://liff.line.me/2012494782-RNGBt7gk/test/?p=recruit）
  API_URL: 'https://script.google.com/macros/s/AKfycbw_K11HP0vmbdNkEZDCMPH6PMejGEVWa5W2EgJUXT0b-h-SShiXIWqdgJGyW-vJVUVO/exec',   // テスト用デプロイ
  ENV_LABEL: 'テスト環境（スタッフポータル）',
  // 2026-12-18 一般公開の公開用データ（Supabase・シフナビと同じプロジェクト）。URL と publishable key は公開してよい値（読めるのは sp_pub_read の公開用データだけ）。
  // 空欄にすると GAS だけで表示する（切り戻し用）。
  SB_URL: 'https://nyrpswhrmcifeotadtfp.supabase.co',
  SB_KEY: 'sb_publishable_L1kKXTghCipQ2I35zkpp4Q_xB8HBSqQ'
};
