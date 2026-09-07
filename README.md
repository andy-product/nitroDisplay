# NitroDisplay

一個 Vencord user plugin，在 Discord 左側邊欄放兩個徽章：

- **Nitro** 旁邊 —— 剩餘的 Nitro 天數，顯示成 `40 天`，把帳號持有的每一段期間都加起來：
  付費訂閱，加上用 Orbs 兌換、排在後面等待的時間
- **商店 / Shop** 旁邊 —— 你的 Orbs 餘額，顯示成 `3770 點`

兩者都會定時刷新、視窗重新取得焦點時刷新；Orbs 還會在餘額變動的當下更新，
所以花掉或賺到 Orbs 時徽章會立刻跟上。

## 環境需求

- Node.js 18 以上，以及 pnpm（`corepack enable pnpm`）
- Git

Vencord 的 user plugin 是編譯進 Vencord 本體的，所以安裝一個外掛就等於要從原始碼建置
Vencord 一次。它沒有可以直接丟進去的檔案格式。

## 安裝

```bash
git clone https://github.com/Vendicated/Vencord
cd Vencord
pnpm i

git clone https://github.com/Andy-0614/nitroDisplay src/userplugins/nitroDisplay

pnpm build
pnpm inject
```

`pnpm inject` 會問你要修補哪個 Discord 分支，執行前必須先把 Discord 完全關閉 ——
要從系統匣結束，只關視窗不算。接著啟動 Discord，到設定 → Vencord → Plugins
把 **NitroDisplay** 打開。

開發時可以用 `pnpm watch`，存檔就重新建置；在 Discord 按 `Ctrl+R` 重載。

## 更新

```bash
cd Vencord
git pull
git -C src/userplugins/nitroDisplay pull
pnpm build
```

只有在 Vencord 的安裝程式本身有變動時，才需要重新 inject。

## 設定

| 設定 | 預設 | 說明 |
| --- | --- | --- |
| `showNitro` | 開 | Nitro 項目旁的徽章 |
| `combinePending` | 開 | 把用 Orbs 買的 Nitro 時間算進去；關閉則只顯示訂閱 |
| `showOrbs` | 開 | 商店項目旁的徽章 |
| `nitroFormat` | `40 天` | 另有 `剩 40 天`、`40 + 3 = 43 天`（訂閱＋兌換額度），或到期日 |
| `urgentThreshold` | 7 | 剩餘天數低於此值時 Nitro 徽章轉紅；0 表示關閉 |
| `inlinePlacement` | 關 | 貼在文字標籤旁邊，而不是靠右對齊 |
| `refreshMinutes` | 15 | 視窗重新取得焦點時也會重抓 |

不用重新建置就能改徽章樣式，把以下規則貼進 QuickCSS：

```css
.vc-nd-badge { background: transparent; font-size: 11px; }
.vc-nd-badge.vc-nd-orbs { color: #ffd93d; }
```

## 運作方式

**Nitro 天數**是兩個數字相加。

訂閱的部分來自 `GET /users/@me/billing/subscriptions`：只要這筆記錄屬於 Nitro
（`items[].plan_id` 在已知的方案清單裡，或 `type: 1`）、不是 `status: 3`（已退款）、
而且 `current_period_end` 還在未來，它剩下的時間就會被計入。

兌換的部分根本不是訂閱。用 Orbs 買到的 Nitro 時間是一筆 *fractional premium* 權益 ——
`EntitlementStore.getUnactivatedFractionalPremiumUnits()` —— 在啟用之前它沒有任何日期，
只有一個 `skuId`。長度只寫在 sku 自己的文字裡，所以外掛會去打
`GET /store/published-listings/skus/{skuId}`（`/store/skus/{skuId}` 會回 403），
從 slug `3-day-nitro-credit` 解析出 `3`，並以 sku 為單位快取結果。已經啟用的單位帶有
`startsAt` / `endsAt`，就依照那段區間剩下多少來計算。

再買一張券會多出一個單位，所以兩張 3 天券算 6 天；如果單位自己帶了 `quantity`，
則改成相乘。同一個單位若同時出現在兩個 store 清單裡，會依 `id` 只計算一次。

