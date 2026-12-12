# pi-mcp 1.9.1 的 OAuth 能力与 MCP 授权规范（调研）

> 初版调研日期：2026-11-10（pi-mcp 1.4.0）。复核：2026-12-12（pi-mcp 1.9.1）。初版问题来自 #79（地图 #76 的子票）：MCP 授权规范（2025-11-25、2026-07-28）要求客户端做什么，pi-mcp 的 `oauth/` 模块覆盖了哪些，Orqestra 还要自己补什么。
>
> 只用一手来源：
> - 规范 2025-11-25：<https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization>
> - 规范 2026-07-28：拆成四页（`index`、`authorization-server-discovery`、`client-registration`、`security-considerations`）加 `changelog`，按规范仓库源码 `modelcontextprotocol/modelcontextprotocol@632a0c9a` 的 `docs/specification/2026-07-28/basic/authorization/*.mdx` 读，网页在 <https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization>。
> - pi-mcp 1.9.1：本地安装的 `node_modules/.pnpm/@earendil-works+pi-mcp@1.9.1/node_modules/@earendil-works/pi-mcp/dist/`（2026-12-10），下文写成 `pi-mcp/dist/...`，行号对应 `.js` 文件。它的 OAuth 代码注明改编自 MCP TypeScript SDK v1.29.0。
> - 官方 TypeScript SDK：本地安装的 `@modelcontextprotocol/client` 2.5.0，Orqestra 现在用的就是它。
> - Orqestra：`packages/mcp/src/oauth.ts`、`packages/mcp/src/connections.ts`、`packages/mcp/src/servers.ts`，`packages/db/src/schema.ts` 的 `mcpConnection` / `mcpPendingAuthorization` / `mcpRegisteredClient`，`apps/api/src/connections.ts`。
>
> 标「推断」的内容是我从代码得出的结论，没有直接出处。

## 0. 结论

1. **注册方式**：规范要求的优先级是 预注册 → Client ID Metadata Document（CIMD）→ DCR → 让用户手填。2026-07-28 把 DCR 标为 Deprecated，只为兼容保留。pi-mcp 1.9.1 三种都支持；1.5.1 起由 `McpOAuthSettings.clientRegistration`（`auto`/`dcr`/`cimd`）和 `McpClientMetadataDocuments`（`baseUrl` + `listsRedirectUrl`）决定何时用 CIMD，文档本身仍由应用托管。Orqestra 已实现：预注册 → CIMD（仅 `ORQESTRA_URL` 为 https）→ 已注册的 client → DCR；CIMD 文档在 `GET /api/connections/client-metadata.json`（`apps/api/src/connections.ts:54`）。
2. **回调**：pi-mcp 仍自带 loopback `OAuthCallbackServer`，给 CLI 用；1.5.1 的 `startMcpSignIn` / `completeMcpSignIn` 把登录拆成两段，允许应用自己的 HTTPS 回调路由。Orqestra 没走这套：它用 pending 表 + `GET /api/connections/callback`，按 `state` 找回（User, Server），校验 `iss`，再 `auth(provider, { authorizationCode, iss })`。
3. **刷新**：`createMcpAuthProvider` 现在会提前 30 秒刷新（`REFRESH_SKEW_MS`），也在 401 后刷新；同一进程共用一个 in-flight 刷新，跨进程通过 `McpOAuthServerStore.withRefreshLock()` 互斥，锁被别的进程占太久时抛 `McpRefreshLockBusyError`，登录流程会跳过刷新转浏览器。`adaptOAuthProvider` 仍只在 401 后刷新，同实例去重。Orqestra：`connectionToken` 按 `marginMs` 提前刷新（给沙箱命令用），MCP 调用走 `connectionAuth` 的 401 刷新；`lockConnection` 用 Postgres advisory lock 跨进程互斥。**撤销**：pi-mcp 仍没有（`grep -ri revoc dist` 无结果）；Orqestra 已实现 RFC 7009 + GitHub 的 grant 删除特例。
4. **没有 OAuth 的服务端**：不变。pi-mcp 在 401 且没有 PRM 时仍把 MCP 地址的源站当 AS（`discovery.js:125`），`resource` 只在有 PRM 时发送。Orqestra 的 `discoverAuthorization` 禁止这条旧回退：没有 PRM 就报错，或者由 Admin 指定授权服务器。
5. **令牌存储**：pi-mcp 1.9.1 有 `McpOAuthStateStore { load, save }`、带 `withRefreshLock` 的 `McpOAuthServerStore`，以及 `McpOAuthProvider`、`createOAuthClientProvider`、`createMcpAuthProvider`。Orqestra 用自己的 `ConnectionStore`：按 (User, Server) 加密存 tokens，pending 单独表，registered client 按 serverId + issuer 存。
6. **2026-07-28**：pi-mcp 1.8.0 起支持无状态核心；OAuth 侧的 `iss` 校验、`application_type`、step-up 合并 scope、AS 元数据 issuer 校验都有。仍未做的：client 凭据按 AS issuer 绑定（`McpOAuthProvider` 只按 serverUrl）、PKCE 列表缺失时不拒绝、`resource` 只在 PRM 存在时发送、撤销。Orqestra 的实现补上了 issuer 绑定、强制 S256 和撤销；step-up 反而是 Orqestra 的缺口（见 §3.6）。

