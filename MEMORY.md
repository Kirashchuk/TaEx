# Templars Exchange (TaeX) — план запуску та журнал ітерацій

Живий документ. Правила ведення:
- Кожна ітерація: виконане позначати `[x]` і дублювати в «Журнал ітерацій» з датою.
- Нові задачі, що виникають по ходу, — у «Backlog» або в відповідну фазу.
- Не видаляти виконане — історія має лишатися.

## Поточний стан (2026-07-06)

**Працює:**
- Контракти задеплоєні на Arc Testnet і e2e-верифіковані (`deployments/arc-testnet/manifest.json`): vault, registry, riskConfig, positionLedger, insuranceFund, oracleAdapter, settlementEngine. Ринок BTC-PERP, maxOracleAge=30s.
- Rust matcher (`services/exchange`): CLOB price-time priority, STP, pre-trade risk, журнал SHA-256, HTTP+WS API (`/v1/book`, `/v1/fills`, `/v1/orders` POST/DELETE, `/v1/risk`).
- Relay (`apps/relay-indexer`): settleFill з ідемпотентністю, receipt recovery; авто-discard протухлих філів (замість reconnect-петлі, що палила газ) — змерджено в main 2026-07-07 (04ddc36), relay перезапущено з новим кодом — фікс перевірено наживо (протухлий філ авто-discarded при replay, без витрат газу).
- Indexer: проєкція подій у Postgres, `/v1/accounts`, `/v1/reconcile`, Prometheus-метрики.
- Web (`apps/web`): підключення гаманця (wagmi), EIP-712 підпис ордерів, депозит/вивід колатералу, стрім книги/філів з matcher WS.
- Живий оракул Pyth Hermes (`scripts/run-testnet-oracle-live.ps1`), публікація кожні 25с (~0.001 USDC/публікація ≈ 3.5 USDC/добу).
- Газ: після торгової сесії 2026-07-07 — deployer ~0.21, relay ~0.24 USDC (оракул ~1.4 год запасу; моніторинг газу з Фази 0 досі критичний).
- Живий торговий цикл підтверджено (2026-07-07): open+close 2 лоти BTC-PERP за цінами Pyth, reconcile чистий. Мінімальний нотіонал ринку $10 (незмінний), лот 0.0001 BTC, тік $0.01.
- Модуль маркетмейкінгу (ADR-0005, розроблено 2026-07-07; ще НЕ задеплоєно і не запущено наживо): контракт `MakerVault` (LP-шари за NAV, 13 forge-тестів) + бот `apps/market-maker` (22 vitest) + `vault-ops.mjs` CLI + `DeployMakerVault.s.sol`. Див. «Фаза MM» нижче.

**Не працює / відсутнє:**
- Нижня панель UI (позиції, ордери, філи, сетлменти) — повністю хардкод демо-даних.
- AccountRisk: для реального акаунта показує лише колатерал; margin used/ratio/maintenance — «—».
- Графік — синтетичні свічки, не реальні дані.
- Немає keeper-сервісів: funding і ліквідації виконувались лише e2e-скриптами вручну.
- Cancel ордера в matcher БЕЗ автентифікації — будь-хто може скасувати чужий ордер.
- Оракул — ручний PS-скрипт без супервізії; помре — сетлменти стануть (maxOracleAge=30s).
- Немає моніторингу газу: оракул спалить баланс за ~7 годин і все зупиниться мовчки.
- Сервіси запускаються вручну окремими процесами, немає єдиного запуску стеку.

---

## План запуску