所以 40 天的付費訂閱加上一張兌換來的 3 天券會顯示 `43 天`；把 `nitroFormat` 設成
拆分格式則是 `40 + 3 = 43 天`。滑鼠移到徽章上一律會顯示拆解內容。
把 `combinePending` 關掉，就只算訂閱。

拆分格式把訂閱放在前面，因為正在被消耗的是這一半。付費訂閱還在跑的時候，Discord
不會啟用兌換券，所以買完的隔天徽章會是 `39 + 3 = 42 天` —— 訂閱天天遞減，券在後面
排隊等。再買一張動的是右邊的數字，不是左邊：`39 + 6 = 45 天`。

帳號也可能只有兌換券、完全沒有帳單訂閱；這時只會顯示兌換的天數，而 `date` 格式會退回
成天數，因為等待中的券沒有到期日。如果帳號沒有 `premiumType`，外掛不會發出任何請求，
也不會出現徽章。

**Orbs** 在內部是以*虛擬貨幣*的形式保存的，這就是為什麼任何以 Orbs 命名的東西都拿不到
餘額。外掛讀 `VirtualCurrencyStore.getCurrentBalance()`，失敗時退回
`GET /users/@me/virtual-currency/balance`，回應形如 `{ "balance": 3770 }`。
它同時訂閱了 `VIRTUAL_CURRENCY_BALANCE_FETCH_SUCCESS`、
`VIRTUAL_CURRENCY_BALANCE_UPDATE` 和 `VIRTUAL_CURRENCY_REDEEM_SUCCESS`，
所以徽章能跟著餘額走，不必輪詢。

**畫面渲染**是把單純的 DOM 節點掛到側邊欄的連結上，而不是用 webpack patch，
因為 Discord 很常改那個模組的名字。連結先用 `href` 比對（Nitro 是 `/store`、`/nitro`、
`/premium`；商店是 `/shop`），比不到再退回用標籤文字，這樣即使 class name 變動或使用者
換語言，外掛都還能運作。一個節流過的 `MutationObserver` 會在 React 重繪蓋掉徽章時
把它們重新掛回去。

## 疑難排解

**沒有 Nitro 徽章。** 帳號本來就沒有 Nitro 的話，這是正常的。否則請檢查 console 裡的
`[NitroDisplay]`。如果只有你看不到，可能是你的 plan id 不在 `NITRO_PLAN_IDS` 裡 ——
「取最晚的未來期間」這個 fallback 照理仍然涵蓋得到，所以請帶著 `plan_id` 開一個 issue，
就能把它補進清單。

**兌換的天數沒有被算進去。** 外掛每次刷新都會記錄兩個來源：
`[NitroDisplay] billing subscriptions` 和 `[NitroDisplay] fractional premium`。
如果權益存在卻加了 0 天，代表 sku 的文字沒有比對成功 —— log 裡會有一則
`no day count in sku` 警告，並附上 slug。`probes/probe4.js` 和 `probes/probe5.js`
可以重新在帳單、權益與商店這幾條路徑上做一次唯讀的搜尋。

**沒有 Orbs 徽章。** Discord 可能又把餘額搬家了。`probes/` 裡放著當初找到它的 console
腳本：把 `probe3.js` 貼進 DevTools（Ctrl+Shift+I → Console），它會輸出一份 JSON 報告，
列出所有它找得到的虛擬貨幣 store、action type 和路徑。如果這份是空的，
`probe.js` 和 `probe2.js` 撒的網更大。

**console 裡什麼都沒有。** ConsoleJanitor 外掛會把警告藏起來，除錯時請先停用它。

**徽章位置不對。** 打開 `inlinePlacement`，或在 QuickCSS 裡覆寫
`.vc-nd-badge { margin-left: … }`。

## 注意

那些 probe 腳本產生的報告含有你自己的訂閱日期和 Orbs 餘額。`.gitignore` 已經把
`orbs-probe*.json` 排除在版本庫之外 —— 請不要 commit 或分享這些檔案。

## 授權

GPL-3.0-or-later，與 Vencord 一致。