## 1. 规范对客户端的要求（两版对照）

| 主题 | 2025-11-25 | 2026-07-28 的变化 |
|---|---|---|
| 适用范围 | HTTP 传输 SHOULD 遵守；STDIO SHOULD NOT，凭据从环境里取；授权整体 OPTIONAL | 不变 |
| AS 发现 | 客户端 MUST 通过 Protected Resource Metadata（RFC 9728）找 AS：优先用 401 `WWW-Authenticate` 里的 `resource_metadata`，没有就依次试 `/.well-known/oauth-protected-resource<path>` 和根路径；都没有时时序图写的是 “Abort or use pre-configured values” | 新增：拿到 AS 元数据后 MUST 校验其 `issuer` 和构造 well-known URL 时用的 issuer 完全一致，不一致 MUST NOT 使用（`authorization-server-discovery.mdx:94`） |
| AS 元数据 | MUST 同时支持 RFC 8414 和 OIDC Discovery，按规定顺序试 2 个或 3 个 URL | 不变 |
| 客户端注册 | CIMD SHOULD，DCR MAY；同时支持多种时的优先级：预注册 → CIMD（AS 声明 `client_id_metadata_document_supported`）→ DCR（AS 有 `registration_endpoint`）→ 让用户填写 | DCR **Deprecated**（changelog 弃用第 4 条，PR #2858）；DCR 时 MUST 带合适的 `application_type`（SEP-837）；新增 *Authorization Server Binding*：持久化的 client 凭据 MUST 按 AS 的 `issuer` 存，AS 换了就 MUST NOT 复用，MUST 重新注册（SEP-2352）。CIMD 的 client_id 可以跨 AS 使用 |
| CIMD 客户端要求 | `client_id` 是带路径的 https URL，文档至少包含 `client_id`、`client_name`、`redirect_uris`，`client_id` 和 URL 完全一致 | 不变 |
| PKCE | MUST，S256；MUST 先从 AS 元数据确认支持：`code_challenge_methods_supported` **缺失就 MUST 拒绝继续** | 不变 |
| resource 参数 | RFC 8707，授权请求和令牌请求都 MUST 带，值为 MCP 服务器的规范 URI；“MUST send this parameter regardless of whether authorization servers support it” | 不变 |
| state | SHOULD 使用并校验 | 不变 |
| iss | 未提 | 新增 *Authorization Response Validation*：跳转前 MUST 记下 issuer，并和 PKCE verifier 存在同一条记录里；收到响应后按 RFC 9207 的表格校验：元数据声明支持但响应里没有 `iss` 就拒绝；只要有 `iss` 就做简单字符串比较；错误响应同样校验，不匹配时 MUST NOT 展示 error（`index.mdx:146-160`、`198-203`） |
| 重定向 URI | MUST 是 localhost 或 HTTPS，并在 AS 注册过 | 不变 |
| 令牌使用 | 每个 HTTP 请求 MUST 带 `Authorization: Bearer`，MUST NOT 放在 query 里；MUST NOT 把别的 AS 签发的令牌发给 MCP 服务器 | 不变 |
| scope | 优先用 `WWW-Authenticate` 的 `scope`，没有就用 PRM 的全部 `scopes_supported`，都没有就不带 | step-up 时 scope 取“之前请求过的 scope ∪ 本次挑战的 scope”（`index.mdx:389`） |
| step-up | 遇到 403 `insufficient_scope` 时 SHOULD 重新授权，并 SHOULD 限制重试次数 | 不变 |
| 刷新令牌 | 只要求公共客户端的 refresh token 由 AS 轮换（AS 侧 MUST） | 新增 *Refresh Tokens* 节：客户端 MUST 在传输和存储中保密 refresh token；SHOULD 在 `grant_types` 里写 `refresh_token`；AS 的 `scopes_supported` 含 `offline_access` 时 MAY 请求它；MUST NOT 假定一定会拿到 refresh token |
| 撤销 | **未规定** | **未规定**（四页和 changelog 都没有 “revoc”） |
| 令牌存储 | “Clients and servers MUST implement secure token storage”（OAuth 2.1 §7.1） | 不变 |

