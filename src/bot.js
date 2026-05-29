import { spawn } from "node:child_process";
import nodemailer from "nodemailer";

const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
const xaiApiKey = process.env.XAI_API_KEY;
const xaiModel = process.env.XAI_MODEL || "grok-4-latest";
const grokProvider = process.env.GROK_PROVIDER || (xaiApiKey ? "xai" : "cli");
const grokCliPath = process.env.GROK_CLI_PATH || "grok";
const grokCliTimeoutMs = Number(process.env.GROK_CLI_TIMEOUT_MS || 120000);
const grokCliWebSearch = process.env.GROK_CLI_WEB_SEARCH !== "false";
const ownerChatId = process.env.OWNER_CHAT_ID || "";
const autoAckPrivate = process.env.AUTO_ACK_PRIVATE === "true";
const botPersona =
  process.env.BOT_PERSONA ||
  "你是 Fndroid 的 Telegram AI 秘书。你的工作是总结别人发来的消息，判断 Fndroid 是否需要回复，并在需要时给出一条可直接发送的建议回复。对外回复必须明确自己是 AI 秘书，避免让对方误以为是真人。输出要简洁、明确、偏实用。";
const botLanguage = process.env.BOT_LANGUAGE || "zh-CN";
const alwaysReplyInGroups = process.env.ALWAYS_REPLY_IN_GROUPS === "true";
const maxContextMessages = Number(process.env.MAX_CONTEXT_MESSAGES || 12);
const pollTimeoutSeconds = Number(process.env.POLL_TIMEOUT_SECONDS || 30);
const emailNotifyEnabled = process.env.EMAIL_NOTIFY_ENABLED === "true";
const emailTo = process.env.EMAIL_TO || "";
const emailFrom = process.env.EMAIL_FROM || process.env.SMTP_USER || "";
const smtpHost = process.env.SMTP_HOST || "";
const smtpPort = Number(process.env.SMTP_PORT || 587);
const smtpSecure = process.env.SMTP_SECURE === "true";
const smtpUser = process.env.SMTP_USER || "";
const smtpPass = process.env.SMTP_PASS || "";

const telegramBaseUrl = `https://api.telegram.org/bot${telegramToken}`;
const chatMemory = new Map();
const businessConnections = new Map();
let updateOffset = 0;
let botUsername = "";

if (!telegramToken) {
  fail("Missing TELEGRAM_BOT_TOKEN. Create .env from .env.example first.");
}

if (grokProvider === "xai" && !xaiApiKey) {
  fail("GROK_PROVIDER=xai requires XAI_API_KEY.");
}

process.on("SIGINT", () => {
  console.log("\nStopping Telegram bot.");
  process.exit(0);
});

process.on("SIGTERM", () => {
  console.log("\nStopping Telegram bot.");
  process.exit(0);
});

await bootstrap();
await pollForever();

async function bootstrap() {
  const me = await telegram("getMe");
  botUsername = me.username ? `@${me.username}` : "";
  console.log(`Bot is running as ${botUsername || me.first_name} with ${grokProvider} provider.`);
}

async function pollForever() {
  while (true) {
    try {
      const updates = await telegram("getUpdates", {
        offset: updateOffset,
        timeout: pollTimeoutSeconds,
        allowed_updates: ["message", "business_connection", "business_message", "edited_business_message"],
      });

      for (const update of updates) {
        updateOffset = update.update_id + 1;
        await handleUpdate(update);
      }
    } catch (error) {
      console.error("Polling failed:", error.message);
      await sleep(1500);
    }
  }
}

async function handleUpdate(update) {
  if (update.business_connection) {
    handleBusinessConnection(update.business_connection);
    return;
  }

  if (update.business_message) {
    await handleMessage(update.business_message, { isBusiness: true });
    return;
  }

  if (update.edited_business_message) {
    await handleMessage(update.edited_business_message, { isBusiness: true, isEdited: true });
    return;
  }

  if (update.message) {
    await handleMessage(update.message, { isBusiness: false });
  }
}

