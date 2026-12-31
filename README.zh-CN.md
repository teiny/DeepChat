# DeepChat 多端客户端

基于 [deepseek-ai/chat-demo](https://github.com/deepseek-ai/chat-demo) 改造，使用 Vue 3 + Vite 共用聊天界面和业务逻辑，支持 uTools 插件和纯静态 Web。

## 构建和使用

需要 Node.js 24、pnpm 11。

~~~sh
pnpm install --frozen-lockfile
pnpm build
~~~

| 发行版 | 单独构建 | 产物与使用方式 |
| --- | --- | --- |
| Web | `pnpm build:web` | 将 `build/web/` 部署到静态 HTTP(S) 服务，无需应用后端。 |
| uTools | `pnpm build:utools` | 在 uTools 开发者工具导入 `dist/plugin.json`，通过 DeepChat 指令打开。 |

`pnpm build` 默认只构建 Web，适用于 Cloudflare 等托管平台。`pnpm build:all` 同时构建 Web 和 uTools 两个目标。

本地开发运行 `pnpm dev`，地址为 `http://localhost:8090`。uTools 实时开发使用源码根目录的 `plugin.json`；日常使用导入 `dist/plugin.json`，无需启动开发服务。重建后重新加载插件以读取新资源；preload 变更需重启插件实例。

Web 构建部署到 HTTPS 后，可通过 Chrome 或 Edge 的浏览器菜单安装 DeepChat。iPhone 或 iPad 的 Safari 可使用「分享 → 添加到主屏幕」，并启用「打开为网页 App」（若有该选项）。首次在线加载完成后，离线仍可打开界面并查看当前浏览器保存的会话。生成回复和 WebDAV 同步需要联网。新版资源就绪后，关闭同一站点所有 DeepChat 窗口和标签页，再打开即可切到新版。

## Cloudflare Workers 自动部署

仓库根目录的 `wrangler.jsonc` 配置了 Workers 静态资源部署，发布目录为 `build/web`，无需编写 Worker 处理函数、部署 Shell 脚本或 GitHub Actions 发布流程。

将代码推送到自己的 GitHub 仓库，在 Cloudflare Workers 中关联该仓库，并核对以下设置：

| 设置 | 值 |
| --- | --- |
| Worker 名称 | `deepchat`，与 `wrangler.jsonc` 的 `name` 一致 |
| 根目录 | 仓库根目录 |
| 生产分支 | `main` |
| 构建命令 | `pnpm run build` |
| 部署命令 | `pnpm run deploy`，也可保留默认的 `npx wrangler deploy` |

Cloudflare 从 `.node-version` 和 `package.json` 的 `packageManager` 读取 Node.js、pnpm 版本，并根据锁文件安装依赖。关联完成后，推送到生产分支会触发 Cloudflare 构建及发布。`build:all` 继续用于本地或 CI 检查两个发行版，云端只需执行 `build`。

Wrangler 的 `build.command` 不作为 Workers Builds 的 CI 构建设置；因此本项目在 Cloudflare 构建阶段运行 `build`、部署阶段运行 `deploy`，避免重复构建。相关行为见 [Workers Builds 配置](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/)和[构建镜像版本选择](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/)。

此部署只托管 Web 文件。DeepSeek API Key 和 WebDAV 凭据仍由用户在应用中配置，不需要填写为 Cloudflare 构建变量。WebDAV 服务需允许正式域名及实际使用的预览域名跨域访问。

本地可在 `pnpm build` 后运行 `pnpm exec wrangler deploy --dry-run` 校验配置和发布目录；实际执行 `pnpm run deploy` 会向 Cloudflare 发布，需先完成账号授权。

## WebDAV 同步

在设置中填写自己的 WebDAV **已有目录**地址、用户名和密码或应用密码。建议为应用创建专用目录；多设备填写同一地址，先测试连接，再保存并开启自动同步。

- 本地保存独立于网络，未配置 WebDAV 时也可聊天。开启后，在启动、回到前台、联网和本地同步内容变化时触发；成功后不再定时轮询，也可手动立即同步。
- 本地变更合并等待 1.5 秒；前台事件在最近一次成功同步后的 60 秒内、且无待上传变更时跳过。同一实例同时只执行一个同步任务，期间的新变更合并为后续一轮。API Key 等本机配置、相同内容的重复保存不触发同步。
- 失败后按 30 秒、1 分钟、2 分钟、4 分钟、8 分钟、10 分钟退避重试，随后保持 10 分钟；自动事件遵守退避，手动同步可立即重试，成功后重置退避。持续停留在前台且没有其他触发时，其他设备的修改会在下次触发同步后显示。
- 服务必须支持 GET、PUT、DELETE、强 ETag、If-Match 和 If-None-Match 条件写入。连接测试会创建并删除一个临时探测文件。
- Web 版直接连接 WebDAV，服务需允许当前页面跨域访问，允许 Authorization、Content-Type、If-Match、If-None-Match 请求头。文件 GET 响应需返回强 ETag，并包含 `Access-Control-Expose-Headers: ETag`；仅在 OPTIONS 响应中添加该头无效。uTools 正常而 Web 提示 ETag 不可读取时，优先核对这项配置，同时确认代理未将 ETag 改为 `W/` 开头的弱 ETag。HTTPS 页面应连接 HTTPS 服务。本项目不提供转发服务。
- uTools 使用 preload 原生 HTTP，不依赖浏览器的 CORS 放行。
- 远端保存按会话版本命名的 JSON 内容和索引清单。内容先写、索引最后通过 ETag 条件提交；并发修改保留冲突副本，删除记录阻止离线旧副本重新出现。过期内容文件在提交清单后回收，失败时后续重试。
- 聊天、全部消息分支和普通偏好参与同步。API Key、WebDAV 地址及凭据只保存在当前设备，不进入远端清单；本地凭据未增加额外加密。

## 本地数据与附件

Web 和 uTools 使用独立 IndexedDB 保存聊天及配置；新数据不再写入 uTools 云同步数据库。旧版 uTools 本机聊天和偏好首次启动时读取一次，迁移完成后使用新仓库，旧库保留。

- 附件只同步文件名、大小、类型、来源设备、原路径或平台引用，以及 DeepSeek file_id，原件不写入 WebDAV。
- uTools 选择或拖入的原文件在原路径读取，粘贴图片等没有原路径的文件转存到插件本机目录。
- 浏览器无法可靠取得原文件绝对路径，附件以本机 Blob 保存。
- 删除聊天后，仅清理没有其他会话或消息分支引用的托管副本，保留用户原文件。跨设备删除在来源设备下次拉取后清理；草稿取消、重启遗留副本和清理失败也有对应回收处理。
- 其他设备展示附件来源，不能直接打开来源设备原件。file_id 失效时，来源设备可读取本地原件补传；本机原件不可用时需重新提供文件。
- 聊天和附件上传会将相应内容发送到 DeepSeek API。语音输入与朗读功能已移除，不调用 ASR/TTS 接口。无历史导入或导出入口。

## 检查

~~~sh
pnpm type
pnpm lint
pnpm test
pnpm build
pnpm build:all
node --test test/browser.cjs
~~~

浏览器回归需要先构建 Web，以及本机 Chrome、Edge 或 Playwright Chromium；可通过 BROWSER_PATH 指定浏览器。测试使用模拟 WebDAV 和 DeepSeek，不调用真实计费接口，并在结束时关闭浏览器和临时 HTTP 服务。

单元和集成测试覆盖 WebDAV 条件写入、离线恢复、并发冲突、删除传播、凭据隔离、旧 uTools 数据读取、附件引用清理。浏览器回归覆盖双设备恢复和删除、附件回收、文本拖选、桌面/窄屏设置入口，并检查不存在语音入口或语音接口请求。

本地迁移备份目录 `legacy/react/` 和 `test/legacy/` 不纳入版本管理，也不参与当前构建或测试。

## 许可证

MIT；分发时保留 LICENSE。第三方依赖遵循其各自许可证。