## 2. pi-mcp 1.9.1 怎么做

**模块**（`pi-mcp/dist/oauth/`）：

- `discovery`：`parseWwwAuthenticate`、`discoverProtectedResourceMetadata`、`buildAuthorizationServerDiscoveryUrls`、`discoverAuthorizationServerMetadata`（默认校验 `issuer`）、`discoverOAuthServerInfo`、`selectResource`。
- `flow`：`startAuthorization`、`registerClient`（自动推断 `application_type`）、`exchangeAuthorizationCode`、`refreshAuthorization`、`stepUpScope`、`runFlow`、`authorizeMcp`、`adaptOAuthProvider`。
- `provider`：`McpOAuthProvider`、`MemoryOAuthStateStore`。
- `client-settings`：`McpOAuthSettings`、`McpClientMetadataDocuments`、`createOAuthClientProvider`、`offersClientMetadataDocument`、`serverSpecificPath`、`timedFetch`、`loopbackSettings`。
- `sign-in`：`startMcpSignIn`、`completeMcpSignIn`、`McpSignInCancelledError`、`cancellable`。
- `auth-provider`：`createMcpAuthProvider`、`refreshStoredTokens`（连接用，提前刷新 + 锁）。
- `callback` / `loopback`：`OAuthCallbackServer`、`listenForLoopbackSignIn`、`waitForLoopbackSignIn`、`responseFromRedirectUrl`。
- `errors`：`OAuthError`、`OAuthIssuerMismatchError`、`OAuthInsecureEndpointError`、`OAuthRegistrationError`、`McpOAuthAuthorizationRequiredError`、`McpRefreshLockBusyError`。

README 写明：“The package does not open a browser or choose where credentials are stored.”

**接入点**：`StreamableHttpTransport` 的 `authProvider?: AuthProvider` 选项（`transports/streamable-http.d.ts`）。`AuthProvider` 只有两个方法：`token()` 和 `onUnauthorized(ctx)`（`auth-provider.d.ts`）。传输层对每个请求调用 `token()`，并设置 `Authorization: Bearer`（`streamable-http.js:381`，会覆盖静态 `headers` 里同名的头）。遇到 401，或者 403 带 `insufficient_scope` 时，调用一次 `onUnauthorized` 再重试，**只重试一次**（`streamable-http.js:344-368`）。`adaptOAuthProvider(provider)` 把 `OAuthClientProvider` 适配成 `AuthProvider`（`flow.js:329-359`）；`createMcpAuthProvider` 是连接用的、带 store 的版本（`auth-provider.js:25-96`）。

