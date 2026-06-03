# Gemini Telegram Secretary Bot

一个用 Gemini API 做 Telegram AI 秘书的 bot。它可以总结别人发来的消息，判断是否需要你回复；在 Telegram Secretary Mode / Business 连接中，还可以以秘书身份把判断结果回复给对方，信息不足时请对方补充后重新判断。

## 准备

1. 复制环境变量文件：

   ```bash
   cp .env.example .env
   ```

2. 编辑 `.env`：

   ```bash
   TELEGRAM_BOT_TOKEN=你的 Telegram bot token
   GEMINI_API_KEY=你的 Gemini API key
   GEMINI_MODEL=gemini-3.5-flash
   ```

   你给出的 Telegram token 应该放在 `.env` 里，不要提交到仓库。

## 运行

```bash
npm start
```

## 用 PM2 运行

```bash
npm run pm2:start
```

常用命令：

```bash
npm run pm2:logs
npm run pm2:restart
npm run pm2:stop
pm2 save
```

## 使用

- Secretary Mode：在 Telegram 里把这个 bot 连接为你的 secretary bot，并授权它访问对应聊天。对方私聊你时，bot 会自动收到这些聊天的消息并分析：
  - `pass`：判断需要你处理，先以秘书身份回复对方“这件事需要你处理”。如果配置了 `OWNER_CHAT_ID`，同时把秘书简报发给你。
  - `need_more`：信息不够，直接让对方补充关键内容，补充后再判断。
  - `ignore`：寒暄、广告、无明确请求时，记录但不打扰你。
- 图片消息：bot 会下载 Telegram 图片并交给 Gemini 识别，判断是否广告、是否需要你处理；明显广告/推广默认不打扰你。
- 表情/贴纸：单独一个表情会直接请对方用文字补充；贴纸会按 emoji、贴纸包和上下文做轻量判断。
- 群聊提醒：群里有人用 `GROUP_TRIGGER_PREFIXES` 配置的关键词开头发消息时，bot 会像私聊一样调用 Gemini 判断是否需要你处理；`pass` 时会邮件通知你，`need_more` 会请对方补充，`ignore` 只在群里轻量回复不打扰你。大小写不敏感，也可以用 bot 的 `@username` 开头触发。
- 群聊摘要：bot 会保存每个群最近 100 条消息；你在群里发 `/summary` 时，会总结你最后一条非命令发言之后的新消息。
- 普通备用用法：如果还没有连接 Secretary Mode，也可以把别人发来的消息复制或转发给 bot，让它给出摘要、是否需要回复、优先级和建议回复。
- 使用权限：默认只有 `OWNER_TELEGRAM_USER_ID` 对应的账号可以私聊 bot、执行命令或直接 `@bot`；群里其他人用配置的群聊前缀呼叫秘书仍会被记录判断。
- 清空上下文：`/reset`
- 查看当前聊天 ID：`/whoami`
- 查看帮助：`/help`

注意：连接 Secretary Mode 后，bot 只能读取你在 Telegram 设置里授权管理的聊天。要代表你回复，还需要给它回复权限；代码会通过 `can_reply` 判断是否允许回复。

## 可选配置

`.env` 支持这些变量：

