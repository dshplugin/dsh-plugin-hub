# 发布流程 SOP（AI 执行 · 本地专用）

> 只给 AI。逐阶段执行，不跳步。事实必须来自 git/npm/源码，禁止编造。
> 只存本地（`.git/info/exclude`），禁止提交。

## 硬规则

1. 发布说明只写真实 commit/diff 里的用户可见变化。
2. 公开渠道（GitHub Release / npm）只用英文；内部 api 记录用中文。流程：中文草案 → 用户确认 → 英文定稿。
3. 公开渠道禁止出现内部细节：文件名（`plugins.zh.json`、`plugin-meta.json`）、管线步骤名、台账、部署机制。只说「自动收录 / 例行刷新」。
4. 门禁：`npm run typecheck` + `npm test` 全过。
5. 长任务前台可见；网络命令带超时；每步有完成判据，不达标就停。
6. **API / 主站部署由用户执行**：AI 不代跑、不找凭据。
7. npm token 有效期**只能 7 天**。
8. 浏览器操作见附录 C：批量用脚本，默认不截图。

## 仓库与路径

| 仓库 | 工作目录（git） | remote | 发布方式 |
| --- | --- | --- | --- |
| dsh-plugin-hub（包名 `dsh-plugin`） | `/Users/penglei/file/code/apiya/bbzc-suite/dsh-plugin-workspace/dsh-plugin-hub` | GitHub `dshplugin/dsh-plugin-hub` | npm + GitHub Release |
| dsh-plugin-api | `/Users/penglei/file/code/apiya/bbzc-suite/dsh-plugin-workspace/dsh-plugin-api` | Gitee `yacuo/dsh-plugin-api` | AI 写记录 + build；**部署用户跑** |
| 本地工具 | `/Users/penglei/file/code/apiya/bbzc-suite/dsh-plugin-workspace/dsh-plugin-hub-tools` | 无（不入库） | `cdp.mjs` / `issue-ops.mjs` |

## 阶段 0 · 勘察

```bash
cd "$HUB"
git status                                  # 需要发版的改动先提交
git log --oneline origin/main..HEAD         # 本次要发的内容
npm run typecheck
npm test
```

判据：列出本次要发的修复/功能，逐条对得上 diff。

## 阶段 1 · Issue 处置（回复 → 关闭 → 再发布）

```bash
node "$TOOLS/issue-ops.mjs" list            # 编号/仓库/线上是否已收录/语言
```

判定（先核验 `dsh-plugin` topic；同行名单见 `../dsh-plugin-pipeline/data/blacklist/deny-repos.json` 带「同行插件市场」的条目）：

| 情况 | 话术 |
| --- | --- |
| 同类插件商城 | C（含蓄） |
| 非同类 + 已收录 | B |
| 非同类 + 未收录 | A |
| 不符合收录条件 | D + 真实原因 |

- 话术与执行方式见 `docs/GitHub Issue 回复模板.md`。
- 中文 issue 中文，英文 issue 英文。
- 回复与关闭一步完成（`Close with comment`）。
- 判据：`node "$TOOLS/issue-ops.mjs" list` 返回空数组。

## 阶段 2 · npm 认证

```bash
npm whoami        # 期望 dshplugin
```

- `E401` = token 失效；`E403` 要求 2FA = 缺 bypass。
- 重建（有效期 7 天）：

| 字段 | 值 |
| --- | --- |
| 页面 | `https://www.npmjs.com/settings/dshplugin/tokens/granular-access-tokens/new` |
| Token name | `dsh-plugin hub release <MMDD>`（重名会报 Duplicate） |
| Expiration | **7 days** |
| Permissions | `Read and write (publish and stage)` |
| Packages | `All packages` |
| Bypass 2FA | **勾选** |

- 页面点 `Generate token` → 点复制 →
  ```bash
  T=$(pbpaste); printf 'len=%s\n' "${#T}"
  npm config set //registry.npmjs.org/:_authToken="$T"
  npm whoami
  printf '' | pbcopy
  ```
- 禁止打印 token 本体。判据：`npm whoami` = `dshplugin`。

## 阶段 3 · 升版 + tag

```bash
git push
npm version {VERSION} -m "chore(release): v{VERSION}"
git push && git push origin v{VERSION}
```

判据：远端 main 有新提交，tag 存在。

## 阶段 4 · npm publish

```bash
npm publish
```

判据：退出码 0，无 E403，无 `verify-release` 拦截。

## 阶段 5 · GitHub Release

真实 Chrome（附录 C）：页面 `https://github.com/dshplugin/dsh-plugin-hub/releases/new?tag=v{VERSION}`

- Title：`v{VERSION} — {英文一句话定位}`
- Body：阶段 3 的英文定稿
- 不勾 draft / pre-release → `Publish release`
- 归档：英文定稿写入 `docs/releases/{VERSION}.md`，提交推送

```bash
printf 'docs(release): add the v{VERSION} release note' > /tmp/msg.txt
git add docs/releases/{VERSION}.md && git commit -F /tmp/msg.txt && git push
```

判据：Release 页 `draft=false`；`docs/releases/{VERSION}.md` 已推送。