**`authorizeMcp` 的流程**（`flow.js:194-330`）：

1. 发现：优先用 provider 缓存的 `discoveryState`；否则走 `discoverOAuthServerInfo`，先 PRM，再按顺序试 AS 元数据 URL，并校验 issuer（`discovery.js:80-134`）。也可以传 `authorizationServerMetadataUrl`，直接指定 AS 元数据，跳过发现。
2. 选 resource（`selectResource`，PRM 的 `resource` 要和 MCP 地址同源且是它的路径前缀）和 scope（参数 → PRM `scopes_supported` → `clientMetadata.scope`）。
3. 客户端：已存储或预配置的 client → 应用的 `clientMetadataDocument(metadata)` 返回的 CIMD（要求 https 且非根路径）→ DCR（`registerClient`，自动推断 `application_type`，`flow.js:126-142`）。
4. 如果带了 `authorizationCode`：按 RFC 9207 校验 `iss`（`flow.js:247-250`），用 code 和 verifier 换令牌，存下来，返回 `AUTHORIZED`。
5. 否则如果有 refresh token，就刷新；`refreshOnly` 时刷新失败返回 `REDIRECT`，不走浏览器。
6. 否则生成 PKCE（S256）和 state，构造授权 URL（带 `resource`、`scope`；scope 含 `offline_access` 时加 `prompt=consent`），保存 verifier，调用 `redirectToAuthorization`，返回 `REDIRECT`。
7. 外层：遇到 `invalid_client` 或 `unauthorized_client`，清空全部状态重来一次；遇到 `invalid_grant`，只清令牌重来一次。

`adaptOAuthProvider` 收到 `REDIRECT` 时抛出 `McpOAuthAuthorizationRequiredError`，意思是需要用户交互；`createMcpAuthProvider` 在需要登录（包括 `insufficient_scope`）时也抛它。

## 3. 逐项回答

### 3.1 客户端注册：DCR 还是 CIMD

- 规范：两版都把 CIMD 列为 SHOULD，DCR 列为 MAY；2026-07-28 进一步弃用 DCR。优先级是 预注册 → CIMD → DCR → 用户手填。
- pi-mcp 1.9.1：顺序相同（`flow.js:203-245`）。CIMD 不会自动启用：`McpOAuthSettings.clientRegistration` 默认 `auto`（AS 支持且文档列出回调 URI 时用 CIMD；给了 `clientName` 就改用 DCR），`cimd` 强制用文档、不支持就失败，`dcr` 强制注册。`McpOAuthProvider` 的 `clientId` / `clientSecret` 就是预注册路径。
- Orqestra 现状：`packages/mcp/src/oauth.ts` 的 `connectionProvider` 按 预注册 → CIMD（仅 https、AS 声明 `client_id_metadata_document_supported`）→ 已注册的 client → DCR 选择；`clientMetadataDocument` 在 `apps/api/src/connections.ts:54` 托管。自托管时 `ORQESTRA_URL` 可能只在内网可达，公网 AS 抓不到 CIMD，所以预注册和 DCR 仍保留。

### 3.2 授权码加 PKCE 的回调由谁承接

