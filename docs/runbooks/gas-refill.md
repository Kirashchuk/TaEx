# Runbook: поповнення газу (Arc Testnet)

На Arc Testnet газ — це нативний USDC (chain 5042002, базова комісія ~20 gwei, стабільна).
`1e18 wei = 1 USDC`; ERC-20 інтерфейс за адресою `0x3600…0000` (6 знаків) віддзеркалює нативний баланс.

## Операційні гаманці

| Гаманець | Адреса | Роль | Витрати |
| --- | --- | --- | --- |
| deployer | `0x72CA27CC843373671dAa8F4876c36aA84eE74A3E` | oracle publisher + всі admin-ролі | ~0.001 USDC/публікація ≈ **3.5 USDC/добу** при інтервалі 25с |
| relay | `0xa3d8E3b543a79D326F492d610AB35241f3533F9b` | сабмітер `settleFill` | ~0.008 USDC/відкриття, ~0.0057/закриття; нода резервує `gasLimit × gasPrice` ≈ 0.0102 USDC на tx |

Ключі: зашифровані keystore у `.runtime/keystores/` (deployer.json, relay.json); паролі — `.runtime/deployer.env` / `.runtime/stack.env`. Не комітити.

## Пороги моніторингу

`scripts/gas-status.mjs` (запуск: `node scripts/gas-status.mjs`, або `pnpm gas:status`):

- **warning** < 0.30 USDC (`GAS_WARN_WEI`) — ~2 години роботи оракула; плануйте поповнення.
- **critical** < 0.05 USDC (`GAS_STOP_WEI`) — оракул зупиняється (супервізор не рестартить publisher після exit code 2), `start-stack.ps1` не стартує оракул без `-ForceOracle`. Алерти пишуться в `.runtime/alerts.log`.

Порядок значень: повний добовий цикл (оракул 24/7 + десяток сетлментів) ≈ **3.6–4 USDC/добу**, майже все — deployer.

## Процедура поповнення

### Варіант A — Circle faucet (вручну)

1. Відкрити <https://faucet.circle.com>.
2. Обрати мережу **Arc Testnet** (Arc Sepolia в списку Circle), вставити адресу гаманця (deployer чи relay з таблиці вище).
3. Пройти captcha, запросити USDC. Faucet видає обмежену суму на добу на адресу — за потреби повторити наступного дня або поповнити обидва гаманці з різних запитів.
4. Faucet API з bearer-токеном існує, але токена ні в кого немає (backlog: дослідити отримання).

### Варіант B — переказ з гаманця користувача

Гаманець `0xa16A056E463A48C0733F55b7cA00fBaF56b5A337` (~40 USDC testnet) — ключ **не** лежить на диску; переказ робить користувач вручну зі свого гаманця (MetaMask, мережа Arc Testnet, RPC `https://rpc.testnet.arc.network`, chain 5042002): звичайний переказ нативного балансу на deployer/relay.

Рекомендовані суми: deployer — 4–8 USDC (1–2 доби оракула), relay — 1–2 USDC (сотні сетлментів).

## Пастки (перевірено на практиці)

- **Купівля газу зменшує ERC-20 баланс всередині tx**: `vault.deposit(N)` ревертить, якщо баланс < `N + gasLimit×gasPrice` — газ і депозит йдуть з одного USDC.
- **`eth_estimateGas` з переданим `gasPrice`** вимагає баланс ≥ 16.7M×gasPrice і відкидає бідні акаунти з INSUFFICIENT_FUNDS — не передавати gasPrice при естимації або задавати явний `gas`.
- **Nonce deployer'а спільний** для оракула і admin-транзакцій: перед `setConfig`/переказами з deployer зупинити оракул (`scripts/stop-stack.ps1` або вбити supervisor), інакше nonce-гонка.
- Поповнення **нативним** переказом (не ERC-20 transfer!) — ERC-20 інтерфейс віддзеркалює той самий баланс, але гаманці показують «USDC» токен; переказ через токен-контракт теж працює, бо це той самий баланс.

## Після поповнення

1. `node scripts/gas-status.mjs` — переконатися, що статус `ok`.
2. Якщо оракул був зупинений по порогу — перезапустити: `node scripts/oracle-supervisor.mjs` (або повний `scripts/start-stack.ps1`).
3. Перевірити `.runtime/alerts.log` — новий запис про відновлення не пишеться, старі алерти лишаються як історія.