function handleBusinessConnection(connection) {
  businessConnections.set(connection.id, connection);
  console.log(
    `Business connection ${connection.id}: enabled=${connection.is_enabled}, can_reply=${connection.can_reply}`,
  );
}

async function handleMessage(message, options = {}) {
  if (!message || !message.chat) return;

  const text = extractText(message);
  if (!text) return;

  const chatId = message.chat.id;
  const command = getCommand(text);

  if (command === "/start" || command === "/help") {
    await sendMessage(chatId, helpText(), { replyToMessageId: message.message_id });
    return;
  }

  if (command === "/whoami") {
    await sendMessage(chatId, `当前 chat id：${chatId}`, { replyToMessageId: message.message_id });
    return;
  }

  if (command === "/reset") {
    chatMemory.delete(chatId);
    await sendMessage(chatId, "已清空这段对话的上下文。", { replyToMessageId: message.message_id });
    return;
  }

  if (!shouldRespond(message, text)) return;

  const businessConnectionId = options.isBusiness ? message.business_connection_id : undefined;
  let businessConnection = null;
  if (options.isBusiness) {
    console.log(
      `Business message received: connection=${businessConnectionId}, chat=${chatId}, from=${formatSender(message)}`,
    );
    businessConnection = await refreshBusinessConnection(businessConnectionId);
  } else {
    await sendChatAction(chatId, "typing");
  }

  try {
    const memoryKey = getMemoryKey(message);
    const decision = await draftSecretaryDecision(memoryKey, message, text, options);
    remember(memoryKey, { role: "user", content: `${formatSender(message)}: ${text}` });
    remember(memoryKey, { role: "assistant", content: decision.owner_report });

    if (options.isBusiness) {
      await handleBusinessDecision(message, decision, businessConnectionId);
      return;
    }

    if (decision.status === "pass") {
      await notifyOwnerByEmail(message, decision);
    }

    if (shouldNotifyOwner(message)) {
      await sendMessage(ownerChatId, `来自 ${formatSender(message)}\n\n${decision.owner_report}`);
      if (autoAckPrivate) {
        await sendMessage(chatId, "收到，我会转告。", { replyToMessageId: message.message_id });
      }
      return;
    }

    await sendMessage(chatId, decision.owner_report, { replyToMessageId: message.message_id });
  } catch (error) {
    console.error("Secretary report failed:", error);
    await notifyOwnerOfDecisionFailure(message, error, options);
    await sendMessage(
      chatId,
      options.isBusiness
        ? "我是 Fndroid 的 AI 秘书，刚刚暂时没能完成判断，已经先记录下来，会交给 Fndroid 看一下。"
        : "我这边整理消息时出错了。你可以稍后再试，或检查 Grok / XAI 配置是否可用。",
      { replyToMessageId: message.message_id, businessConnectionId },
    );
  }
}

async function handleBusinessDecision(message, decision, businessConnectionId) {
  const canReply = canReplyToBusinessMessage(businessConnectionId);
  const senderText = buildSenderDecisionText(decision);

  if (canReply) {
    try {
      await sendMessage(message.chat.id, senderText, {
        businessConnectionId,
        replyToMessageId: message.message_id,
      });
      console.log(`Business reply sent: connection=${businessConnectionId}, chat=${message.chat.id}`);
    } catch (error) {
      console.error(`Business reply failed: ${error.message}`);
      if (ownerChatId) {
        await sendMessage(
          ownerChatId,
          `已收到 business 消息，但无法代表你回复对方：${error.message}\n\n${decision.owner_report}`,
        );
      }
    }
  } else if (ownerChatId) {
    await sendMessage(
      ownerChatId,
      `已收到 business 消息，但当前 BusinessConnection 没有回复权限。\n\n${decision.owner_report}`,
    );
  } else {
    console.warn(`Business reply skipped: no can_reply for connection=${businessConnectionId}`);
  }

  if (ownerChatId && decision.status === "pass") {
    await sendMessage(ownerChatId, `需要你回复：来自 ${formatSender(message)}\n\n${decision.owner_report}`);
  }

  if (decision.status === "pass") {
    await notifyOwnerByEmail(message, decision);
  }
}

