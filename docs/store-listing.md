# 商店上架材料

Chrome Web Store 与 Edge Add-ons 的填报内容，可直接复制。提交步骤见[发版流程](release.md#商店)，
数据用途以[隐私说明](privacy.md)为准；权限、功能或数据用途变化时同步本页。
短描述来自 `_locales` 的 `app_description`（上限 132 字符，由 `scripts/verify-dist.ts` 守住），不在后台单独填写。

## 基本信息

| 字段 | 内容 |
| --- | --- |
| 名称 | sidesloth |
| 类别 | Tools（工具） |
| 语言 | English、中文（简体） |
| 主页 | `https://github.com/HScarb/sidesloth` |
| 支持网址 | `https://github.com/HScarb/sidesloth/issues` |
| 隐私政策 | `https://github.com/HScarb/sidesloth/blob/main/docs/privacy.md` |
| 首次可见性 | Unlisted（未公开） |

## 详细说明（English）

```text
Too many tabs, videos that run too long, forms nobody wants to fill in? sidesloth sits in your browser's side panel and helps with the page you are already on.

READ LESS, KNOW MORE
• Summarize a page, or ask about it and get answers with citations that jump back to the source text.
• Ask across several tabs at once.
• Add selected text, a screenshot, an image, a PDF or a text file to your question.

GET THE POINT OF A VIDEO
• On YouTube and Bilibili, a summary box turns existing captions into key points and chapters you can click.
• Captioned videos in X posts work too, once you turn that on.

READ IN YOUR LANGUAGE
• Right-click a page to translate it, with the translation next to the original. Choose the same item again to go back.

HAND OVER THE BUSYWORK
• In Agent mode, sidesloth can read tabs in the window, fill in forms and operate pages for you.
• It asks before it submits or deletes anything. Payments, passwords, verification codes and uploads always stay in your hands.

FOR DEVELOPERS
• Record a tab's same-origin API requests after you confirm, or bring selected DevTools Network requests into the chat.
• Extract a page as Markdown, without using a model.

YOUR KEY, YOUR DATA
• Bring your own API key: OpenAI-compatible, OpenAI Responses, Anthropic or Gemini.
• No sidesloth account, server, telemetry or ads. Requests to a model go straight from your browser to the provider you choose.
• Conversations and settings stay on your device. API keys are stored there unencrypted.
• Open source under Apache-2.0.

GOOD TO KNOW
• Apart from Markdown extraction and similar local tools, you need an API key from a model provider, which may charge you.
• Once a model is set up, YouTube and Bilibili videos you open are summarized automatically by default. You can turn this off in settings.
• AI answers can be wrong. Check the citations when it matters.
```

## 详细说明（中文）

```text
标签页太多、视频太长、表单太烦？sidesloth 住在浏览器侧边栏里，帮你处理眼前的网页。

少读一点，多懂一点
• 总结网页，或者直接提问。回答带引用，点一下就跳回原文。
• 可以同时就多个标签页提问。
• 选中的文字、截图、图片、PDF 和文本文件都能加进问题。

视频先看重点
• 在 YouTube 和 B 站，总结框把已有字幕整理成要点和可点击的章节。
• 开启后也支持 X 帖子里带字幕的视频。

用你的语言读网页
• 在网页上点右键即可双语翻译，译文与原文对照。再点一次恢复原文。

把琐事交出去
• Agent 模式可以读取本窗口的标签页、填写表单、操作网页。
• 提交和删除之前都会先问你。付款、密码、验证码和上传始终由你自己完成。

给开发者
• 经你确认后录制标签页的同源 API 请求，或把选中的 DevTools Network 请求带进对话。
• 把网页提取为 Markdown，不需要模型。

你的 Key，你的数据
• 自带 API Key：支持 OpenAI 兼容接口、OpenAI Responses、Anthropic 和 Gemini。
• 没有 sidesloth 账号、服务器、遥测和广告。模型请求从你的浏览器直接发往你选择的服务商。
• 对话和设置保存在本机。API Key 以明文保存在本机。
• 以 Apache-2.0 许可证开源。

使用前请了解
• 除提取 Markdown 等本机功能外，需要模型服务商的 API Key，服务商可能收费。
• 配置模型后，打开 YouTube 和 B 站视频默认会自动总结，可在设置里关闭。
• AI 的回答可能出错，重要内容请核对引用。
```

## 单一用途

```text
sidesloth is a side-panel assistant that helps users understand and act on the web pages they are viewing. Summaries, questions, translation, video-caption summaries, request inspection and page actions all work on the user's own pages, using the AI model provider the user configures.
```

## 权限理由

| 权限 | 填写内容 |
| --- | --- |
| `sidePanel` | Shows the assistant, its conversation and its confirmation prompts beside the current page. |
| `storage` | Stores model provider settings, preferences, the selected model and saved video summaries on the user's device. Nothing is synced. |
| `scripting` | Injects bundled scripts to read, highlight, translate or operate a page when the user asks. It also registers the video summary box on YouTube and Bilibili, and on X only after the user enables it. No remote code is injected. |
| `activeTab` | Gives temporary access to the current page when the user clicks the toolbar icon, including when they have restricted site access. |
| `tabs` | Shows the title and URL of the current tab, lets the user pick other tabs in the window to ask about, and lets Agent mode verify that it is acting on the intended tab. |
| `contextMenus` | Adds "Add to sidesloth" for selected text and "Translate page (bilingual) / Show original" for pages. |
| `favicon` | Shows tab icons from the browser's local cache in the tab picker, without making network requests. |
| `webRequest` | Used only when the user starts an API recording and confirms it. It observes the chosen tab's same-origin Fetch/XHR requests, within limits of 10 minutes, 500 requests and 5 MiB. It never blocks or modifies requests. |
| 主机权限 `<all_urls>` | Users can ask for a summary, translation or action on any site, so the sites cannot be listed in advance. Access is also needed to capture the area a user selects for a screenshot, to contact the model endpoint the user configures (which can be any host), and to observe requests in a recording the user confirmed. Except for the video summary box on YouTube and Bilibili (and X if enabled), no script runs on a page until the user opens the panel or starts a task. Users can restrict site access in the browser. |

## 远程代码

选 **No, I am not using remote code**。

```text
All executable code is bundled in the package. Model responses are treated as data: they are rendered as text or parsed as parameters for a fixed set of built-in tools, and are never executed as code.
```

## 数据用途

勾选以下类别，依据见[商店数据用途申报](privacy.md#商店数据用途申报chrome-web-store--edge-add-ons)：

- Personally identifiable information（个人身份信息）
- Authentication information（身份验证信息）
- Personal communications（个人通信）
- Web history（浏览记录）
- User activity（用户活动）
- Website content（网站内容）

三项声明都勾选：不向第三方出售或转让数据（获准用途除外）；不用于与单一用途无关的目的；不用于判断信用或放贷。

## 给审核人员的测试说明

审核人员需要模型才能测试主要功能。**由 owner 在后台填入一个限额、可随时吊销的测试 Key**，不写进仓库，审核后吊销。

```text
1. Click the sidesloth toolbar icon to open the side panel.
2. Follow the prompt to connect a model. On the settings page, add a provider with the endpoint, API key and model supplied below.
3. Open any article, return to the side panel and choose the page summary suggestion. Click a citation to jump to the source text.
4. Right-click an empty area of the article and choose "Translate page (bilingual) / Show original".
5. Open a YouTube video with captions to see the summary box.

Endpoint: <owner fills in>
API key: <owner fills in>
Model: <owner fills in>
```

## 图片

图标用包内的 `icon/128.png`。截图 1280×800，小宣传图 440×280，放在 [store](design/store/)。
截图由真实扩展界面和自编的示例网页、示例回答拼合而成，没有调用真实模型。
