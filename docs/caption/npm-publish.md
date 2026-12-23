# Caption: npm 首次发布 —— `@morning-start/dsh-context-forge@0.1.0`（公开，无 provenance）

- Task: 用户 2026-12-23「发一个npm包」。把已改名的 `@morning-start/dsh-context-forge` 0.1.0 发布到 npm 官方 registry（`https://registry.npmjs.org`）。
- Criteria:
  - C1 **发布准备**：`package.json` 去掉 `private: true`，补 `repository` / `homepage` / `bugs` / `keywords` / `author`；加 MIT `LICENSE` 并进 `files`；`contract/schema.json` 的 `$id` 指向 `morning-start/dsh-context-forge`；`npm pack --dry-run` 不含 test/tmp/node_modules。
  - C2 **认证**：本机 `~/.npmrc` 指向华为云镜像（镜像不能发布）；老的 `_authToken` 对官方 registry 返回 401（失效）→ 用 npm 官方 web 登录拿到新的 session token（`npm whoami --registry=https://registry.npmjs.org` → `morning-start`）。
  - C3 **2FA**：账号是安全密钥（WebAuthn），非交互 CLI 的 EOTP 会把 `authUrl` / `doneUrl` 打码成 `***` → `npm publish --json --registry=https://registry.npmjs.org --access public --provenance=false` 的 JSON 错误里有完整 `authUrl` / `doneUrl`；把 `authUrl` 用系统默认浏览器打开、用户确认 → 轮询 `doneUrl` 拿 `npm-otp` 票据 → 带 `--otp=<ticket>` 重发 publish。
  - C4 **发布成功（只认 registry）**：`GET https://registry.npmjs.org/@morning-start%2fdsh-context-forge/0.1.0` → 200；`dist-tags.latest === "0.1.0"`；`_npmUser.name === "morning-start"`；tarball shasum 与本地 pack 一致（`37c26e33…`）。
  - C5 **可安装**：临时目录 `npm install @morning-start/dsh-context-forge@0.1.0 --registry=https://registry.npmjs.org` 成功；`@morning-start/dsh-context-forge/contract` 导出 `claimsGate`（function）；入口导出 `name === "dsh-context-forge"`、`inject === ["webServer"]`。
  - C6 **收口**：README 加 npm 安装命令；本台账 + Close；提交 + tag `v0.1.0` 推送 GitHub（`morning-start/dsh-context-forge`）。
- Gate: 容器 `npm test`（189）/ `npm run gate`（PASS）/ `npm pack --dry-run`；registry 版本端点 200；临时目录安装 + import 成功。
- Flow: release
- Approved: 用户 2026-12-23「发一个npm包」；「你处理的方式或许不对，可以搜索一下」→ 搜索后改为把 npm 的授权页直接用系统默认浏览器打开（登录页在已登录浏览器里自动完成），发布时用 `--json` 错误体里未打码的 `authUrl`。

## Plan

- [x] 1. 发布准备：package.json 元数据 / LICENSE / schema $id / pack 自查 + 提交（entry 1）
- [x] 2. npm 登录：排查旧 token 401 → `npm login --auth-type=web` 非 TTY 可行（打印链接）但人工复制打开太慢会过期 → 改用脚本把链接交给系统默认浏览器打开（已登录会话自动完成），轮询 `doneUrl` 拿 session token 写回 `~/.npmrc`（entry 2）
- [x] 3. 发布：`npm publish --json` 拿完整 `authUrl`/`doneUrl` → 默认浏览器打开、用户确认安全密钥 → 轮询 `doneUrl` 拿 16 位 `npm-otp` 票据 → `npm publish --otp=<ticket>` 成功（entry 3）
- [x] 4. 验证：registry 版本端点 200、dist-tags/`_npmUser`/shasum；临时目录安装 + import；收口文档 + tag + push（entry 4）

## Entries

## 1. 发布准备

- Saw: `package.json` 仍 `private: true`；没有 `repository` / `LICENSE`；`schema.json $id` 还带旧作者 `MYCF711`；`npm pack --dry-run`（93 文件）可打包、无 test/tmp。
- Did: 去 `private`；补 `author: morning-start`、`repository`（`git+https://github.com/morning-start/dsh-context-forge.git`）、`homepage`、`bugs`、`keywords`；加 MIT `LICENSE`（`Copyright (c) 2026 morning-start`）并加入 `files`；`schema.json $id` 改 `morning-start`。
- Evidence: `npm test` 189 pass；`npm run gate` PASS；`npm pack --dry-run` 94 文件含 LICENSE/package.json。
- Commit: `662bdfa chore(release): npm 发布准备 …`
- Outcome: done

## 2. npm 登录（旧 token 失效 → web 登录用默认浏览器自动完成）