### Фаза 0 — Операційне розблокування (критичний шлях)
- [x] Поповнити газ deployer + relay (зроблено 2026-07-06, ~0.99 USDC кожен)
- [x] Єдиний скрипт запуску стеку: `scripts/start-stack.ps1` (Postgres → matcher → relay-indexer → oracle → web, health-чек кожного; `-SkipOracle/-SkipWeb/-Rebuild/-ForceOracle`), зупинка `scripts/stop-stack.ps1` — 2026-07-07
- [x] Оракул як супервізований процес: `scripts/oracle-supervisor.mjs` — автоперезапуск з backoff (перевірено kill'ом publisher), лог публікацій `.runtime/oracle-supervisor.log`, стоп без рестарту при exit 2 (низький баланс) — 2026-07-07
- [x] Моніторинг газу: `scripts/gas-status.mjs` (warn 0.30 / critical 0.05 USDC, exit 0/1/2), pre-flight у start-stack (оракул не стартує при critical без -ForceOracle), супервізор пише алерти в `.runtime/alerts.log` і стежить за балансом relay — 2026-07-07
- [x] Порядок поповнення газу: `docs/runbooks/gas-refill.md` (faucet.circle.com вручну / переказ з 0xa16A…7637, пастки, суми, дії після поповнення) — 2026-07-07

### Фаза 1 — Реальні дані в UI (щоб біржа виглядала і працювала як біржа)
- [x] BottomPanel: реальні позиції з relay `/v1/accounts/:address` + `/v1/market` (розмір, entry, mark, PnL, liq. price, margin ratio; математика в `useExchangeData.deriveMetrics` з юніт-тестами) — 2026-07-07
- [x] Matcher: `GET /v1/orders/{account}` (resting orders з remaining, тест у book.rs) + вкладка «Orders» з кнопкою Cancel — 2026-07-07
- [x] Recent fills: relay `/v1/fills?account=` з JOIN relay_transactions (settlement_status, settled_at) + панель Onchain settlements з лінками на Arcscan — 2026-07-07
- [x] AccountRisk: реальні margin used / ratio / maintenance / equity з позиції + oracle price; risk-метр з реальним відсотком — 2026-07-07
- [x] PriceChart: реальні свічки з Pyth Benchmarks (TradingView shim, `benchmarks.pyth.network`), робочі таймфрейми 1m–D, автооновлення 30с — 2026-07-07
- [x] Прибрано Demo-маркери: демо-книга, фейкові трейди, фейковий колатерал, фейкові 24h-статистики (тепер Pyth), фейковий баланс книги — 2026-07-07
- [x] Повна історія трейдів (всі акаунти, без фільтра по гаманцю) + CSV-експорт: `TradeHistory.tsx` (глобальний relay `/v1/fills`, розкладені maker/taker/total комісії, нотіонал, лінки на Arcscan, підсумок обсяг/комісії), хук `useAllFills`+`fetchAccount`; дві кнопки — Trades CSV (per-fill) і P&L by account CSV (обсяг+комісії+on-chain `realized_pnl` з position_projection, масштаб 1e6). Фронт-онлі (relay не чіпав), verified наживо через preview — 2026-07-08

### Фаза 2 — Keeper-сервіси (автономність протоколу)
- [x] Funding keeper: `apps/relay-indexer/scripts/keeper.mjs` — щогодинний `updateFunding` з індексом `clamp(преміум book mid vs oracle, ±maxFundingRate)×markPrice`; скип на протухлому оракулі та суб-центових дельтах — 2026-07-07
- [x] Liquidation keeper: скан relay `/v1/accounts` кожні 20с → `accountState()` → `liquidate()` при equity < maintenance; скип при протухлому оракулі — 2026-07-07
- [x] Газовий бюджет keeper'ів: окремий гаманець 0x9A9D…3405 (KEEPER_ROLE granted, 0.03 USDC), власні пороги в gas-status (warn 0.02/stop 0.005), телеметрія балансу в keeper.log — 2026-07-07
- [x] Сценарій bad debt: телеметрія insurance reserve (зараз 0.0417 USDC) + алерт при reserve <1% open notional; аналіз і процедура top-up (seed) в operations.md — покриття символічне, це зафіксовано — 2026-07-07

### Фаза MM — Маркетмейкінг-ваулт (ADR-0005, додано 2026-07-07)
- [x] ADR-0005 (`docs/adr/0005-market-maker-vault.md`): MakerVault (LP-шари) + operator EOA + бот; альтернативи (bot-only, EIP-1271) і trust-модель зафіксовані
- [x] Контракт `MakerVault.sol`: депозит/вивід за NAV (idle + equity оператора з `accountState`, кламп ≥0), `allocate` → `depositFor(operator)`, dead shares проти інфляційної атаки, ротація оператора лише з порожнім акаунтом; 13 forge-тестів зелені
- [x] Бот `apps/market-maker`: драбина котирувань навколо оракула, inventory skew, бюджет маржі (matcher-гейт не бачить відкриті ордери — бот сам обмежує сукупну експозицію), post-only clamp, cancel/replace у вікні ≤5с після публікації, персист ордерів для cancel-при-рестарті, cancel-all при протухлому оракулі; 22 vitest + typecheck зелені
- [x] Ops: `DeployMakerVault.s.sol`, `vault-ops.mjs` (status/deposit/withdraw/allocate/recall), `.env.example`, розділ в `docs/operations.md`
- [x] Згенерувати operator-keystore: `apps/market-maker/scripts/create-operator-wallet.mjs` → operator EOA `0x765a58cBBf6b0251fC9E22A8361c4ED84aCBf356`, keystore `.runtime/keystores/market-maker.json`, env `.runtime/market-maker.env` — 2026-07-08
- [x] Задеплоєно MakerVault на Arc Testnet: `0xe47Aa91e18CDf323a7AeF14334f5Bb2784010e4A` (деплой ~0.055 USDC), верифіковано на Arcscan (Blockscout, Pass), внесено в manifest.json (contracts.makerVault + roles.makerVaultOperator `0x765a58cB…f356`) — 2026-07-08
- [x] Посіяно LP-депозит 15 USDC з deployer → allocate 12 USDC на оператора → бот котирує 2×2 лоти навколо оракула; живий тейк-філ (trader A купив 2 лоти по best-ask 63514.74) settled он-чейн (operator -0.0002 BTC, trader +0.0002) — 2026-07-08
- [x] Виявлено+пофікшено: matcher DELETE cancel тепер вимагає підписаний `CancelOrder` (Фаза 3 змерджена паралельно) — бот кидав 415 на кожен requote; додано `signCancel` (EIP-712) у бот, 0 tick-error після фіксу, чисте перекотирування без накопичення ордерів — 2026-07-08
- [x] Результат: після одного тейку NAV 15.0→15.31, ціна шара 1.00→1.0206 (+2% LP): захоплено спред + напрямний PnL шорту (ціна впала 63.5k→62k) — 2026-07-08
- [x] **MakerVault v2 (self-custody, EIP-1271 через SignerRegistry) — 2026-07-09**: ваулт САМ є торговим акаунтом (колатерал під `address(this)`), бот підписує ордери/cancel session-ключем, делегованим через `approveSessionSigner`→SignerRegistry. Кастодіальну діру закрито: вкрадений session key лише торгує маржею до revoke, коштів вивести не може. Перенацілено на новий двигун 0xf0Aa. Контракт `MakerVault.sol` переписано (MANAGER_ROLE, allocate/deallocate, approve/revoke session signer, NAV=accountState(self); 14 forge-тестів). Matcher: `verify_cancel_delegated` — session key може і скасовувати (симетрично з place; golden-vector тест). Бот: `MM_TRADING_ACCOUNT`=ваулт, підпис ключем оператора. v2 = `0x0136253CA34aC94b1C3878836A2432656f995082` (Arcscan Pass), стара v1 `0xe47A…` розмотана і в manifest.supersededMakerVault. Живо доведено: делегований place + cancel (204) проти matcher'а.
- [ ] Слідкувати за газом relay: кожен філ бота = ~0.008 USDC settleFill (пов'язано з моніторингом газу Фази 0)
- [ ] (Опційно) LP-вкладка в web UI: deposit/withdraw/sharePrice

### Фаза 3 — Безпека API (до відкриття за межі LAN — обов'язково)
- [x] Автентифікація cancel: EIP-712 `CancelOrder(account,clientOrderId,timestamp)`, вікно ±120с; matcher верифікує підпис власника (golden-vector тест проти ethers), web підписує через wagmi — 2026-07-08
- [x] Rate limiting matcher: token bucket per-account + глобальний на place і cancel (5/с burst 10, 50/с burst 100; env-конфіг), 429 — 2026-07-08
- [x] Ревізія CORS/експозиції: matcher відмовляється стартувати на non-loopback без MATCHER_ALLOW_NONLOCAL=1; relay API біндиться на 127.0.0.1 (був 0.0.0.0 — діру закрито!); CORS permissive → allowlist; інваріант зафіксовано в threat-model.md — 2026-07-08
- [x] Періодичний reconcile: цикл у keeper кожні 10 хв + алерт у alerts.log при mismatches — 2026-07-08

### Фаза 4 — Повнота торгівлі
- [x] Market ордери: `TimeInForce::Ioc` в matcher (незматчений залишок відкидається, не resting) + UI кнопка Market (IOC зі слippage-межею ±1% від mark) — 2026-07-08
- [x] Post-only ордери: `post_only` в matcher (reject `PostOnlyWouldCross` якщо перетинає книгу) + UI — 2026-07-08
- [x] Trigger orders / TP-SL: `TriggerOrder` (Above/Below) у matcher, promote при перетині mark у risk-снапшоті (`note_mark`), `/v1/triggers` POST/GET/DELETE, replay у журналі; UI вкладка Trigger + панель Trigger orders з Cancel — 2026-07-08
- [x] Вибір % алокації: 25/50/75/100 рахує розмір з колатералу/IMR/ціни (лот-округлення) — 2026-07-08
- [x] **1-click trading (session keys)** — задеплоєно і доведено наживо (див. нижче)
  - [x] Контракт `SignerRegistry` (approveSigner/revokeSigner, MAX 30д) + SettlementEngine перевіряє `recovered==account || registry.isApproved`; редеплой engine на Arc (нова адреса `0xf0AaA582…77b7`, registry `0x649B6ae7…28D3`), ролі перенесено, manifest+shared+stack.env оновлено — 2026-07-08
  - [x] Matcher: `verify_delegated` приймає session-key підпис; делегації живляться подіями SignerRegistry через indexer (`signer_delegations`) → risk-снапшот (`approvedSigners`) — 2026-07-08
  - [x] Web: `useSessionKey` (ефемерний ключ у localStorage per browser+device) + `SessionKeyPanel` (Enable 7d / Revoke / залишок часу); ордери підписуються тихо session-key при активній сесії — 2026-07-08

### Фаза 5 — Надійність і онбординг
- [x] Верифікація контрактів у скані (arcscan.app = Blockscout): 7 базових 2026-07-07 + **новий SettlementEngine `0xf0AaA582…77b7` і SignerRegistry `0x649B6ae7…28D3` верифіковано 2026-07-08 (обидва Pass; `forge verify-contract --verifier blockscout --verifier-url https://testnet.arcscan.app/api/`, solc 0.8.30, optimizer 20000; engine constructor-args через `cast abi-encode`).**
- [x] Алерти на метрики: `scripts/metrics-alerter.mjs` (relay_enabled=0 / indexer_lag_blocks>50 / relay_failed_total↑) → `.runtime/alerts.log`, старт зі start-stack; перевірено наживо — 2026-07-08
- [x] Бекап журналу matcher: `scripts/backup-journal.ps1` (таймстемп + .sha256, -Prune), `pnpm journal:backup`, процедура відновлення в operations.md; бекап+verify перевірено — 2026-07-08
- [x] Інструкція для трейдерів: `docs/runbooks/trader-onboarding.md` (мережа, faucet, депозит, типи ордерів, 1-click, вивід, troubleshooting) — 2026-07-08
- [x] Прибрано tmp-скрипти (live-trade-session/verify-onchain/set-risk/take-quote) — 2026-07-08
- [ ] (Опційно) Другий ринок ETH-PERP
- [ ] (Опційно) Хостинг за межами LAN — тільки після Фази 3

---

## Журнал ітерацій

### 2026-07-06 — Ітерація 0: аналіз і план
**Виконано:**
- Повний аналіз кодової бази (контракти, matcher, relay/indexer, web, скрипти, docs).
- Підтверджено поповнення газу: deployer 0.989, relay 0.992 USDC (блокер минулої сесії знято).
- Створено цей план.

**Знайдено нового:**
- Cancel без автентифікації (діра, Фаза 3).
- BottomPanel/PriceChart/частина AccountRisk — чистий хардкод (Фаза 1).
- Funding/liquidation живуть лише в e2e-скриптах, keeper'ів немає (Фаза 2).
- Немає GET-endpoint відкритих ордерів у matcher (Фаза 1).
- Оракул спалює ~3.5 USDC/добу — поточного балансу на ~7 годин (Фаза 0).

**Додано пізніше цього ж дня:** задача «1-click trading через session key на 7 днів» (Фаза 4) — запит користувача; вимагає редеплою SettlementEngine, бо і контракт, і matcher жорстко звіряють підпис з `order.account`.

**Наступний крок:** Фаза 0 — єдиний запуск стеку + супервізія оракула + моніторинг газу.

### 2026-07-07 — Ітерація: relay більше не палить газ на протухлих філах
**Виконано:**
- `apps/relay-indexer/src/relay.ts::onFill`: перед claim — якщо `min(maker.expiry, taker.expiry) <= now`, рядок у relay_transactions позначається `discarded` з помилкою `settlement deadline <N> expired before submission`, settleFill не викликається. Раніше кожен WS-reconnect повторно сабмітив протухлий філ зі статусу 'failed', SettlementEngine ревертив — 2026-07-06 так згоріло ~0.002 USDC, зупиняли вручну через `UPDATE status='discarded'`.
- Юніт-тести в `relay.test.ts` (фейкова БД + фейковий контракт): протухлий філ → discarded без claim і без settleFill; свіжий філ → сабмітиться і підтверджується. `pnpm --filter @templars/relay-indexer test` — 5/5 зелені, typecheck чистий.
- Змерджено в main (04ddc36) і запушено на origin 2026-07-07; разом пішов і незапушений коміт 9de3c6a (oracle/LAN).
- Relay перезапущено 2026-07-07 ~10:44 (він взагалі не працював після інциденту 06.07 23:44): збілджено dist, запущено `node dist/main.js` з env з `.runtime/stack.env`, логи `.runtime/relay-final5.*`. Health/ready ок, relayEnabled=true. Перевірка в БД: протухлий філ з інциденту авто-discarded з помилкою `settlement deadline … expired before submission`, підсумок relay_transactions: 3 confirmed / 7 discarded, жодного failed. Err-лог порожній — reconnect-петлі немає.
- Помічено: oracle-процес не знайдено серед запущених (останні записи в oracle-live4-логах — 07.07 ~10:35); якщо оракул мертвий, нові сетлменти впадуть по maxOracleAge=30s. Це Фаза 0 (супервізія оракула).

### 2026-07-07 — Ітерація: перший повний живий торговий цикл на цінах Pyth
**Виконано:**
- Повний цикл на Arc Testnet: депозити 0.70 USDC × 2 трейдери → open 2 лоти (0.0002 BTC) @ $63,124.70 (жива ціна Pyth, seq ~105) → close reduce-only за тією ж ціною → reconcile ok, vault solvent. Обидва сетлменти через relay (matchSequence 7 і 8). Комісії ~0.0088 USDC/трейдер пішли в insurance fund.
- Діагностовано ланцюг ревертів settleFill (симуляції + debug_traceTransaction + бісекція мутаціями):
  1) `OracleInvalid` — сетлмент приземлився через 80с після публікації (RPC-тротлінг при 1с-полінгу; ліки: полінг 3с + retry-вікна);
  2) `InvalidFill` — кількість не кратна lotSize=1e14 (0.0001 BTC);
  3) `InvalidFill` — **нотіонал < $10**: `NOTIONAL_SCALE=1e30` (нотіонал в atomic USDC), `market.minNotional=1e7=$10` — і він НЕзмінний (MarketRegistry не має updateMarket). Один лот @ ~$63k = $6.3 < $10 → мінімум 2 лоти.