- pi-mcp：PKCE、state、构造授权 URL、用 code 换令牌、`iss` 校验都已实现。`OAuthCallbackServer.listen()` 默认绑定 `127.0.0.1` 的随机端口（`callback.d.ts:14-18`），只适合本机 CLI；要放到服务端，用 `startMcpSignIn` 返回的 `authorizationUrl` / `redirectUrl` / `state`，在应用自己的 HTTPS 回调路由里调 `completeMcpSignIn`。
- Orqestra 现状（`apps/api/src/connections.ts`、`packages/mcp/src/oauth.ts`）：
  1. **发起授权**：`POST /api/mcp-servers/:id/connect`（已登录 User）。`startConnection` 为这个（User, MCP Server）建 provider，`onRedirect` 只记下授权 URL；`auth()` 返回 `REDIRECT` 后把 URL 返回给前端。
  2. **回调**：`GET /api/connections/callback`（URL 写进 CIMD 和 DCR 的 `redirect_uris`）。读取 `code`、`state`、`iss`、`error`，从 `mcp_pending_authorization` 按 `state` 找回（User, Server），核对 User、10 分钟 TTL 和一次性使用；`validateAuthorizationResponseIssuer` 校验 `iss`，再 `auth(provider, { authorizationCode, iss })`。
  3. **CIMD 文档**：见 3.1。
  4. **断开连接**：见 3.3。
- 注意：`McpOAuthProvider.state()` 仍复用已存的 `oauthState`（`provider.js:37-41`），但 `startMcpSignIn` 在浏览器步骤前会删掉旧 state（`sign-in.js:106-109`），所以两段式登录每次是新 state；直接使用 `McpOAuthProvider` 的应用仍要自己保证每次授权新 state。Orqestra 每次 `startConnection` 生成 32 字节随机 state，存在单独的表里，可以按 state 反查，不依赖 provider 的内部状态。
- Run 中途（worker 进程）遇到 `McpOAuthAuthorizationRequiredError`，不能在 worker 里完成授权。**推断**：这个 MCP Server 在这次 Run 里按“不可用”处理（`mcpTools` 已经会跳过连不上的服务器），并告诉 User 要先去连接。具体的交互留给 grilling 票决定。

### 3.3 令牌刷新与撤销

- 刷新（pi-mcp 1.9.1）：
  - `createMcpAuthProvider` 是连接用的版本：`token()` 在 `tokensExpireAt - 30s <= now` 时提前刷新；`onUnauthorized` 在 401 后刷新；`insufficient_scope` 直接抛 `McpOAuthAuthorizationRequiredError`，要求重新登录（`auth-provider.js:25-75`）。
  - 刷新在 `store.withRefreshLock()` 里进行，先重新读 tokens；如果 access token 已被别的进程换掉，就直接用新的，不再用旧 refresh token 刷；锁被占用太久抛 `McpRefreshLockBusyError`。这解决的是轮换 refresh token 的跨进程竞态。
  - `adaptOAuthProvider` 是流程用的版本：只在 401 后刷新，同一个 adapter 实例内的并发 401 共用一次刷新；遇到 `insufficient_scope` 会用 `stepUpScope` 合并 scope 重新授权（`flow.js:329-359`）。
  - `refreshAuthorization` 在响应没带新 refresh token 时保留旧的；遇到 `invalid_grant` 清掉令牌走重新授权。
- 刷新（Orqestra 现状）：`connectionToken` 按 `marginMs` 提前刷新（给沙箱命令用）；`connectionAuth` 的 `token()` 直接返回存储的 token，401 后走 `refreshConnection`；`lockConnection` 用 `pg_advisory_xact_lock` 跨进程互斥，拿到锁后重读，如果 token 已经换过就直接用新的；刷新前核对 discovery 的 issuer 与 Connection 的 issuer。MCP 调用本身没有提前刷新，只靠 401。
- 撤销：两版规范都没有规定，pi-mcp 也没有 RFC 7009 的实现（`dist` 里搜不到 “revoc”）。AS 元数据里的其他字段会原样保留，所以 `revocation_endpoint` 可以从 `discoveryState().authorizationServerMetadata` 里读到。Orqestra 已实现“断开连接”：`revokeConnection` 走 RFC 7009（refresh token 优先，否则 access token），GitHub 用删除 App grant 的特例；Admin 删除 MCP Server 时级联删除所有 User 的令牌（`mcpConnection` / `mcpPendingAuthorization` / `mcpRegisteredClient` 都有 `onDelete: "cascade"`）。