async function draftSecretaryDecision(memoryKey, message, text, options = {}) {
  const context = chatMemory.get(memoryKey) || [];
  const prompt = buildPrompt(message, text, options);
  const raw = await generateText(context, prompt);
  return parseSecretaryDecision(raw, message, text, { strict: options.isBusiness });
}

async function generateText(context, prompt) {
  if (grokProvider === "cli") return generateWithGrokCli(context, prompt);
  if (grokProvider === "xai") return generateWithXai(context, prompt);
  throw new Error(`Unsupported GROK_PROVIDER: ${grokProvider}`);
}

async function generateWithXai(context, prompt) {
  const response = await fetch("https://api.x.ai/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${xaiApiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: xaiModel,
      temperature: 0.7,
      messages: [
        {
          role: "system",
          content: `${botPersona}\n回复语言：${botLanguage}\n不要编造事实；只基于当前消息和上下文判断。严格输出 JSON，不要 Markdown。`,
        },
        ...context,
        { role: "user", content: prompt },
      ],
    }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`xAI API ${response.status}: ${body.slice(0, 500)}`);
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error("xAI API returned an empty response.");
  return content;
}

async function generateWithGrokCli(context, prompt) {
  const fullPrompt = [
    botPersona,
    `回复语言：${botLanguage}`,
    "不要修改本地文件，不要运行命令。",
    "严格输出 JSON，不要 Markdown，不要解释 JSON 之外的内容。",
    "",
    context.length ? "最近上下文：" : "",
    ...context.map((item) => `${item.role}: ${item.content}`),
    "",
    prompt,
  ].join("\n");

  const args = [
    "-p",
    fullPrompt,
    "--no-alt-screen",
    "--output-format",
    "json",
    "--no-plan",
    "--max-turns",
    "6",
    "--cwd",
    process.cwd(),
  ];

  if (!grokCliWebSearch) {
    args.push("--disable-web-search");
  }

  return runGrokCli(args);
}

function runGrokCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(grokCliPath, args, {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`grok CLI timed out after ${grokCliTimeoutMs}ms`));
    }, grokCliTimeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    child.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });

    child.on("close", (code) => {
      clearTimeout(timeout);
      if (code !== 0) {
        reject(new Error(cleanOutput(stderr || stdout || `grok exited with ${code}`)));
        return;
      }

      const output = parseGrokJson(stdout) || cleanOutput(stdout).trim();
      if (!output) {
        reject(new Error("grok CLI returned an empty response."));
        return;
      }
      resolve(output);
    });
  });
}

function buildPrompt(message, text, options = {}) {
  const forwardedFrom = message.forward_origin
    ? `\n转发信息：${formatForwardOrigin(message.forward_origin)}`
    : "";
  const repliedText = extractText(message.reply_to_message);
  const replyContext = repliedText ? `\n上一条被回复的消息：\n${repliedText}\n` : "";

  return `请作为 Fndroid 的 Telegram AI 秘书，分析下面这条消息，并决定是否应该通过给 Fndroid 处理。${forwardedFrom}${replyContext}

发信人：${formatSender(message)}
聊天类型：${message.chat.type}
是否是 Telegram Secretary Mode 代收消息：${options.isBusiness ? "是" : "否"}
当前是否已配置通知我的方式：${ownerChatId ? "是" : "否"}
消息内容：
${text}

请只输出一个 JSON 对象，字段如下：
{
  "status": "pass | need_more | ignore",
  "need_owner_reply": true,
  "priority": "high | medium | low",
  "summary": "一句话总结对方想表达什么",
  "reason": "一句话说明判断依据",
  "missing_info": "如果 status 是 need_more，写清楚缺什么；否则为空字符串",
  "owner_report": "给 Fndroid 的 AI 秘书简报，包含摘要、优先级、原因和建议处理方式",
  "reply_to_sender": "给对方的回复。必须以 AI 秘书身份表达。pass 时告诉对方已判断需要 Fndroid 处理；need_more 时礼貌请对方补充缺失信息；ignore 时告诉对方已收到但暂不打扰 Fndroid"
}

判断规则：
- pass：事情具体、与我有关、需要我亲自决定或回复。
- need_more：意图不清、缺少时间/金额/目标/背景/链接/具体问题，无法判断是否值得打扰我。
- ignore：寒暄、广告、无明确请求、明显不需要我回复。
- reply_to_sender 必须明确说明你是 Fndroid 的 AI 秘书，不要假装是真人。
- reply_to_sender 不要说“系统判断”。
- 如果当前未配置通知我的方式，pass 时不要说“已经通知/提醒 Fndroid”，只说“我是 Fndroid 的 AI 秘书，这件事需要 Fndroid 处理，我会交给他看”。`;
}