- Матчер приймає ордери лише при risk-снапшоті ≤5с (updatedAt = publishTime оракула) → розміщення тільки у вікні ~4с після публікації; у скрипті — retry-петля.
- Маржа: тимчасово IMR 5%/MMR 3% (setConfig 0xac2d7a97…) щоб 2 лоти влізли в депозити, після закриття повернуто 10%/6% (0x9d162f23…).
- Стан: oracle live (25с), relay 0.236, deployer 0.211 (~1.4 год оракула), UI на http://192.168.110.26:5173.

**Знайдено нового:**
- Мінімальний торговий розмір ринку: 2 лоти ≈ $12.6+ нотіоналу, маржа при 10% IMR ≈ 1.28 USDC + комісії — фактичний мінімальний депозит трейдера ~1.4 USDC (Фаза 5, онбординг-інструкція).
- Вікно прийому ордерів 4с (снапшот ≤5с при оракулі кожні 25с) — для UI-трейдингу це буде постійний біль; вартує або частіший оракул, або пом'якшення порога в matcher (Фаза 1/4).

### 2026-07-07 — Ітерація: модуль маркетмейкінг-ваулта (розробка)
**Виконано:**
- ADR-0005: обраний дизайн — MakerVault-контракт + operator EOA + off-chain бот. Ключове обмеження: і matcher, і SettlementEngine вимагають `ecrecover == order.account` → торговий акаунт мусить бути EOA; контрактний акаунт (EIP-1271) відкладено до редеплою SettlementEngine (синергія з session keys Фази 4).
- `contracts/src/MakerVault.sol` + 13 тестів (`MakerVault.t.sol`), повний сьют контрактів 27/27. NAV читається з `SettlementEngine.accountState(operator)` — при протухлому оракулі депозити/виводи fail-closed.
- `apps/market-maker` (новий workspace-пакет): чиста логіка `quoting.ts`/`reconcile.ts`/`inventory.ts` покрита 22 тестами; `main.ts` — цикл 2с (публічний RPC тротлить 1с-полінг), розміщення тільки у вікні свіжості risk-снапшота, expiry-renew до протухання (протухлі ордери в книзі НЕ вмирають і генерують discard-філи), STP matcher'а робить двобічне котирування безпечним.
- Ops: деплой-скрипт, CLI `vault-ops.mjs`, `.env.example`, розділ у `docs/operations.md`. `pnpm typecheck` і всі тести воркспейсу зелені.