- Saw: `npm config get registry` = 华为云镜像（不能发布）；`~/.npmrc` 的 `//registry.npmjs.org/:_authToken`（40 字符 `npm_…`）对官方 registry：`whoami` 401 `{}`（带 token）、匿名 401 `{"error":"Unauthorized"}` → token 已失效（sibling 包 16:36 发布时用的 npm/node 版本与本机相同，若为同一 token 则在之后被作废）。`npm publish` 用旧 token 得到 `PUT 404`（匿名/无效凭据视作 404）。
- Tried / searched: npm 11.20 的 `npm login --auth-type=web --browser=false` 非 TTY 可用，会打印 `https://www.npmjs.com/login?next=/login/cli/<uuid>` 并在后台轮询 `doneUrl`；但用户在浏览器里看到「已登录」时 CLI 会话并未完成（两次都 202 到 404 过期或 ECONNRESET）。另查了 npm/cli issues、keybridge、dsh-npm-release 的说明：发布时 npm 会以 `EOTP` 返回 `authUrl`（`https://www.npmjs.com/auth/cli/<id>`）/`doneUrl`（`https://registry.npmjs.org/-/v1/done?authId=<id>`）；npm 在非 TTY 会把 URL 打码，且 WebAuthn 账号没有 6 位 OTP，必须人点。
- Decided: 不再让用户手动复制链接：用脚本 `POST /-/v1/login` 拿会话 → `cmd /c start <loginUrl>` 在系统默认浏览器打开（用户已登录 npmjs 的会话直接完成授权）→ 每 1.5s 轮询 `doneUrl`（带重试）→ 200 拿 40 字符 session token → 只替换 `~/.npmrc` 的 `//registry.npmjs.org/:_authToken` 行。
- Evidence: 8 次轮询（~15s）后 `LOGIN_OK tokenLen=40`；`npm whoami --registry=https://registry.npmjs.org` → `morning-start`。
- Outcome: done

## 3. npm publish（EOTP → authUrl → 用户确认 → --otp）

- Saw: 带新 session token `npm publish --registry=https://registry.npmjs.org --access public --provenance=false` → `PUT 401`、`EOTP`，文本输出里 `authUrl`/`doneUrl` 被打码为 `***`；debug log 里也没有原始 URL。
- Decided: 用 `npm publish ... --json`（同样参数）→ stdout JSON 的 `error.authUrl` / `error.doneUrl` 是完整值（`https://www.npmjs.com/auth/cli/690747f8-…` / `https://registry.npmjs.org/-/v1/done?authId=690747f8-…`）。
- Did: 脚本 `tmp/npm-otp-flow.mjs`：`cmd /c start <authUrl>` 在默认浏览器打开 → 用户用安全密钥/指纹确认 → 每 1.5s 轮询 `doneUrl`，85 次轮询后 200 返回 16 位票据 → `npm publish --otp=<ticket> --registry=https://registry.npmjs.org --access public --provenance=false`。
- Evidence: publish exit 0；`+ @morning-start/dsh-context-forge@0.1.0`；`Your package is being processed…`（之后 registry 副本追平）。tarball：94 文件、279.5 kB、shasum `37c26e332029409f05c10acb6c37f039d90430fc`。
- Outcome: done

## 4. 验证与收口

- Saw / Evidence:
  - 轮询版本端点 15 次后 `GET https://registry.npmjs.org/@morning-start%2fdsh-context-forge/0.1.0` → **200**；`_npmUser.name = morning-start`、`_npmVersion = 11.20.0`、`_nodeVersion = 26.13.1`；`dist.attestations` 无（本地引导发布，无 provenance，符合预期）；tarball URL `https://registry.npmjs.org/@morning-start/dsh-context-forge/-/dsh-context-forge-0.1.0.tgz`；`repository.url = git+https://github.com/morning-start/dsh-context-forge.git`。
  - 根文档：`dist-tags {latest:"0.1.0"}`；versions 含 `0.1.0`（以及 npm 11 暂存发布机制产生的 `0.0.0-stage` 占位，`latest` 不指向它）；README 已进 registry。
  - 临时目录安装：`npm install @morning-start/dsh-context-forge@0.1.0 --registry=https://registry.npmjs.org` → `added 1 package`；`import('@morning-start/dsh-context-forge/contract')` → `claimsGate` function；入口 `name = "dsh-context-forge"`、`inject = ["webServer"]`。
- Did: README「从 npm 安装」+ 本地目录安装两行；本台账；commit + `git tag v0.1.0` + push origin master/tag。
- Outcome: done

## Close

- **已发布**：`@morning-start/dsh-context-forge@0.1.0`，profile: `latest`，公开；registry 版本端点 200，临时安装可用。
- **提交**：`662bdfa`（发布准备）→ 本次（README 安装说明 + 台账 + Close）；tag `v0.1.0` 推送 `morning-start/dsh-context-forge`。
- **未做 / 边界**：
  - 无 provenance、无 Trusted Publisher：本地引导发布（npm 不支持未发布包的 OIDC 首次发布，必须先本地登录发一次）。后续发版要么每次重复「登录 session + EOTP authUrl 人确认」，要么在 npmjs.com 给这个包配 Trusted Publisher（需要人过 2FA），CI 走 OIDC。
  - 本仓未加 `.github/workflows/release.yml`；真实 desktop profile 未安装（沙盒 `verify` 仍 link 本地源码目录，不是 registry 版本）。
  - 本机全局 `registry` 仍是华为云镜像（安装走镜像可以，发布/登录必须显式 `--registry=https://registry.npmjs.org`）。
  - 登录与 OTP 的临时文件（含 authUrl/票据）已从 `tmp/` 删除；新的 session token 在 `~/.npmrc`（npm login 的正常落盘位置）。