function shouldRespond(message, text) {
  if (message.business_connection_id) return true;
  if (message.chat.type === "private") return true;
  if (alwaysReplyInGroups) return true;
  if (botUsername && text.includes(botUsername)) return true;
  return message.reply_to_message?.from?.username === botUsername.replace("@", "");
}

function extractText(message) {
  if (!message) return "";
  return (message.text || message.caption || "").trim();
}

function getCommand(text) {
  return text.split(/\s+/)[0].split("@")[0].toLowerCase();
}

function getMemoryKey(message) {
  if (message.business_connection_id && message.chat?.id) {
    return `business:${message.business_connection_id}:${message.chat.id}`;
  }
  if (message.chat.type === "private" && message.from?.id) {
    return `private:${message.from.id}`;
  }
  return `chat:${message.chat.id}`;
}

function shouldNotifyOwner(message) {
  if (!ownerChatId) return false;
  if (String(message.chat.id) === String(ownerChatId)) return false;
  return message.chat.type === "private";
}

function canReplyToBusinessMessage(businessConnectionId) {
  if (!businessConnectionId) return false;
  const connection = businessConnections.get(businessConnectionId);
  if (!connection) return false;
  return Boolean(
    connection.is_enabled &&
      (connection.can_reply === true ||
        connection.rights?.can_reply === true ||
        connection.rights?.reply === true),
  );
}

async function refreshBusinessConnection(businessConnectionId) {
  if (!businessConnectionId) return null;

  try {
    const connection = await telegram("getBusinessConnection", {
      business_connection_id: businessConnectionId,
    });
    businessConnections.set(businessConnectionId, connection);
    console.log(
      `Business connection refreshed: id=${businessConnectionId}, enabled=${connection.is_enabled}, can_reply=${canReplyToBusinessMessage(businessConnectionId)}`,
    );
    return connection;
  } catch (error) {
    console.warn(`Business connection refresh failed: ${error.message}`);
    return businessConnections.get(businessConnectionId) || null;
  }
}

function formatSender(message) {
  const from = message.from || {};
  const name = [from.first_name, from.last_name].filter(Boolean).join(" ") || "未知用户";
  const username = from.username ? `@${from.username}` : "";
  const id = from.id ? `id:${from.id}` : "";
  return [name, username, id].filter(Boolean).join(" ");
}

function formatForwardOrigin(origin) {
  if (!origin) return "未知";
  if (origin.type === "user") {
    const user = origin.sender_user || {};
    const name = [user.first_name, user.last_name].filter(Boolean).join(" ") || "未知用户";
    const username = user.username ? ` @${user.username}` : "";
    return `${name}${username}`;
  }
  if (origin.type === "hidden_user") return origin.sender_user_name || "隐藏用户";
  if (origin.type === "chat") return origin.sender_chat?.title || "未知聊天";
  if (origin.type === "channel") return origin.chat?.title || "未知频道";
  return origin.type;
}

function remember(chatId, entry) {
  const items = chatMemory.get(chatId) || [];
  items.push(entry);
  chatMemory.set(chatId, items.slice(-maxContextMessages));
}