- `OWNER_DISPLAY_NAME`：对外和 prompt 中显示的主人名称，默认 `用户`。
- `SECRETARY_DISPLAY_NAME`：对外和 prompt 中显示的秘书名称，默认 `AI 秘书`。
- `BOT_PERSONA`：调整回复风格；留空时会根据 `OWNER_DISPLAY_NAME` 和 `SECRETARY_DISPLAY_NAME` 自动生成。
- `OWNER_CHAT_ID`：你的 Telegram chat id。先私聊 bot 发送 `/whoami` 获取，然后填到 `.env`。
- `AUTO_ACK_PRIVATE`：普通私聊 bot 时是否自动回复“收到，我会转告”。
- `GEMINI_API_KEY`：Gemini API key。
- `GEMINI_MODEL`：Gemini 模型，默认 `gemini-3.5-flash`。
- `GEMINI_BASE_URL`：Gemini REST API base URL，默认 `https://generativelanguage.googleapis.com/v1beta`。
- `GEMINI_TIMEOUT_MS`：Gemini 单次判断超时时间。
- `BOT_LANGUAGE`：默认 `zh-CN`。
- `ALWAYS_REPLY_IN_GROUPS`：设为 `true` 后，bot 会回复群里看到的所有消息。
- `MAX_CONTEXT_MESSAGES`：保留的上下文条数。
- `EMAIL_CONTEXT_MESSAGES`：邮件通知里附带的最近上下文条数。
- `EMAIL_AI_SUMMARY_ENABLED`：邮件通知是否再调用 Gemini 合并总结上下文，默认 `true`；失败时回退到原始结构化邮件。
- `POLL_TIMEOUT_SECONDS`：Telegram 长轮询超时时间。
- `NOTIFICATION_TIMEZONE`：邮件里的通知时间时区，默认 `Asia/Shanghai`。
- `AUTO_PAUSE_REPLY_ON_OWNER_REPLY`：你本人在 business chat 回复后，暂停 bot 对外自动回复，默认 `true`。
- `OWNER_REPLY_PAUSE_HOURS`：接管后暂停自动回复的小时数，默认 `24`。
- `NOTIFY_DURING_OWNER_PAUSE`：接管暂停期间是否继续邮件通知你，默认 `true`。
- `OWNER_PAUSE_EMAIL_COOLDOWN_MINUTES`：接管期间同一对话邮件冷却时间，默认 `30`。
- `OWNER_PAUSE_EMAIL_DIGEST_MESSAGES`：接管期间同一对话累计多少条未通知消息后发送聚合邮件，默认 `3`。
- `OWNER_PAUSE_URGENT_BYPASS`：高优先级消息是否绕过接管期间邮件冷却，默认 `true`。
- `TAKEOVER_STATE_FILE`：接管状态持久化文件，默认 `data/takeover-state.json`。
- `BOT_LOOP_DETECTION_ENABLED`：是否检测自动回复循环，默认 `true`；官方 bot 发送者会通过 Telegram `message.from.is_bot` 直接跳过。
- `BOT_LOOP_REPEATED_TEXT_THRESHOLD`：同一对话连续收到相同文本多少次后静默，默认 `2`。
- `CHAT_MEMORY_FILE`：对话上下文持久化文件，默认 `data/chat-memory.json`。
- `CHAT_MEMORY_TTL_DAYS`：对话上下文保留天数，默认 `7`。
- `GROUP_MEMORY_FILE`：群聊近期消息持久化文件，默认 `data/group-memory.json`。
- `GROUP_MEMORY_MAX_MESSAGES`：每个群最多保留多少条近期消息，默认 `100`。
- `GROUP_MEMORY_TTL_DAYS`：群聊近期消息最多保留多少天，默认 `7`。
- `MESSAGE_BATCH_DEBOUNCE_SECONDS`：未接管时，同一对话连续文字消息聚合多久后再调用一次 Gemini，默认 `45`。
- `OWNER_PAUSE_BATCH_DEBOUNCE_SECONDS`：你接管后，同一对话连续文字消息聚合多久后再判断是否邮件通知，默认 `180`。
- `URGENT_KEYWORD_BYPASS_BATCH`：消息命中紧急关键词时是否跳过聚合等待并立即判断，默认 `true`。
- `URGENT_KEYWORDS`：紧急关键词正则，默认包含“急、马上、电话、付款、会议、到楼下、诈骗、钓鱼、违法、可疑”等。
- `IMAGE_ANALYSIS_ENABLED`：是否启用 Gemini 图片识别，默认 `true`。
- `IMAGE_MAX_BYTES`：单张图片下载后允许分析的最大字节数，默认 `7000000`。
- `GROUP_MENTION_ENABLED`：是否监听群聊里的秘书呼叫消息，默认 `true`。
- `GROUP_MENTION_DEBOUNCE_SECONDS`：同一群短时间秘书呼叫聚合多久后再判断，默认 `60`。
- `GROUP_TRIGGER_PREFIXES`：群聊里触发秘书判断的消息前缀，逗号分隔，默认 `Fina`；大小写不敏感。消息以 bot 的 `@username` 开头也会触发。
- `STRICT_SENDER_IDS`：需要更严格过滤的 Telegram user id，逗号分隔；命中后只有明确、具体、需要你处理的信息才会 `pass`。
- `STRICT_SENDER_USERNAMES`：需要更严格过滤的 Telegram username，逗号分隔，不需要写 `@`。
- `OWNER_TELEGRAM_USER_ID`：你的 Telegram 用户 ID；用于限制普通 bot 命令权限和判断你的发言。
- `RESTRICT_BOT_USAGE_TO_OWNER`：是否只允许 `OWNER_TELEGRAM_USER_ID` 使用普通 bot 私聊、命令和直接 `@bot`，默认 `true`。
- `EMAIL_NOTIFY_ENABLED`：设为 `true` 后，`pass` 判定会发送邮件通知；Gemini 超时、失败或无法解析判断时也会发送兜底通知。
- `EMAIL_TO`：通知收件邮箱，多个邮箱可用逗号分隔。
- `EMAIL_FROM`：发件人，例如 `Telegram Secretary <bot@example.com>`。
- `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS`：SMTP 发信配置，基于 `nodemailer`。

## 检查语法

```bash
npm run check
```