## 阶段 6 · 核验

```bash
curl -sS --max-time 20 -o /dev/null -w '%{http_code}\n' \
  https://registry.npmjs.org/dsh-plugin/-/dsh-plugin-{VERSION}.tgz    # 200
curl -sS --max-time 20 https://registry.npmjs.org/dsh-plugin | node -e \
  "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log('latest=',j['dist-tags'].latest,'| has:',!!j.versions['{VERSION}'])})"
```

CDN 有延迟，不因首次 404 重发。判据：`latest` = 新版本。

## 阶段 7 · hub 产物同步

`npm publish` 的 prepack 会重建 `client/client.js`：

```bash
git show HEAD:client/client.js | sed 's/,$//' | sort > /tmp/a.txt
sed 's/,$//' client/client.js | sort > /tmp/b.txt
diff /tmp/a.txt /tmp/b.txt
```

- 无输出 → 纯 CSS 键序抖动：`git checkout -- client/client.js`
- 只有版本号变化 → 保留，提交：

```bash
printf 'build: sync the bundled client output for v{VERSION}' > /tmp/msg.txt
git add -f client/client.js && git commit -F /tmp/msg.txt && git push
```

判据：`git status` 干净。

## 阶段 8 · api 发布记录 + 构建（部署用户执行）

工作目录 `$API`。

1. 写中文记录 `releases/{YYYY-MM-DD}-v{VERSION}.md`（格式照历史），提交推送。
   > `public/hub.json` 由 `releases/` 文件名排序最大的一条生成；漏写 → 已装用户「可更新」徽标不亮。
2. `npm run build`，确认 `public/hub.json` 版本号 = 本版。
3. 部署交给用户：

```bash
/Users/penglei/file/code/apiya/bbzc-suite/dsh-plugin-workspace/dsh-plugin-api/ops/deploy.sh
```

- 凭据在 `.env`（回退 `../dsh-plugin-pipeline/.env`）；AI 不代跑、不翻凭据。
- 已 build 可加 `--skip-build`；输出不接管道。

判据：用户部署后线上 `https://api.dsh-plugin.org/hub.json` = 本版。

## 阶段 9 · 主站部署（用户执行）

```bash
cd dsh-plugin && bash shell/deploy-cf-pages.sh
```

AI 不代跑。判据：线上收录数与产物一致。

## 阶段 10 · 收尾

- 两仓库 `git status` 干净、已推送
- GitHub Release `draft=false`
- npm `latest` = 新版本
- api `hub.json` = 新版本（用户部署后）
- 清空剪贴板

---

## 附录 A · 故障速查

| 症状 | 处理 |
| --- | --- |
| `npm whoami` E401 | 阶段 2 重建 token |
| `publish` E403 要求 2FA | 重建并勾 Bypass 2FA |
| `Duplicate token names are not allowed` | Token name 加日期后缀 |
| 刚发布查 npm 还是旧版 | CDN 延迟，等几分钟，不重发 |
| `git add` 提示被忽略 | `lib` / `client` 用 `git add -f` |
| `git commit -m "$(cat <<EOF…)"` 静默不提交 | 用 `-F /tmp/msg.txt` |
| 连不上真实 Chrome | 附录 C.1 |
| 反复弹「允许」 | 走成 MCP / 新浏览器了，改 C.2 直连 |

## 附录 B · 本地排除恢复

`git clone` / 换机后补一次：

```bash
printf '\ndocs/release-process.md\ndocs/GitHub Issue 回复模板.md\n' >> .git/info/exclude
git check-ignore -v docs/release-process.md
```

---

## 附录 C · 浏览器控制（真实 Chrome，只点一次允许）

**通道选择**

| 场景 | 通道 |
| --- | --- |
| 批量 Issue（≥3） | `node "$TOOLS/issue-ops.mjs" reply /tmp/jobs.json` |
| 一次性表单（npm token / GitHub Release） | TRAE 浏览器插件（`external_browser_*`） |
| 其他一次性任务 | `node "$TOOLS/cdp.mjs" run /tmp/task.mjs` |

**前置（用户只做一次）**：真实 Chrome 打开 `chrome://inspect/#remote-debugging` → 开启远程调试；macOS 首次弹窗点一次允许。

**通用规则**

- 禁用 chrome-devtools MCP（会拉起 Chrome for Testing，反复要允许）。
- 一个进程、一条连接跑完；复用现有标签页，结束还原。
- 先校验登录：GitHub `meta[name="user-login"]`；npm 跳 `/login` 即未登录 → 停下让用户登录。
- **默认不截图**。读数据用 `evaluate` 取字段；找元素用 `snapshot({ compact: true, interactive: true })`。
- 表单是 React 受控组件：原生 setter + `input`/`change`，或真实鼠标事件。

**cdp.mjs**

```bash
node "$TOOLS/cdp.mjs" eval "document.title"
node "$TOOLS/cdp.mjs" open https://example.com
node "$TOOLS/cdp.mjs" run /tmp/task.mjs   # export default async ({ evaluate, navigate, click, clickElement, clickAt, type, selectAll, setInput, sleep, waitFor, send }) => {}
```
