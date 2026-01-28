# ZLink Redirector (Next.js)

以 Next.js App Router 重寫原先 Gin 版的 ZLinkClient-Go。路由邏輯維持一致：
- `GET /`：查詢代碼 `@root`，命中則 302 轉向；無資料則回傳 "Welcome"。
- `GET /:code`：依代碼查詢，命中則 302 轉向，未找到回傳 404 HTML。
- `GET /healthz`：健康檢查 JSON。

## 環境變數
- `POSTGRES_URL` 或 `DATABASE_URL`：PostgreSQL 連線字串。
- `KV_REST_API_URL`：KV REST 端點（Cloudflare KV 提供的 URL）。
- `KV_REST_API_TOKEN`：若 KV 需要授權，填入 Bearer Token（可選）。
- `CACHE_VERSION`：快取版本，預設 `0`，會併入 key。
- `CACHE_TTL` / `CACHE_TTL_SECONDS`：秒數；小於 0 或未設定代表永久快取。
- `GA_MEASUREMENT_ID`、`GA_API_SECRET`：GA4 設定（缺少任一即停用）。
- `GA4_TIMEOUT`：GA 請求逾時（秒），預設 3 秒。
- `GA4_ASYNC`：是否非同步傳送 GA（預設 true）。

## 快速啟動
```bash
npm install
npm run dev
# 或
npm run build && npm start
```

部署時請使用 Edge runtime（本專案路由已指定 `runtime = "edge"`）。

- 資料庫：使用 `@vercel/postgres`（Edge 友好）；需提供 Vercel Postgres 連線環境變數。