### 3.4 服务端没有 OAuth 时怎么回退

- 规范：授权是 OPTIONAL，服务端不要求，客户端就不带令牌。规范层面不存在“回退”，只是不走授权流程。
- pi-mcp：不传 `authProvider`，或者 `token()` 返回 `undefined`，请求就不带 `Authorization`。Orqestra 的 shared 方式就是这样：`connectMcpServer` 只传 `headers`。
- 有一处偏离规范：服务端返回 401 却**没有 PRM** 时，`discoverOAuthServerInfo` 会把 PRM 的错误吞掉，然后把 `new URL("/", serverUrl)` 当作 AS（`discovery.js:125`）；AS 元数据也找不到时，端点默认用 `/authorize`、`/token`、`/register`（`flow.js:67-76, 126-130`）。这时 `resource` 也不会发送（只有 PRM 存在时才有值），而规范说 resource MUST 无条件发送。这些是 2025-03-26 的旧行为；2025-11-25 起规范在这种情况下的写法是 “Abort or use pre-configured values”。
- Orqestra 现状：每个 MCP Server 有一种授权方式：`shared`（Admin 配置静态头，所有 User 共用）或 `oauth`（每个 User 自己授权）。`oauth` 方式下，`discoverAuthorization` 在 PRM 缺失或没有 `authorization_servers` 时直接报错，不使用 pi-mcp 的旧回退；也可以由 Admin 配置固定的授权服务器（`FixedAuthorization`），这就是规范说的 “pre-configured values”。连接测试（`testMcpServer`）把 401/403 归为 `reason: "auth"`。

### 3.5 令牌存储接口由谁实现

- pi-mcp 1.9.1 暴露两层：
  - `McpOAuthStateStore { load(): McpOAuthState | undefined; save(state) }`（`provider.d.ts`）。`McpOAuthState` = `{ serverUrl, clientInformation?, tokens?, tokensExpireAt?, codeVerifier?, oauthState?, discovery? }`。`McpOAuthProvider` 把写操作串行化，并且忽略 `serverUrl` 不匹配的状态，以免凭据串到别的服务器（`provider.js:110-117`）。默认实现 `MemoryOAuthStateStore` 只存在内存里。
  - `McpOAuthServerStore` 继承它，多一个 `withRefreshLock(fn)`（`client-settings.d.ts`），给 `createMcpAuthProvider` 和 `startMcpSignIn` 用。
  - 更底层的 `OAuthClientProvider` 接口（`flow.d.ts`）可以整个自己实现：`tokens/saveTokens`、`clientInformation/saveClientInformation`、`codeVerifier/saveCodeVerifier`、`state`、`discoveryState/saveDiscoveryState`、`invalidateCredentials`、`clientMetadataDocument`、`addClientAuthentication`。
- Orqestra 现状：
  - `mcp_connection`：按（User, MCP Server）一行，存加密的 tokens、issuer、scope、status；`mcp_pending_authorization`：state → User/Server/issuer + 加密的 verifier/client/discovery，10 分钟一次性；`mcp_registered_client`：按 serverId 一行，存 issuer + 加密的注册响应。密钥是 `ORQESTRA_ENCRYPTION_KEY`。
  - issuer 绑定：`connectionProvider.clientInformation({ issuer })` 只返回 issuer 匹配的已注册 client；`refreshConnection` 发现 issuer 变了就把 Connection 标成 `needs_reconnect`。这满足 2026-07-28 的 SEP-2352；pi-mcp 的 `McpOAuthProvider` 只按 `serverUrl` 区分，没有这层检查。

### 3.6 2026-07-28 新增的 OAuth 要求