function parseSecretaryDecision(raw, message, text, options = {}) {
  const parsed = parseJsonObject(raw);
  if (parsed) {
    const status = normalizeStatus(parsed.status);
    return {
      status,
      need_owner_reply: Boolean(parsed.need_owner_reply ?? status === "pass"),
      priority: normalizePriority(parsed.priority),
      summary: String(parsed.summary || "收到一条新消息。").trim(),
      reason: String(parsed.reason || "需要进一步判断。").trim(),
      missing_info: String(parsed.missing_info || "").trim(),
      owner_report: String(parsed.owner_report || "").trim() || fallbackOwnerReport(parsed, message),
      reply_to_sender: String(parsed.reply_to_sender || "").trim() || fallbackSenderReply(status, parsed),
    };
  }

  if (options.strict) {
    throw new Error(`Grok returned an unparseable secretary decision: ${raw.slice(0, 500)}`);
  }

  return {
    status: "need_more",
    need_owner_reply: false,
    priority: "medium",
    summary: `${formatSender(message)} 发来消息：${text}`,
    reason: "模型没有返回可解析的结构化判断。",
    missing_info: "请对方把事情背景、具体诉求和期望你怎么处理说清楚。",
    owner_report: `摘要：${formatSender(message)} 发来消息：${text}\n需要回复：待补充\n优先级：中\n原因：模型没有返回可解析的结构化判断。\n建议：让对方补充背景、具体诉求和期望处理方式。`,
    reply_to_sender: "我是 Fndroid 的 AI 秘书，我先帮你看了一下，这条信息还不够明确。麻烦补充一下背景、具体诉求，以及希望 Fndroid 怎么处理，我再重新判断。",
  };
}

function parseJsonObject(text) {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;

  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

function normalizeStatus(value) {
  const status = String(value || "").toLowerCase();
  if (["pass", "need_more", "ignore"].includes(status)) return status;
  if (status.includes("more") || status.includes("补充")) return "need_more";
  if (status.includes("ignore") || status.includes("否")) return "ignore";
  return "pass";
}

function normalizePriority(value) {
  const priority = String(value || "").toLowerCase();
  if (["high", "medium", "low"].includes(priority)) return priority;
  if (priority.includes("高")) return "high";
  if (priority.includes("低")) return "low";
  return "medium";
}

function fallbackOwnerReport(parsed, message) {
  return [
    `摘要：${parsed.summary || "收到一条新消息。"}`,
    `优先级：${parsed.priority || "medium"}`,
    `原因：${parsed.reason || "需要进一步判断。"}`,
    `建议回复：${parsed.reply_to_sender || "可先让对方补充信息。"}`,
    `发信人：${formatSender(message)}`,
  ].join("\n");
}

function fallbackSenderReply(status, parsed) {
  if (status === "pass") return "收到，我是 Fndroid 的 AI 秘书，我判断这件事需要 Fndroid 看一下，会交给他处理。";
  if (status === "ignore") return "收到，我是 Fndroid 的 AI 秘书，这条我先记录一下，暂时不打扰 Fndroid。";
  const missing = parsed.missing_info || "背景、具体诉求和希望 Fndroid 怎么处理";
  return `我是 Fndroid 的 AI 秘书，我先看了一下，还需要你补充${missing}，我再重新判断要不要交给 Fndroid 处理。`;
}

function buildSenderDecisionText(decision) {
  if (decision.status === "need_more" || decision.status === "ignore") {
    return trimTelegramMessage(decision.reply_to_sender);
  }

  return trimTelegramMessage(decision.reply_to_sender);
}

function helpText() {
  return [
    "我是 Fndroid 的 Telegram AI 秘书，可以总结消息并判断是否需要 Fndroid 回复。",
    "",
    "用法：",
    "1. 启用 Telegram Secretary Mode 并把我连接到你的账号后，我会自动接收被授权聊天里的私聊消息。",
    "2. 我会先总结判断，再回复对方；信息不足时请对方补充后重新判断。",
    "3. 复制或转发消息给我只是未连接 Secretary Mode 时的备用用法。",
    "4. 之后配置 OWNER_CHAT_ID 后，我可以把需要你处理的 AI 秘书简报转发给你。",
    "5. 用 /whoami 查看当前 chat id。",
    "6. 用 /reset 清空当前聊天上下文。",
    "",
    "提示：Secretary Mode 只能读取你在 Telegram 设置里授权给它管理的聊天。",
  ].join("\n");
}

async function notifyOwnerByEmail(message, decision) {
  if (!emailNotifyEnabled) return;

  if (!emailTo || !emailFrom || !smtpHost) {
    console.warn("Email notification skipped: EMAIL_TO, EMAIL_FROM and SMTP_HOST are required.");
    return;
  }

  const subject = `[Secretary] ${priorityLabel(decision.priority)} ${decision.summary}`;
  const body = [
    "Telegram secretary bot 判断有消息需要你处理。",
    "",
    `发信人：${formatSender(message)}`,
    `聊天 ID：${message.chat.id}`,
    `优先级：${priorityLabel(decision.priority)}`,
    "",
    decision.owner_report,
    "",
    `建议给对方的回复：${decision.reply_to_sender}`,
  ].join("\n");

  try {
    await sendEmail({
      from: emailFrom,
      to: emailTo,
      subject,
      text: body,
    });
    console.log(`Email notification sent: to=${emailTo}, chat=${message.chat.id}`);
  } catch (error) {
    console.error(`Email notification failed: ${error.message}`);
  }
}

async function notifyOwnerOfDecisionFailure(message, error, options = {}) {
  const report = [
    "Telegram secretary bot 没能完成判断，需要人工查看。",
    "",
    `场景：${options.isBusiness ? "Telegram Secretary Mode" : "普通 bot 消息"}`,
    `发信人：${formatSender(message)}`,
    `聊天 ID：${message.chat.id}`,
    `错误：${error.message}`,
    "",
    "原始消息：",
    extractText(message) || "[非文本消息]",
  ].join("\n");

  const fallbackDecision = {
    status: "pass",
    priority: "high",
    summary: "秘书 bot 判断失败，需要人工查看",
    owner_report: report,
    reply_to_sender: "",
  };

  await notifyOwnerByEmail(message, fallbackDecision);

  if (ownerChatId) {
    await sendMessage(ownerChatId, report);
  }
}

async function sendEmail({ from, to, subject, text }) {
  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpSecure,
    auth: smtpUser ? { user: smtpUser, pass: smtpPass } : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });

  await transporter.sendMail({ from, to, subject, text });
}