**Знайдено нового:**
- Matcher-гейт маржі ігнорує відкриті ордери → без власного бюджету експозиції бот міг би генерувати філи, що ревертяться по `InsufficientMargin` і палять газ relay (враховано в боті).
- `CollateralVault.depositFor` дозволяє контракту фундувати чужий exchange-акаунт — це і є легальний місток LP-коштів до operator EOA; зворотний шлях — `withdraw(amount, makerVault)` від оператора.

**Наступний крок:** Фаза MM — keystore оператора, деплой, LP-посів, живий запуск бота (див. чекбокси фази).

### 2026-07-09 — Ітерація: MakerVault v2 (self-custody, кастодіальну діру закрито)
**Виконано:**
- Переписано `MakerVault.sol` під self-custody: ваулт САМ — торговий акаунт. Колатерал під `address(this)` (`allocate`→`depositFor(self)`, `deallocate`→`collateralVault.withdraw(self)`), NAV=`accountState(self)`, `approveSessionSigner`/`revokeSessionSigner`→SignerRegistry, MANAGER_ROLE для казначейства/ключів, перший депозит oracle-незалежний. 14 forge-тестів; повний сьют 31/31.
- Matcher: `domain.rs::verify_cancel_delegated` + обидва cancel-шляхи в `api.rs` — делегований session key може і скасовувати (симетрично з place). Golden-vector тест (ethers). Rust 18/18. Перебілджено release, стек піднято з новим бінарником.
- Бот: `MM_TRADING_ACCOUNT`=ваулт; `this.account` (ваулт) відокремлено від `this.wallet` (session key) — підпис ордерів/cancel від імені ваулта. 22 vitest + typecheck. `.env.example`, `vault-ops.mjs` переписані під v2 (deallocate/approve-signer/revoke-signer, статус читає self).
- **Жива міграція** (стек падав кілька разів через рестарти сесії, щоразу піднімав `start-stack.ps1`):
  1. Розворот позиції оператора проти trader A (reduce-only×2, `flatten-operator.tmp.mjs`).
  2. **Знайдено блокер**: `settleFill` ревертив `InsufficientCollateral` (0x3a23d825) у `settlePnl` — закриття шорту дало прибуток +0.286 USDC, а insurance fund мав лише 0.05, тож не міг профінансувати переможця до збору втрати. Це передумова роботи ММ узагалі (будь-який закривний філ з PnL). Засідано фонд `InsuranceFund.seed(2 USDC)` (permissionless) з deployer.
  3. Оператор recall 12.14 USDC → стара v1; deployer LP-withdraw усі 15.14 (публікація свіжого оракула+вивід в одному процесі, бо scrypt-розшифровка keystore з'їдала 30с вікно свіжості).
  4. Задеплоєно v2 `0x0136253CA34aC94b1C3878836A2432656f995082` (новий двигун+SignerRegistry, ~ forge script), Arcscan Pass. approveSessionSigner(operator, 30d) + deposit 15 + allocate 12 (жоден крок не потребує оракула).
  5. Бот запущено з `MM_TRADING_ACCOUNT`=v2 — котирує 2×2 як ваулт, ордери прийняті (делегація через relay→risk-snapshot→matcher). Делегований cancel доведено прямо: оператор-підпис cancel ордера ваулта → 204, ордер знято.
- v2 статус: NAV 15.0, 12 USDC колатералу **під адресою ваулта**, session signer=оператор. Кастодіальну діру закрито.

**Знайдено нового:**
- Перенесені позиції зберігають `lastFundingIndex` старого двигуна; новий двигун має інший fundingIndex → перший тач застосовує funding-дельту (тут дрібну, але треба вирівнювати keeper'ом при редеплої). Зафіксовано в operations.md/ADR.
- Стара v1 (`0xe47A`) лишається задеплоєною але розмотана (тільки dead-shares residual); у manifest як `supersededMakerVault`.
- tmp-скрипти міграції: `flatten-operator`, `migrate-oldvault`, `seed-v2`, `test-delegated-cancel`, `take-quote` (.tmp.mjs, untracked) — прибрати (Фаза 5).

**Наступний крок:** моніторинг relay-газу під філи бота; опційно LP-вкладка в UI.

### 2026-07-08 — Ітерація: маркетмейкінг-ваулт запущено наживо
**Виконано:**
- Operator EOA `0x765a58cBBf6b0251fC9E22A8361c4ED84aCBf356` (keystore `.runtime/keystores/market-maker.json`, `create-operator-wallet.mjs`). Користувач поповнив газ: deployer ~10, relay ~5, keeper ~1.2, operator ~1 USDC.
- Задеплоєно `MakerVault` = `0xe47Aa91e18CDf323a7AeF14334f5Bb2784010e4A` (forge script, ~0.055 USDC), верифіковано на Arcscan (Blockscout, Pass — конструктор abi-encoded 5 адрес). Внесено в manifest (`contracts.makerVault`, `roles.makerVaultOperator`).
- LP-посів: deposit 15 USDC з deployer → 15 шарів (перший депозит, 1000 dead shares спалено), allocate 12 USDC → operator exchange collateral. Бот запущено з operator keystore — котирує 2 рівні × 2 лоти обабіч оракула.
- Живий тейк проти бота (`take-quote.tmp.mjs`): trader A купив 2 лоти по best-ask 63514.74, settled он-чейн — operator −0.0002 BTC, trader +0.0002. Relay сетлмент через keeper-фандинг маржі трейдера (keeper nonce, не deployer — deployer зайнятий оракулом).
- **Результат ваулта:** ціна впала 63.5k→62k, шорт оператора в прибутку → NAV 15.0→15.31, ціна шара 1.00→**1.0206 (+2% LP)**. Захоплено спред + напрямний PnL.

**Знайдено+пофікшено:**
- Matcher DELETE `/v1/orders/{acc}/{id}` тепер вимагає JSON-тіло з підписаним `CancelOrder` (Фаза-3 безпека змерджена паралельно, `SignerRegistry` з'явився в конструкторі SettlementEngine у коді — але задеплоєний двигун 0x3571 ще СТАРИЙ, редеплою не було; MakerVault чіпає лише `accountState`, тож сумісний). Бот кидав 415 на кожен requote → додано `signCancel` (EIP-712) у `orders.ts`/`matcher.ts`/`main.ts`, ребілд. Після фіксу: 0 tick-error, чисте перекотирування, книга не накопичує ордери (рівно 2+2). 22 vitest + typecheck зелені.

**Наступний крок:** доробити відкриті чекбокси Фази MM (моніторинг газу relay під філи бота; опційно LP-вкладка в UI). tmp-скрипт `apps/market-maker/scripts/take-quote.tmp.mjs` — оформити або видалити (Фаза 5).

### 2026-07-07 — Ітерація: верифікація контрактів у скані
**Виконано:**
- Усі 7 контрактів верифіковано на arcscan.app і підтверджено незалежно через API сканера (`is_verified=true`): SettlementEngine, CollateralVault, MarketRegistry, RiskConfig, PositionLedger, InsuranceFund, TestnetOracleAdapter.
- Метод: `forge verify-contract --verifier blockscout --verifier-url https://testnet.arcscan.app/api/`. Компілятор `v0.8.30+commit.73712a01`, optimizer on / runs=20000, via_ir — підхоплюються з `contracts/foundry.toml` (запуск із `--root contracts`).
- Constructor-аргументи взято з broadcast-файлу деплою (`contracts/broadcast/DeployArcPerp.s.sol/5042002/run-latest.json`), ABI-кодовано через `cast abi-encode`. Аргументи звірені з on-chain (deployer/усі ролі 0x72CA…74A3E, relay 0xA3d8…3F9B, USDC 0x3600…0000, oracle floor 1e17).

**Знайдено нового:**
- arcscan.app — інстанс **Blockscout** (є `/api/v2/smart-contracts/…` і Etherscan-сумісний `/api?module=contract`). Верифікація через forge працює без API-ключа.

### 2026-07-07 — Ітерація: Фаза 0 закрита (операційне розблокування)
**Виконано:**
- `scripts/start-stack.ps1` / `stop-stack.ps1`: єдиний запуск Postgres → matcher → relay-indexer → oracle → web з health-чеком кожної стадії, PID-трекінг у `.runtime/stack-pids.json`. Перевірено наживо (стек піднято `-SkipOracle`, всі health зелені; web на http://192.168.110.26:5173).
- `scripts/oracle-supervisor.mjs`: супервізія publisher'а — автоперезапуск з експоненційним backoff (перевірено: kill publisher → рестарт за 5с), таймстемпований лог публікацій, стоп БЕЗ рестарту при exit 2 (баланс < ORACLE_MIN_BALANCE_WEI, дефолт піднято до 0.05 USDC), моніторинг балансу relay кожні 5 хв з алертом у `.runtime/alerts.log`.
- `scripts/gas-status.mjs`: перевірка балансів deployer/relay через plain JSON-RPC (без залежностей), пороги GAS_WARN_WEI=0.30/GAS_STOP_WEI=0.05 USDC, exit 0/1/2; вбудовано як pre-flight оракула в start-stack. `pnpm gas:status`.
- `docs/runbooks/gas-refill.md`: процедура поповнення (faucet вручну, переказ від користувача), пастки Arc (газ з ERC-20 балансу, estimateGas, спільний nonce deployer), рекомендовані суми. operations.md оновлено.
- Смоук оракула наживо: 2 публікації (seq 180–181, gasUsed ~47.9k) + рестарт-тест; потім зупинено для економії газу.

**Стан газу:** deployer 0.136, relay 0.236 USDC — обидва у warning. Оракул на добу роботи потребує ~4 USDC: **потрібне ручне поповнення користувачем** (runbook готовий).

**Гардкод-фікси по ходу:** PS 5.1 читає .ps1 без BOM як ANSI → скрипти тільки ASCII; Start-Process вимагає квотування аргументів з пробілами (шлях репо містить пробіли) і не приймає порожній ArgumentList.

**Наступний крок:** Фаза 1 — реальні дані в UI.

### 2026-07-07 — Ітерація: Фаза 1 закрита (реальні дані в UI)
**Виконано:**
- Matcher: `GET /v1/orders/{account}` — resting orders акаунта (side/quantity/remaining/limitPrice/expiry/reduceOnly), case-insensitive, тест. `i128_string` тепер pub(crate).
- Relay: `GET /v1/market` (markPrice+publishTime з оракула, IMR/MMR з riskConfig, openInterest з проєкції); `/v1/fills` — фільтр `?account=` (maker або taker) + JOIN relay_transactions → settlement_status/settled_at.
- Web: новий hook-модуль `useExchangeData.ts` (market/account/openOrders/accountFills + `deriveMetrics` — PnL, equity, margin used/maintenance, margin ratio, liq price для long/short; 4 юніт-тести). BottomPanel повністю переписаний (вкладки Positions/Orders з Cancel, панелі Recent fills + Onchain settlements з реальними статусами). AccountRisk — реальні метрики. PriceChart — свічки Pyth Benchmarks з робочими таймфреймами. MarketStrip — 24h change/high/low з Pyth, OI з relay, oracle age. OrderBook — чесні empty-стани і реальний bid/ask баланс. RecentTrades — без фейкового фолбеку, seed з matcher `/v1/fills`.
- `config.ts`: дефолти через vite-проксі (`/matcher-api`, `/relay-api`, ws по location.host) + адреси контрактів з нового `ARC_TESTNET_DEPLOYMENT` у shared — web працює на localhost і LAN без env. **При редеплої SettlementEngine (Фаза 4) оновити ARC_TESTNET_DEPLOYMENT і manifest!**
- OrderTicket: лимітна ціна слідує за mark до першого ручного редагування.
- Перевірено: повний typecheck воркспейсу, rust 9/9, web 6/6, relay 5/5; UI наживо через preview (реальні числа в стрипі, графік рендериться, порожня книга чесна).

**Наступний крок:** Фаза 2 — keeper-сервіси.

### 2026-07-07/08 — Ітерація: Фаза 2 закрита (keeper-сервіси)
**Виконано:**
- Окремий keeper-гаманець `0x9A9D1F974415f2C6ce2c90d32Ad3896134063405` (keystore `.runtime/keystores/keeper.json`, env `.runtime/keeper.env`): `create-keeper-wallet.mjs` + `setup-keeper.mjs` (grantRole 0x1b28382c…, funding 0.03 USDC 0xffc9076d…). Окремий ключ = чистий газовий облік і жодних nonce-гонок з оракулом на deployer.
- `apps/relay-indexer/scripts/keeper.mjs` (`pnpm keeper`): funding-цикл (щогодини, преміум-семпли book mid vs oracle щохвилини), liquidation-цикл (20с, relay `/v1/accounts` → accountState → liquidate), телеметрія (5 хв: газ keeper, insurance reserve, open notional; алерти в alerts.log). Стартує зі start-stack автоматично при наявності keeper.env (`-SkipKeeper` вимикає).
- Relay: новий `GET /v1/accounts` (список акаунтів з розміром позиції і колатералем).
- gas-status: keeper-гаманець з власними порогами (warn 0.02/stop 0.005) — щоб малий бюджет keeper'а не тригерив critical і не блокував старт оракула.
- Перевірено наживо: keeper стартував, телеметрія пише (reserve 41676 atomic = 0.0417 USDC), funding коректно скипнув на протухлому оракулі (age 17778s), сканер ліквідацій пройшов по 4 акаунтах (усі size 0 — no-op). Relay 5/5 тестів.
- operations.md: секція «Keeper services» (setup, семантика funding-індексу, умови ліквідації, bad-debt покриття + InsuranceFund.seed()).

**Не зроблено (свідомо):** живий ліквідаційний дриль (потребує оракул + недомаржинована позиція ≈ 0.05+ USDC газу) — відкладено до поповнення газу користувачем; логіка liquidate() доведена раніше в e2e-risk-arc-testnet.mjs, keeper викликає той самий метод.

**Наступний крок:** Фаза 3 — безпека API.

### 2026-07-08 — Ітерація: Фаза 3 закрита (безпека API)
**Виконано:**
- Cancel-автентифікація: `SignedCancel` + `verify_cancel`/`cancel_digest` у domain.rs (typehash `CancelOrder(address account,bytes32 clientOrderId,uint256 timestamp)`, той самий EIP-712 домен що й ордери); DELETE тепер вимагає JSON body `{timestamp, signature}`. Golden-вектор згенеровано ethers.js і закріплено в тесті — digest збігається байт-в-байт. Web: cancel підписується через wagmi signTypedData (`cancelTypes` у shared).
- Rate limiting: `RateLimiter` (token bucket per-account + глобальний, prune при 10k ключів) на place/cancel; ліміти з env. Причина ключа "account, не IP": за vite-проксі всі запити з 127.0.0.1.
- Експозиція: **relay API слухав 0.0.0.0 — закрито** (hostname 127.0.0.1, override API_HOST); matcher ensure loopback bind (override MATCHER_ALLOW_NONLOCAL=1); CORS matcher permissive → allowlist (MATCHER_CORS_ORIGINS, дефолт локальні dev-origins). Інваріант описано в threat-model.md («Network exposure invariant»).
- Reconcile-cron: у keeper.mjs (RECONCILE_INTERVAL_SECONDS=600), алерт при mismatches, лог recovered.
- Живі перевірки на запущеному стеку: сміттєвий підпис → 401; без body → 415; burst 15 cancel → 429; Origin evil.example → без ACAO; Origin 127.0.0.1:5173 → ACAO ок; netstat: relay тільки 127.0.0.1:8787. Rust 13/13 (нові: digest-вектор, verify_cancel вікно+підробка, rate limiter, API 401), web 6/6, relay 5/5.

**Наступний крок:** Фаза 4 — повнота торгівлі (market/post-only/TP-SL/алокація/1-click session keys).

### 2026-07-08 — Ітерація: Фаза 4 закрита (повнота торгівлі + 1-click session keys)
**Виконано:**
- Matcher типи ордерів: `TimeInForce::Ioc` (market — залишок відкидається), `post_only` (reject при перетині), `TriggerOrder`/`note_mark` (TP-SL, promote при перетині mark з risk-снапшоту), `/v1/triggers` POST/GET/DELETE + replay. Rust 17/17.
- Web OrderTicket переписано: 4 типи (Limit/Market/Post only/Trigger), реальна алокація 25/50/75/100 (розмір з колатерал/IMR/ціна, лот-округлення), trigger-напрям, панель Trigger orders у BottomPanel з Cancel.
- **1-click session keys — повний вертикальний зріз, доведено наживо:**
  - `SignerRegistry.sol` (approveSigner/revokeSigner, cap 30д) + SettlementEngine `_validateOrder` = `recovered==account || registry.isApproved`. Forge 30/30 (нові: session settles, expired/revoked rejected, input validation).
  - **Редеплой engine на Arc**: SignerRegistry `0x649B6ae7…28D3` (tx 0xca8a72e8), новий SettlementEngine `0xf0AaA582…77b7` (tx 0xa06987b4), `RedeployEngineSignerRegistry.s.sol` перенесла SETTLEMENT_ROLE (ledger+fund) на новий engine, repoint vault risk hook, revoke старого — верифіковано on-chain. Старий engine `0x3571bab2…` → `supersededSettlementEngine`. manifest.json + shared `ARC_TESTNET_DEPLOYMENT` + stack.env (SETTLEMENT_ENGINE + SIGNER_REGISTRY) оновлено. Позиції/колатерал перенеслися (ledger/vault незмінні), fundingIndex скинувся 0 (був 0).
  - Matcher `verify_delegated` (AccountOrDelegate) + replay `TrustJournal`; делегації: indexer подій SignerRegistry → `signer_delegations` → relay risk PUT `approvedSigners` → matcher `delegations` map. Rust-вектор session-key підпису.
  - Web `useSessionKey` (ефемерний ключ localStorage per browser+device) + `SessionKeyPanel` (Enable 7d → одна tx approveSigner → тихий підпис; Revoke; залишок часу). OrderTicket підписує session-key при активній сесії.
  - **Наскрізний live-доказ** (`e2e-session-key-arc-testnet.mjs`): approve on-chain → indexer→relay→matcher → matcher ПРИЙНЯВ ордер підписаний session-key (200) → owner-cancel (204) → revoke. status:passed.
- Прибрано 4 tmp-скрипти (live-trade-session/verify-onchain/set-risk/take-quote) — Фаза 5 частково.
- threat-model.md: секції «Network exposure invariant» (Фаза 3) і «1-click trading session keys» (blast radius = лише маржа до expiry/revoke, не withdraw).

**Ключова знахідка (у пам'ять [[arc-testnet-gas-quirks]]):** Arc base fee НЕ завжди 20 gwei — стрибнув до 73 gwei на кілька хв 2026-07-08; усі 21-gwei tx (оракул/keeper/relay/e2e) зависли в мемпулі до спаду. Симптом: pending>latest без реверту. Діагностувати `getBlock('latest').baseFeePerGas` перед тим як шукати баг коду.

**Гардкод-фікси по ходу:** forge не в PATH → встановлено stable у `~/.foundry/bin` (1.5.1) + vendored `.tools/foundry` (1.7.1); stack.env містить шляхи з пробілами (не сорсити в bash — читати grep+cut); matcher journal cut-over при зміні engine domain (архівовано `matcher-final.pre-engine-redeploy-*.jsonl`, replay тепер TrustJournal); e2e retry: усі 422 retryable (делегація пропагує через indexer→relay lag), reduce-only sell щоб пройти risk-гейт незалежно від маржі.

**Наступний крок:** Фаза 5 — алерти метрик, бекап журналу+відновлення, онбординг-інструкція трейдера.

### 2026-07-08 — Ітерація: Фаза 5 закрита (надійність і онбординг) — ПЛАН ЗАПУСКУ ВИКОНАНО
**Виконано:**
- `scripts/metrics-alerter.mjs`: полінг relay/matcher `/metrics`, алерт у `.runtime/alerts.log` при relay_enabled=0 / indexer_lag>50 / relay_failed_total↑ (once-on-transition + recovery-лог); старт зі start-stack. Перевірено наживо (relay_enabled=1, lag=0, failed=0).
- `scripts/backup-journal.ps1` + `pnpm journal:backup`: таймстемп-копія journal + .sha256, -Prune N. Перевірено: бекап 144KB, checksum match. Процедура відновлення в operations.md (stop → verify → copy → start; matcher replay на бут).
- `docs/runbooks/trader-onboarding.md`: повний онбординг (Arc network, faucet, депозит, 4 типи ордерів, алокація, 1-click session key, вивід, troubleshooting з газовим спайком).
- operations.md: секції Monitoring/alerts і Journal backup&restore.
- tmp-скрипти прибрані (Фаза 4).

**Стан:** усі 6 фаз плану запуску (0–5) закриті. Опційне (ETH-PERP, зовнішній хостинг) лишається в backlog. Стек піднімається одним `scripts/start-stack.ps1` (postgres→matcher→relay→keeper→metrics-alerter→web) + супервізований оракул.

**Незавершений хвіст (не блокує запуск):** новий SettlementEngine/SignerRegistry потребують верифікації в Arcscan; orphaned session-key делегації в БД від крешнутих e2e-ранів (нешкідливі, expire 7д); користувач паралельно будує web TradeHistory (useAllFills/fetchAccount/TradeHistory.tsx — його гілка, не чіпав).

### 2026-07-08 — Ітерація: повна історія трейдів у UI + CSV-експорт
**Виконано (на запит користувача, доповнює Фазу 1):**
- `apps/web/src/components/TradeHistory.tsx` (новий) — секція «Trade history · All accounts» під BottomPanel, БЕЗ фільтра по гаманцю. Тягне `useAllFills()` = relay `GET /v1/fills` (без `?account`). Колонки: час, ціна, розмір BTC, нотіонал, maker, taker, maker fee / taker fee / total fee, лінк на сетлмент-tx (Arcscan), статус. Підсумок: к-сть трейдів, обсяг BTC/USDC, сумарні комісії.
- Хуки в `useExchangeData.ts`: `useAllFills()` (refetch 15с) + `fetchAccount(addr)` (для realized PnL).
- CSV-експорт, дві кнопки (клієнтський Blob-download):
  1. **Trades CSV** — per-fill: match_sequence, settled_at, market, price_usdc, quantity_btc, notional_usdc, maker, taker, maker_fee_usdc, taker_fee_usdc, total_fee_usdc, block_number, settlement_status, settlement_tx.
  2. **P&L by account CSV** — per-account: trades, volume_btc/usdc, maker/taker/total fees, **realized_pnl_usdc** (з on-chain `position_projection` через `/v1/accounts/:addr`, масштаб `magnitude=closing×|Δprice|/NOTIONAL_SCALE(1e30)` = atomic USDC 1e6), current_size_btc, entry_price_usdc.
- Вписано `<TradeHistory />` у `App.tsx`, стилі `.trade-history/.history-*` у `styles.css`.
- **Фронт-онлі**: жодних змін у relay/matcher (використав наявний `/v1/fills`) — свідомо, щоб не зіткнутися з паралельною сесією, що редагувала бекенд.

**Верифікація (жива, preview на 5173):** web typecheck зелений; панель рендерить усі 6 філів; перший рядок = MM-філ (maker `0x765a…f356`, seq 9, ціна 63514.74, комісії 0.0025/0.0064/0.0089, tx→Arcscan); підсумок Fees 0.0434 USDC; консоль 0 помилок; Trades CSV перший рядок звірено на живих даних; P&L-ендпойнт віддає `realized_pnl` (оператор MM=0, бо позиція ще відкрита — realized книжиться при закритті).

**Стан:** зміни в робочому дереві (`TradeHistory.tsx`, `useExchangeData.ts`, `App.tsx`, `styles.css`) НЕ закоммічені (чекають рішення користувача про коміт; ризик, що паралельна сесія змете їх у свій коміт).

---

### 2026-08-03 — Ітерація: нейминг проєкту (Arc прибрано з назви)
**Причина:** Arc Brand Guidelines / Partner Toolkit просять не вставляти назву мережі у власну назву продукту, а згадувати її поруч («MerchantHub now supports Arc Network», не «Arc MerchantHub»). «Templars Arc Exchange» — композитний знак із чужою маркою: не реєструється, ризик implied endorsement, і прив'язує бренд до одного чейну.

**Канон:** назва — **Templars Exchange**, скорочено **TaEX**. Позиціювання поруч — *perpetual exchange built on Arc*.

**Виконано (коміт c7af5cf, запушено в origin/main):**
- `TaEX_Perpetual_Exchange.pptx` слайд 1: підзаголовок «Templars Arc Exchange» → «Templars Exchange»; блерб → «A perpetual futures exchange **built on Arc**, with deterministic offchain matching…». Метадані `docProps/core.xml` були плейсхолдером `PptxGenJS Presentation` → назва проєкту + Templars Labs. Дек тепер трекається git'ом (був untracked).
- `README.md` h1 → `Templars Exchange (TaEX) — perpetual exchange built on Arc`
- `apps/web/index.html` `<title>` + meta description → назва + TaEX + built on Arc
- `specs/001-arc-testnet-perp-dex/spec.md` h1 → `Templars Exchange (TaEX) — Arc Testnet MVP`

**НЕ чіпав (свідомо):** EIP-712 domain `name: "Templars Exchange"` у `contracts/src/SettlementEngine.sol:100`, `services/exchange/src/domain.rs:191`, `packages/shared/src/index.ts:87` — частина підпис-домену задеплоєного движка, зміна зламала б усі підписи. Описові згадки Arc (Arc Testnet, Arcscan, «on Arc», chain 5042002, `scripts/deploy-arc-testnet.ps1`, `arc:check`, `DeployArcPerp.s.sol`) — nominative use, дозволено.

**Другий дек (коміт d393691):** з'явилася скорочена 12-слайдова версія під 3-хвилинний пітч (об'єднані access+liquidity, немає platform-fit / execution-model / maker-vault слайдів). Назва в ній була вже чиста, але блерб — старої редакції без «built on Arc»; дописано. Закомічено як `TaEX_Perpetual_Exchange_pitch.pptx` поряд із повним `TaEX_Perpetual_Exchange.pptx` (16 слайдів). У пітч-деку **немає `docProps` взагалі** — плейсхолдера PptxGenJS нема, але й назви у властивостях файлу теж; PowerPoint підставить при першому збереженні.

**Лишилось (тільки вручну):**
- Локальна папка `C:\Templars ArcExchange TaeX` досі містить «ArcExchange» — публічно не видно, але перейменування зачепить усі абсолютні шляхи в скриптах/env/keystore. GitHub-репо `Kirashchuk/TaEx` уже чистий.
- ~~Нетрекований `TaEX Perpetual Exchange.pptx` у корені репо~~ — видалено 2026-08-03 (застаріла копія пітч-деку без «built on Arc», md5 `fd5a779…`; бекап у скретчпаді сесії). У корені лишилися рівно два деки, обидва трековані.
- ~~У пітч-деку немає `docProps`~~ — додано 2026-08-03. Пітч-дек експортований з Google Slides (`x-fontdata`/`obfuscatedFont` у Content_Types), тому docProps не було зовсім. Дописано `docProps/core.xml` + override в `[Content_Types].xml` + `rIdCoreProps` у `_rels/.rels`. Перевірено: validate.py PASSED, python-pptx читає title/author, LibreOffice рендерить усі 12 слайдів.

**Верифікація:** `validate.py --original` → All validations PASSED; слайд 1 відрендерено (LibreOffice → pdftoppm), текст не переповнює бокс; grep по всьому деку — жодної згадки Arc у позиції назви.

---

## Відкриті задачі і відомі проблеми (станом на 2026-07-09)

### Нова задача — харденінг matcher проти несетлибельних ордерів (пріоритет: високий)
- [ ] **Matcher має відхиляти суб-лот і суб-minNotional ордери в `place()` наперед.** Зараз matcher НЕ перевіряє кратність лоту (lotSize=1e14) і minNotional ($10=1e7 atomic), бо це on-chain-інваріанти. Тому ордер на 0.00005 BTC (пів-лота, $3.15) matcher приймає і матчить, але `settleFill` реверне `InvalidFill` → філ ніколи не сетлиться, relay ретраїть і палить газ. **Виявлено 2026-07-09** (користувач торгував 0.00005 з UI). Тимчасово прикрито guard'ом у web (`OrderTicket.placeOrder`, коміт c788890) — але це лише клієнт; прямий виклик API все ще створює отруйний філ. **Фікс:** у `place()` (services/exchange/src/api.rs) додати перевірку `quantity.abs() % LOT_SIZE == 0` і `notional >= MIN_NOTIONAL` (mark є в risk-снапшоті). Потребує rebuild+restart matcher.

### Відомі проблеми / підводні камені (тримати в голові)
1. **Relay падає/палить газ на несподіваних ревертах settleFill під час recovery.** Фікс 04ddc36 авто-discard'ить лише ПРОТУХЛІ філи; філи що реверять з іншої причини (InvalidFill суб-лот, engine-mismatch підпис після редеплою, replacement-fee) лишаються `failed` і ретраяться на кожному рестарті/replay → crash-loop і витік газу. Ручний фікс: `UPDATE relay_transactions SET status='discarded' WHERE status='failed'`. **TODO:** relay має discard'ити (не ретраїти вічно) на перманентних ревертах.
2. **Веб серіалізував `nonce`/`expiry` як рядки** → matcher (u64) віддавав 422 «invalid type: string, expected u64» → у UI «Order rejected» для ВСІХ веб-ордерів. Фікс 479ffb2 (числа). Пильнувати інші u64-поля при змінах wire-формату.
3. **Редеплой engine — небезпечний cut-over.** Матчер-журнал треба архівувати (старі підписи під старий EIP-712 domain не верифікуються → replay-падіння, тому тепер replay=TrustJournal); relay-черга має отруйні old-engine філи; MakerVault тримає адресу engine як immutable (не критично — NAV через `accountState` view коректний, але repoint при наступному редеплої); позиції зберігають старий `lastFundingIndex` → перший applyFunding на новому engine може дати спурйозну funding-дельту (вирівняти keeper'ом).
4. **Вікно свіжості risk-снапшоту зв'язане з каденсом оракула.** Було 5с (жорстко) при оракулі 25с → ~83% ордерів реджектились. Тепер `RISK_MAX_AGE_SECONDS=22` + оракул 15с. Інваріант: вікно ≥ фактичного каденсу оракула (interval+~4с латентності) І < 30с (on-chain maxOracleAge), інакше або реджект, або settleFill OracleInvalid. Бот теж має власне вужче вікно place (`age 1..5`).
5. **Base fee Arc НЕ завжди ~20 gwei — стрибає** (спостережено 73 gwei). Усі hardcoded-21-gwei tx (оракул/keeper/relay/e2e) зависають у мемпулі до спаду; симптом `pending>latest` без реверту. Діагностувати `getBlock('latest').baseFeePerGas` перед пошуком багу. Див. [[arc-testnet-gas-quirks]].
6. **Nonce deployer'а спільний з оракулом** — зупиняти оракул перед будь-якими admin-tx з deployer, інакше nonce-гонка.
7. **Крихкість стеку при teardown сесії.** Postgres-fallback і relay можуть померти коли сесія завершується; relay ще й crash-loop'ить на отруйних філах. Лікування — `start-stack.ps1` (піднімає Postgres першим). **Розглянути:** супервізія relay (як в оракула) + рестарт Postgres у start-stack якщо впав.
8. **Pre-commit хук `cargo fmt --all --check` перевіряє ВЕСЬ воркспейс** — падає на будь-якому невідформатованому rust (навіть не в change-set). Запускати `cargo fmt --all` перед комітом. Аналогічно `forge fmt`. Не-rust коміти проходять (glob `*.rs` не матчиться).
9. **Шляхи з пробілами** (`C:\Templars ArcExchange TaeX`): `Start-Process` вимагає квотування ArgumentList; bash НЕ можна `source` stack.env (розбиває шлях) — читати grep+cut.
10. **Insurance fund як буфер закриття.** Закриваючий філ з realized-профітом фронтиться з insurance до збору збитку лузера; якщо резерв < профіту → `settleFill` реверне `InsufficientCollateral` (0x3a23d825). Тримати ~2 USDC (`InsuranceFund.seed`).
11. **Market-ордер частково заповнюється** проти тонкої книги бота (~4–6 лотів) — залишок IOC відкидається. Не баг, але UX-нюанс для великих market-ордерів.

---

## Backlog / на потім
- Circle faucet API з bearer-токеном — автоматизація поповнення газу (токена ні в кого немає; дослідити, чи можна отримати).
- Повна нода `circlefin/arc-node` замість публічного RPC (див. docs/architecture-stack.md) — контроль RPC і failover.
- Історія funding-платежів у UI (панель settlements).
- Мобільна верстка терміналу.
- CI: e2e-регресія проти Arc Testnet (зараз e2e — ручні скрипти).