- **AS 元数据的 issuer 校验**：pi-mcp 默认校验（`discovery.js:80-100`）；Orqestra `discoverAuthorization` 用 SDK 的 `discoverAuthorizationServerMetadata`，SDK 校验。
- **授权响应的 `iss`（RFC 9207）**：pi-mcp 在 code exchange 前比较（`flow.js:247-250`），`completeMcpSignIn` 把响应的 `iss` 传进去；Orqestra 在 `finishConnection` 里先调 `validateAuthorizationResponseIssuer`，再 `auth(..., { iss })`。
- **`application_type`（SEP-837）**：pi-mcp 的 `registerClient` 按回调 URI 自动推断 `native`/`web`；Orqestra 走 SDK 的注册，回调是 https 公网地址，推断为 `web`。
- **step-up（403 `insufficient_scope`）**：pi-mcp 的 `adaptOAuthProvider` 用 `stepUpScope` 合并已授予和挑战的 scope 后重新授权；`createMcpAuthProvider` 则直接要求重新登录。Orqestra 目前没有 step-up：`connectionAuth` 只实现了 `token()` 和 401 的刷新，`StreamableHTTPClientTransport` 拿到的是裸 `AuthProvider` 而不是 `OAuthClientProvider`，所以 SDK 的 `_stepUpAuthorize` 会因为没有 `_oauthProvider` 抛 `InsufficientScopeError`。需要更多 scope 时，用户得重新连接。这是当前实现的已知缺口。
- **`offline_access`（MAY）**：pi-mcp 只在 scope 已含它时加 `prompt=consent`，不会自动加；Orqestra 也没有专门处理（推断：由 AS 的 `scopes_supported` 和 SDK 的 scope 选择决定）。
- **client 凭据按 AS issuer 绑定（SEP-2352）**：pi-mcp 没有；Orqestra 有（见 3.5）。
- **PKCE 列表缺失**：pi-mcp 只在字段存在但不含 S256 时拒绝（`flow.js:71-74`），字段缺失时会继续；Orqestra 的 `discoverAuthorization` 要求 `code_challenge_methods_supported` 包含 S256，否则报错。
- **`resource` 无条件发送**：pi-mcp 只在 PRM 存在时发送；Orqestra 在发现的 PRM 有 `resource` 时发送，命名授权服务器（`FixedAuthorization`）则刻意不发，因为那些令牌不属于 MCP Server。

## 4. 能力对照表

