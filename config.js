// スタッフポータル LIFF ページの設定（公開してよい値だけ。秘密情報は置かない）
window.SP_CONFIG = {
  LIFF_ID: '2012494782-RNGBt7gk',   // LINE Login チャネル 2012494782 の LIFF アプリ「スタッフポータル」
  API_URL: 'https://script.google.com/macros/s/AKfycbxOaLwlu3DxDcnRxMVZrkFGoJIQ5N23YBSD_z_BGXOS-G-oGjb-VttBs50yB9QyexJA/exec',   // スタッフポータル GAS Webアプリ（本番デプロイ）
  // 2026-12-18 一般公開の公開用データ（Supabase・シフナビと同じプロジェクト）。URL と publishable key は公開してよい値（読めるのは sp_pub_read の公開用データだけ）。
  // 空欄にすると GAS だけで表示する（切り戻し用）。
  SB_URL: 'https://nyrpswhrmcifeotadtfp.supabase.co',
  SB_KEY: 'sb_publishable_L1kKXTghCipQ2I35zkpp4Q_xB8HBSqQ'
};