function priorityLabel(priority) {
  if (priority === "high") return "高优先级";
  if (priority === "low") return "低优先级";
  return "中优先级";
}

async function telegram(method, payload = {}) {
  const response = await fetch(`${telegramBaseUrl}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(stripUndefined(payload)),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.ok) {
    throw new Error(data.description || `Telegram API ${response.status}`);
  }
  return data.result;
}

async function sendMessage(chatId, text, options = {}) {
  return telegram("sendMessage", {
    chat_id: chatId,
    business_connection_id: options.businessConnectionId,
    text: trimTelegramMessage(text),
    reply_parameters: options.replyToMessageId ? { message_id: options.replyToMessageId } : undefined,
    disable_web_page_preview: true,
  });
}

async function sendChatAction(chatId, action, options = {}) {
  return telegram("sendChatAction", {
    chat_id: chatId,
    business_connection_id: options.businessConnectionId,
    action,
  });
}

function stripUndefined(value) {
  if (!value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(stripUndefined);
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, stripUndefined(item)]),
  );
}

function trimTelegramMessage(text) {
  return text.length > 3900 ? `${text.slice(0, 3900)}\n\n[内容过长，已截断]` : text;
}

function cleanOutput(text) {
  return text
    .replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "")
    .split("\n")
    .filter((line) => !line.includes(" WARN ") && !line.includes(" ERROR "))
    .join("\n")
    .trim();
}

function parseGrokJson(text) {
  const cleaned = text.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, "");
  const jsonStart = cleaned.lastIndexOf("\n{");
  const candidate = jsonStart >= 0 ? cleaned.slice(jsonStart + 1) : cleaned;

  try {
    const parsed = JSON.parse(candidate);
    return parsed.text?.trim() || "";
  } catch {
    return "";
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
