# Grok Telegram Secretary Bot

一个用 Grok 做 Telegram AI 秘书的 bot。它可以总结别人发来的消息，判断是否需要你回复；在 Telegram Secretary Mode / Business 连接中，还可以以 AI 秘书身份把判断结果回复给对方，信息不足时请对方补充后重新判断。

## 准备

1. 复制环境变量文件：

   ```bash
   cp .env.example .env
   ```

2. 编辑 `.env`：

   ```bash
   TELEGRAM_BOT_TOKEN=你的 Telegram bot token
   GROK_PROVIDER=cli
   ```

   你给出的 Telegram token 应该放在 `.env` 里，不要提交到仓库。

   如果想改用 xAI API：

   ```bash
   GROK_PROVIDER=xai
   XAI_API_KEY=你的 xAI API key
   XAI_MODEL=grok-4-latest
   ```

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
  - `pass`：判断需要你处理，先以 AI 秘书身份回复对方“这件事需要 Fndroid 处理”。如果配置了 `OWNER_CHAT_ID`，同时把 AI 秘书简报发给你。
  - `need_more`：信息不够，直接让对方补充关键内容，补充后再判断。
  - `ignore`：寒暄、广告、无明确请求时，记录但不打扰你。
- 普通备用用法：如果还没有连接 Secretary Mode，也可以把别人发来的消息复制或转发给 bot，让它给出摘要、是否需要回复、优先级和建议回复。
- 清空上下文：`/reset`
- 查看当前聊天 ID：`/whoami`
- 查看帮助：`/help`

注意：连接 Secretary Mode 后，bot 只能读取你在 Telegram 设置里授权管理的聊天。要代表你回复，还需要给它回复权限；代码会通过 `can_reply` 判断是否允许回复。

## 可选配置

`.env` 支持这些变量：

- `BOT_PERSONA`：调整回复风格。
- `OWNER_CHAT_ID`：你的 Telegram chat id。先私聊 bot 发送 `/whoami` 获取，然后填到 `.env`。
- `AUTO_ACK_PRIVATE`：普通私聊 bot 时是否自动回复“收到，我会转告”。
- `GROK_PROVIDER`：`cli` 使用本机 Grok Build；`xai` 使用 xAI API。
- `GROK_CLI_PATH`：本机 `grok` 命令路径，默认 `grok`。
- `GROK_CLI_TIMEOUT_MS`：Grok CLI 单次生成超时时间。
- `GROK_CLI_WEB_SEARCH`：是否允许 Grok CLI 联网搜索，默认 `true`。
- `BOT_LANGUAGE`：默认 `zh-CN`。
- `ALWAYS_REPLY_IN_GROUPS`：设为 `true` 后，bot 会回复群里看到的所有消息。
- `MAX_CONTEXT_MESSAGES`：保留的上下文条数。
- `POLL_TIMEOUT_SECONDS`：Telegram 长轮询超时时间。
- `EMAIL_NOTIFY_ENABLED`：设为 `true` 后，`pass` 判定会发送邮件通知；Grok 超时、失败或无法解析判断时也会发送兜底通知。
- `EMAIL_TO`：通知收件邮箱，多个邮箱可用逗号分隔。
- `EMAIL_FROM`：发件人，例如 `Telegram Secretary <bot@example.com>`。
- `SMTP_HOST` / `SMTP_PORT` / `SMTP_SECURE` / `SMTP_USER` / `SMTP_PASS`：SMTP 发信配置，基于 `nodemailer`。

## 检查语法

```bash
npm run check
```