| 规范要求 / 需要的能力 | pi-mcp 1.9.1 | Orqestra 现状 |
|---|---|---|
| 解析 401 / `WWW-Authenticate`（`resource_metadata`、`scope`、`error`） | 有（`parseWwwAuthenticate`） | 有（SDK 的 `extractWWWAuthenticateParams`） |
| PRM 发现（header → path → root） | 有 | 有（SDK） |
| AS 元数据发现（RFC 8414 + OIDC，顺序正确）+ issuer 校验 | 有 | 有（SDK），并强制 PKCE S256 |
| 没有 PRM 时 Abort，或使用预配置值 | **偏离**：退回把源站当 AS，端点用默认值；但支持 `authorizationServerMetadataUrl` 预配置 | `oauth` 方式下禁止旧回退（报错），支持 `FixedAuthorization` 预配置 |
| 预注册 client | 有（`clientId`/`clientSecret`） | 有（`mcp_server` 的预注册字段，secret 加密） |
| CIMD | 有（`clientRegistration` + `McpClientMetadataDocuments`）；文档由应用托管 | 有（`/api/connections/client-metadata.json`，仅 https） |
| DCR + `application_type` | 有（自动推断 native/web） | 有（SDK） |
| client 凭据按 AS issuer 绑定（2026-07-28） | **没有**（只按 serverUrl 区分） | 有（`mcp_registered_client.issuer`，使用时校验） |
| PKCE S256 | 有 | 有 |
| `code_challenge_methods_supported` 缺失时 MUST 拒绝 | **部分**：字段存在但不含 S256 时才拒绝（`flow.js:71-74`） | 有：缺失或没有 S256 都拒绝 |
| resource 参数（RFC 8707） | **部分**：只有 PRM 存在时才发送 | 发现的 PRM 有 `resource` 时发送；命名授权服务器不发 |
| state 生成和校验 | 有；`McpOAuthProvider` 复用旧 state，`startMcpSignIn` 每次重置 | 有；每次授权随机生成，pending 表按 state 反查，一次性 + TTL |
| `iss` 校验（RFC 9207，2026-07-28） | 有 | 有 |
| 授权跳转（打开浏览器） | `onRedirect` 钩子 | 把授权 URL 返回前端 |
| 回调端点 | 回环 `OAuthCallbackServer`；服务端用 `startMcpSignIn`/`completeMcpSignIn` 自建 HTTPS 路由 | `GET /api/connections/callback` |
| 每个请求带 Bearer | 有 | 有（SDK） |
| 401 后刷新、invalid_grant 后重新授权 | 有 | 有 |
| 过期前主动刷新 | 有（`createMcpAuthProvider`，提前 30 秒） | MCP 调用只在 401 后刷新；`connectionToken` 给沙箱命令按 margin 提前刷新 |
| 跨进程刷新加锁 | 有（`McpOAuthServerStore.withRefreshLock`） | 有（`pg_advisory_xact_lock`） |
| `offline_access`（2026-07-28 MAY） | 只在 scope 已含它时加 `prompt=consent` | 未专门处理（推断） |
| step-up（403 `insufficient_scope`，合并 scope，限制重试） | `adaptOAuthProvider` 合并 scope 重新授权；`createMcpAuthProvider` 要求重新登录 | **缺口**：没有 step-up，403 会变成 `InsufficientScopeError`，需要用户重新连接 |
| 令牌撤销 | 没有（规范也没要求） | 有（RFC 7009 + GitHub 特例） |
| 安全存储令牌 | 只有接口，默认存内存 | Postgres + `ORQESTRA_ENCRYPTION_KEY` |
| HTTPS 端点 | token 端点和预配置的元数据 URL 强制 https（loopback 除外）；授权和注册端点只检查 http(s) | 由 SDK 和 Admin 配置决定 |
| Run 中需要授权时的处理 | 抛 `McpOAuthAuthorizationRequiredError` | 连接缺失/需重连时跳过该服务器；用户需在控制台重新连接 |
| 协议版本 2026-07-28 | **支持**（1.8.0 起） | 支持（SDK `mode: "auto"`） |

## 5. 如果切换到 pi-mcp

pi-mcp 的 OAuth 模块已经覆盖大部分规范，切换时的主要工作不是补协议，而是：

- 把 `ConnectionStore` 适配成 `McpOAuthServerStore`（`load`/`save` + `withRefreshLock`）；issuer 绑定要自己保留，因为 `McpOAuthProvider` 只按 serverUrl 区分。
- 把 `startConnection` / `finishConnection` 换成 `startMcpSignIn` / `completeMcpSignIn`，或继续用自定义的 `OAuthClientProvider` + `authorizeMcp`。两段式登录的 `redirect` 结果是普通数据，适合存进现有的 pending 表。
- 撤销仍要 Orqestra 自己做（pi-mcp 没有 RFC 7009）。
- `createMcpAuthProvider` 的提前刷新和跨进程锁可以替换 `connectionToken` / `refreshConnection` 的一部分，但 `insufficient_scope` 会让它要求重新登录，而不是 Orqestra 现在这样报错。

不过整体切换还受另一份调研里的 Tasks 缺口约束：`packages/mcp` 目前同时承担连接、OAuth 和 Background Call，换客户端不能只看 OAuth 这一块。见 `docs/research/mcp-2026-07-28.md`。
