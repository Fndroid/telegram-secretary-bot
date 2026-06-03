import nodemailer from "nodemailer";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const telegramToken = process.env.TELEGRAM_BOT_TOKEN;
const geminiApiKey = process.env.GEMINI_API_KEY;
const geminiModel = process.env.GEMINI_MODEL || "gemini-3.5-flash";
const geminiBaseUrl = process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta";
const geminiTimeoutMs = Number(process.env.GEMINI_TIMEOUT_MS || 60000);
const ownerChatId = process.env.OWNER_CHAT_ID || "";
const autoAckPrivate = process.env.AUTO_ACK_PRIVATE === "true";
const ownerDisplayName = process.env.OWNER_DISPLAY_NAME || "用户";
const secretaryDisplayName = process.env.SECRETARY_DISPLAY_NAME || "AI 秘书";
const botPersona =
  process.env.BOT_PERSONA ||
  `你是 ${ownerDisplayName} 的 Telegram ${secretaryDisplayName}。你的工作是总结别人发来的消息，判断 ${ownerDisplayName} 是否需要回复，并在需要时给出一条可直接发送的建议回复。对外回复必须明确自己是 ${secretaryDisplayName}，避免让对方误以为是真人。输出要简洁、明确、偏实用。`;
const botLanguage = process.env.BOT_LANGUAGE || "zh-CN";
const alwaysReplyInGroups = process.env.ALWAYS_REPLY_IN_GROUPS === "true";
const maxContextMessages = Number(process.env.MAX_CONTEXT_MESSAGES || 12);
const emailContextMessages = Number(process.env.EMAIL_CONTEXT_MESSAGES || 8);
const emailAiSummaryEnabled = process.env.EMAIL_AI_SUMMARY_ENABLED !== "false";
const pollTimeoutSeconds = Number(process.env.POLL_TIMEOUT_SECONDS || 30);
const emailNotifyEnabled = process.env.EMAIL_NOTIFY_ENABLED === "true";
const emailTo = process.env.EMAIL_TO || "";
const emailFrom = process.env.EMAIL_FROM || process.env.SMTP_USER || "";
const smtpHost = process.env.SMTP_HOST || "";
const smtpPort = Number(process.env.SMTP_PORT || 587);
const smtpSecure = process.env.SMTP_SECURE === "true";
const smtpUser = process.env.SMTP_USER || "";
const smtpPass = process.env.SMTP_PASS || "";
const notificationTimezone = process.env.NOTIFICATION_TIMEZONE || "Asia/Shanghai";
const autoPauseReplyOnOwnerReply = process.env.AUTO_PAUSE_REPLY_ON_OWNER_REPLY !== "false";
const ownerReplyPauseHours = Number(process.env.OWNER_REPLY_PAUSE_HOURS || 24);
const notifyDuringOwnerPause = process.env.NOTIFY_DURING_OWNER_PAUSE !== "false";
const ownerPauseEmailCooldownMinutes = Number(process.env.OWNER_PAUSE_EMAIL_COOLDOWN_MINUTES || 30);
const ownerPauseEmailDigestMessages = Number(process.env.OWNER_PAUSE_EMAIL_DIGEST_MESSAGES || 3);
const ownerPauseUrgentBypass = process.env.OWNER_PAUSE_URGENT_BYPASS !== "false";
const takeoverStateFile = process.env.TAKEOVER_STATE_FILE || join(process.cwd(), "data", "takeover-state.json");
const botLoopDetectionEnabled = process.env.BOT_LOOP_DETECTION_ENABLED !== "false";
const botLoopRepeatedTextThreshold = Number(process.env.BOT_LOOP_REPEATED_TEXT_THRESHOLD || 2);
const chatMemoryFile = process.env.CHAT_MEMORY_FILE || join(process.cwd(), "data", "chat-memory.json");
const chatMemoryTtlDays = Number(process.env.CHAT_MEMORY_TTL_DAYS || 7);
const groupMemoryFile = process.env.GROUP_MEMORY_FILE || join(process.cwd(), "data", "group-memory.json");
const groupMemoryMaxMessages = Number(process.env.GROUP_MEMORY_MAX_MESSAGES || 100);
const groupMemoryTtlDays = Number(process.env.GROUP_MEMORY_TTL_DAYS || 7);
const messageBatchDebounceSeconds = Number(process.env.MESSAGE_BATCH_DEBOUNCE_SECONDS || 45);
const ownerPauseBatchDebounceSeconds = Number(process.env.OWNER_PAUSE_BATCH_DEBOUNCE_SECONDS || 180);
const urgentKeywordBypassBatch = process.env.URGENT_KEYWORD_BYPASS_BATCH !== "false";
const urgentKeywords = process.env.URGENT_KEYWORDS || "急|紧急|马上|立刻|现在|尽快|asap|urgent|电话|打给我|付款|支付|会议|到楼下|到了|故障";
const imageAnalysisEnabled = process.env.IMAGE_ANALYSIS_ENABLED !== "false";
const imageMaxBytes = Number(process.env.IMAGE_MAX_BYTES || 7000000);
const groupMentionEnabled = process.env.GROUP_MENTION_ENABLED !== "false";
const groupMentionDebounceSeconds = Number(process.env.GROUP_MENTION_DEBOUNCE_SECONDS || 60);
const groupTriggerPrefixes = parseList(process.env.GROUP_TRIGGER_PREFIXES || process.env.GROUP_MENTION_PREFIXES || "Fina");
const groupTriggerLabel = groupTriggerPrefixes[0] || "Fina";
const strictSenderIds = new Set(parseList(process.env.STRICT_SENDER_IDS || ""));
const strictSenderUsernames = new Set(parseList(process.env.STRICT_SENDER_USERNAMES || "").map(normalizeUsername));
const restrictBotUsageToOwner = process.env.RESTRICT_BOT_USAGE_TO_OWNER !== "false";
let ownerTelegramUserId = process.env.OWNER_TELEGRAM_USER_ID || "";

const telegramBaseUrl = `https://api.telegram.org/bot${telegramToken}`;
const telegramFileBaseUrl = `https://api.telegram.org/file/bot${telegramToken}`;
const chatMemory = loadChatMemory();
const groupMemory = loadGroupMemory();
const businessConnections = new Map();
const takeoverState = loadTakeoverState();
const pendingMessageBatches = new Map();
let updateOffset = 0;
let botUsername = "";

if (!telegramToken) {
  fail("Missing TELEGRAM_BOT_TOKEN. Create .env from .env.example first.");
}

if (!geminiApiKey) {
  fail("Missing GEMINI_API_KEY. Create .env from .env.example first.");
}

process.on("SIGINT", () => {
  console.log("\nStopping Telegram bot.");
  process.exit(0);
});

process.on("SIGTERM", () => {
  console.log("\nStopping Telegram bot.");
  process.exit(0);
});

await bootstrapWithRetry();
pruneChatMemory();
pruneGroupMemory();
await pollForever();

async function bootstrapWithRetry() {
  let attempt = 0;

  while (true) {
    try {
      await bootstrap();
      return;
    } catch (error) {
      attempt += 1;
      const delayMs = Math.min(60000, 5000 * attempt);
      console.error(`Bootstrap failed: ${error.message}. Retrying in ${delayMs}ms.`);
      await sleep(delayMs);
    }
  }
}

async function bootstrap() {
  const me = await telegram("getMe");
  botUsername = me.username ? `@${me.username}` : "";
  console.log(`Bot is running as ${botUsername || me.first_name} with Gemini provider.`);
  if (restrictBotUsageToOwner && !ownerTelegramUserId) {
    console.warn("RESTRICT_BOT_USAGE_TO_OWNER is enabled but OWNER_TELEGRAM_USER_ID is empty.");
  }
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
  rememberOwnerTelegramUserId(connection);
  console.log(
    `Business connection ${connection.id}: enabled=${connection.is_enabled}, can_reply=${connection.can_reply}`,
  );
}

async function handleMessage(message, options = {}) {
  if (!message || !message.chat) return;

  const text = extractText(message);
  const chatId = message.chat.id;
  const businessConnectionId = options.isBusiness ? message.business_connection_id : undefined;

  if (isGroupChat(message)) {
    console.log(`Group message received: chat=${chatId}, group=${formatChatTitle(message)}, from=${formatSender(message)}, text=${compactText(text || "[non-text]")}`);
  }

  if (isBotSender(message)) {
    console.log(`Bot sender skipped: chat=${chatId}, from=${formatSender(message)}`);
    return;
  }

  if (!options.isBusiness && isGroupChat(message)) {
    rememberGroupMessage(message, text);
  }

  if (shouldHandleGroupMention(message, text)) {
    await handleGroupMentionMessage(message, text, options);
    return;
  }

  if (isUnauthorizedBotInteraction(message, text, options)) {
    console.log(`Unauthorized bot interaction skipped: chat=${chatId}, from=${formatSender(message)}, text=${compactText(text || "[non-text]")}`);
    return;
  }

  if (hasPhoto(message)) {
    await handlePhotoMessage(message, text, options);
    return;
  }

  if (!text && hasSticker(message)) {
    await handleStickerMessage(message, options);
    return;
  }

  if (!text) return;

  const command = getCommand(text);

  if (command === "/start" || command === "/help") {
    await sendMessage(chatId, helpText(), { replyToMessageId: message.message_id });
    return;
  }

  if (command === "/whoami") {
    await sendMessage(chatId, `当前 chat id：${chatId}`, { replyToMessageId: message.message_id });
    return;
  }

  if (command === "/summary" || command === "/groupsummary") {
    await handleGroupSummaryCommand(message, text);
    return;
  }

  if (command === "/reset") {
    chatMemory.delete(chatId);
    chatMemory.delete(getMemoryKey(message));
    clearPendingMessageBatch(getMemoryKey(message), "reset_command");
    await sendMessage(chatId, "已清空这段对话的上下文。", { replyToMessageId: message.message_id });
    return;
  }

  if (!shouldRespond(message, text)) return;

  if (isOnlyEmojiMessage(text)) {
    await handleOnlyEmojiMessage(message, text, options);
    return;
  }

  let businessConnection = null;
  if (options.isBusiness) {
    console.log(
      `Business message received: connection=${businessConnectionId}, chat=${chatId}, from=${formatSender(message)}`,
    );
    businessConnection = await refreshBusinessConnection(businessConnectionId);
    if (isBusinessOwnerMessage(message, businessConnection)) {
      remember(getMemoryKey(message), { role: "user", content: `${ownerDisplayName}: ${text}` });
      markOwnerTakeover(message, businessConnectionId);
      console.log(`Business owner message skipped: connection=${businessConnectionId}, chat=${chatId}`);
      return;
    }

    if (isReplyPausedByOwner(businessConnectionId, chatId)) {
      await enqueueSecretaryMessage(message, text, { ...options, ownerPaused: true });
      return;
    }
  }

  await enqueueSecretaryMessage(message, text, options);
}

async function handleGroupSummaryCommand(message, text) {
  if (!isOwnerTelegramMessage(message)) {
    console.log(`Unauthorized group summary command skipped: chat=${message.chat.id}, from=${formatSender(message)}`);
    return;
  }

  const targetChatId = resolveGroupSummaryTargetChatId(message, text);
  if (!targetChatId) {
    await sendMessage(
      message.chat.id,
      "请在群里发送 /summary，或私聊我发送 /summary 群聊ID。",
      { replyToMessageId: message.message_id },
    );
    return;
  }

  const items = selectUnreadGroupMessages(groupMemory.get(String(targetChatId)) || []);
  if (!items.length) {
    await sendMessage(message.chat.id, "我这里还没有保存到这个群的近期消息。", { replyToMessageId: message.message_id });
    return;
  }

  await sendChatAction(message.chat.id, "typing");

  try {
    const summary = await summarizeGroupMessages(targetChatId, items);
    await sendMessage(message.chat.id, summary, { replyToMessageId: message.message_id });
  } catch (error) {
    console.error(`Group summary failed: ${error.message}`);
    await sendMessage(
      message.chat.id,
      `群聊总结失败：${error.message}`,
      { replyToMessageId: message.message_id },
    );
  }
}

function resolveGroupSummaryTargetChatId(message, text) {
  if (isGroupChat(message)) return message.chat.id;
  const [, rawChatId] = String(text || "").trim().split(/\s+/, 2);
  if (rawChatId && /^-?\d+$/u.test(rawChatId)) return rawChatId;

  const latest = [...groupMemory.entries()]
    .map(([chatId, items]) => ({ chatId, lastAt: new Date(items.at(-1)?.createdAt || 0).getTime() }))
    .sort((a, b) => b.lastAt - a.lastAt)[0];

  return latest?.chatId || "";
}

async function summarizeGroupMessages(chatId, items) {
  const groupTitle = items.at(-1)?.chatTitle || String(chatId);
  const transcript = items.map(formatGroupMemoryLine).join("\n");
  const prompt = `请总结下面这个 Telegram 群最近未读聊天内容，告诉 ${ownerDisplayName} 大家主要聊了什么。

要求：
- 用中文回复，直接输出给 ${ownerDisplayName} 看，不要 JSON。
- 先给 1 句总览，再列出 3-6 个要点。
- 如果有明确需要 ${ownerDisplayName} 关注、回复、决策、查看的内容，单独列出“需要关注”。
- 如果没有需要 ${ownerDisplayName} 处理的内容，写“需要关注：暂无明确需要你处理的事项”。
- 提到群成员时，优先保留聊天记录里的 @username，例如 @someone；这样 Telegram 可以直接点击进入私聊。
- 没有 @username 的成员才使用显示名，不要输出 id。
- 不要编造消息里没有的信息。
- 不要输出聊天 ID、系统说明或模型说明。

群聊：${groupTitle}
消息范围：最近保存的 100 条中，${ownerDisplayName} 最后一条非命令发言之后的 ${items.length} 条消息。

聊天记录：
${transcript}`;

  return trimTelegramMessage(await generatePlainText([], prompt));
}

function selectUnreadGroupMessages(items) {
  const validItems = (items || []).filter((item) => item && typeof item === "object");
  const lastOwnerIndex = validItems.findLastIndex((item) => item.isOwner && !item.isCommand);
  return validItems.slice(lastOwnerIndex + 1).filter((item) => !item.isOwner || !item.isCommand);
}

function rememberGroupMessage(message, text) {
  if (!isGroupChat(message)) return;

  const chatId = String(message.chat.id);
  const items = groupMemory.get(chatId) || [];
  const entry = {
    messageId: message.message_id,
    chatId,
    chatTitle: formatChatTitle(message),
    sender: formatSender(message),
    senderName: formatSenderName(message),
    senderUsername: message.from?.username ? `@${message.from.username}` : "",
    senderId: message.from?.id ? String(message.from.id) : "",
    isOwner: isOwnerTelegramMessage(message),
    isCommand: isTelegramCommand(text),
    text: formatGroupMemoryText(message, text),
    createdAt: message.date ? new Date(message.date * 1000).toISOString() : new Date().toISOString(),
  };

  if (entry.isOwner && entry.isCommand) return;

  items.push(entry);
  groupMemory.set(chatId, items.slice(-Math.max(1, groupMemoryMaxMessages)));
  pruneGroupMemory();
  saveGroupMemory();
}

function formatGroupMemoryText(message, text) {
  if (text) return text;
  if (hasPhoto(message)) return `[图片消息${message.caption ? `：${message.caption}` : ""}]`;
  if (hasSticker(message)) return formatStickerText(message.sticker);
  if (message.new_chat_members) return "[新成员加入]";
  if (message.left_chat_member) return "[成员离开]";
  return "[非文本消息]";
}

function formatGroupMemoryLine(item) {
  const time = formatIsoTime(item.createdAt);
  return `${time} ${formatGroupSummarySender(item)}: ${item.text}`;
}

function formatGroupSummarySender(item) {
  if (item.senderUsername) return `${item.senderName || item.senderUsername} (${item.senderUsername})`;
  const legacyUsername = String(item.sender || "").match(/@[A-Za-z0-9_]{5,32}/u)?.[0];
  if (legacyUsername) return `${senderName(item.sender)} (${legacyUsername})`;
  return item.senderName || senderName(item.sender || "未知用户");
}

async function handleGroupMentionMessage(message, text, options = {}) {
  const groupOptions = { ...options, isGroupMention: true };
  console.log(`Group ${groupTriggerLabel} trigger received: chat=${message.chat.id}, group=${formatChatTitle(message)}, from=${formatSender(message)}`);

  if (hasPhoto(message)) {
    await handlePhotoMessage(message, text, groupOptions);
    return;
  }

  if (!text && hasSticker(message)) {
    await enqueueSecretaryMessage(message, formatStickerText(message.sticker), groupOptions);
    return;
  }

  if (!text) return;
  await enqueueSecretaryMessage(message, text, groupOptions);
}

async function handleOnlyEmojiMessage(message, text, options = {}) {
  const chatId = message.chat.id;
  const businessConnectionId = options.isBusiness ? message.business_connection_id : undefined;

  if (options.isBusiness) {
    const businessConnection = await refreshBusinessConnection(businessConnectionId);
    if (isBusinessOwnerMessage(message, businessConnection)) {
      remember(getMemoryKey(message), { role: "user", content: `${ownerDisplayName}: ${text}` });
      markOwnerTakeover(message, businessConnectionId);
      console.log(`Business owner emoji skipped: connection=${businessConnectionId}, chat=${chatId}`);
      return;
    }

    if (isReplyPausedByOwner(businessConnectionId, chatId)) {
      remember(getMemoryKey(message), { role: "user", content: `${formatSender(message)}: ${text}` });
      recordPausedInbound(message, businessConnectionId);
      console.log(`Paused business emoji recorded: chat=${chatId}`);
      return;
    }
  }

  remember(getMemoryKey(message), { role: "user", content: `${formatSender(message)}: ${text}` });
  await sendMessage(chatId, `您好，我是 ${ownerDisplayName} 的 ${secretaryDisplayName}。只看到一个表情，还不太确定您想表达的具体事情，麻烦用文字补充一下。`, {
    businessConnectionId,
    replyToMessageId: message.message_id,
  });
}

async function handleStickerMessage(message, options = {}) {
  const chatId = message.chat.id;
  const businessConnectionId = options.isBusiness ? message.business_connection_id : undefined;
  const stickerText = formatStickerText(message.sticker);

  if (!shouldRespond(message, stickerText)) return;

  if (options.isBusiness) {
    const businessConnection = await refreshBusinessConnection(businessConnectionId);
    if (isBusinessOwnerMessage(message, businessConnection)) {
      remember(getMemoryKey(message), { role: "user", content: `${ownerDisplayName}: ${stickerText}` });
      markOwnerTakeover(message, businessConnectionId);
      console.log(`Business owner sticker skipped: connection=${businessConnectionId}, chat=${chatId}`);
      return;
    }

    if (isReplyPausedByOwner(businessConnectionId, chatId)) {
      await enqueueSecretaryMessage(message, stickerText, { ...options, ownerPaused: true });
      return;
    }
  }

  await enqueueSecretaryMessage(message, stickerText, options);
}

async function enqueueSecretaryMessage(message, text, options = {}) {
  const memoryKey = getMemoryKey(message);
  const existing = pendingMessageBatches.get(memoryKey);
  const batch =
    existing ||
    {
      memoryKey,
      messages: [],
      texts: [],
      options: { ...options },
      timer: null,
      createdAt: Date.now(),
    };

  batch.messages.push(message);
  batch.texts.push(text);
  batch.lastMessage = message;
  batch.options = { ...batch.options, ...options };

  if (batch.timer) clearTimeout(batch.timer);
  pendingMessageBatches.set(memoryKey, batch);

  const debounceMs = getBatchDebounceMs(batch.options);
  const shouldFlushNow = debounceMs <= 0 || isUrgentBatchText(batch.texts);

  if (shouldFlushNow) {
    console.log(`Message batch flushing immediately: key=${memoryKey}, count=${batch.messages.length}`);
    await flushSecretaryMessageBatch(memoryKey);
    return;
  }

  batch.timer = setTimeout(() => {
    void flushSecretaryMessageBatch(memoryKey);
  }, debounceMs);

  console.log(`Message batched: key=${memoryKey}, count=${batch.messages.length}, debounce_ms=${debounceMs}`);
}

async function flushSecretaryMessageBatch(memoryKey) {
  const batch = pendingMessageBatches.get(memoryKey);
  if (!batch) return;

  if (batch.timer) clearTimeout(batch.timer);
  pendingMessageBatches.delete(memoryKey);

  const message = batch.lastMessage;
  const text = buildBatchedText(batch.texts);
  const options = {
    ...batch.options,
    batchMessageCount: batch.messages.length,
  };

  await processSecretaryMessage(message, text, options);
}

async function processSecretaryMessage(message, text, options = {}) {
  const chatId = message.chat.id;
  const businessConnectionId = options.isBusiness ? message.business_connection_id : undefined;

  try {
    if (!options.isBusiness && !options.isGroupMention) {
      await sendChatAction(chatId, "typing");
    }

    const memoryKey = getMemoryKey(message);
    const decision = await draftSecretaryDecision(memoryKey, message, text, options);
    if (shouldSuppressForBotLoop(message, businessConnectionId, text, decision)) {
      remember(memoryKey, { role: "user", content: `${formatSender(message)}: ${text}` });
      remember(memoryKey, { role: "assistant", content: "[已静默：疑似机器人或自动回复循环]" });
      return;
    }

    remember(memoryKey, { role: "user", content: `${formatSender(message)}: ${text}` });
    remember(memoryKey, { role: "assistant", content: decision.owner_report });
    decision.email_context = buildEmailContext(memoryKey);

    if (options.isGroupMention) {
      await sendMessage(chatId, buildSenderDecisionText(decision), { replyToMessageId: message.message_id });
      if (decision.status === "pass") {
        decision.email_subject_tag = "群提及";
        await notifyOwnerByEmail(message, decision);
      } else {
        console.log(`Group mention ignored after AI decision: chat=${message.chat.id}, status=${decision.status}`);
      }
      return;
    }

    if (options.ownerPaused) {
      decision.email_subject_tag = "已接管";
      recordPausedInbound(message, businessConnectionId, options.batchMessageCount || 1);
      if (shouldNotifyForPausedInbound(message, businessConnectionId, decision)) {
        await notifyOwnerByEmail(message, decision);
        markPausedInboundNotified(message, businessConnectionId);
      } else {
        console.log(`Paused business notification deferred: chat=${message.chat.id}`);
      }
      return;
    }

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
    await notifyOwnerOfDecisionFailure(message, error, { ...options, sourceText: text });
    if (options.isGroupMention) return;
    await sendMessage(
      chatId,
      options.isBusiness
        ? `您好，我是 ${ownerDisplayName} 的 ${secretaryDisplayName}。刚刚暂时没能完成判断，已经先记录下来，会交给 ${ownerDisplayName} 看一下。`
        : "我这边整理消息时出错了。你可以稍后再试，或检查 Gemini 配置是否可用。",
      { replyToMessageId: message.message_id, businessConnectionId },
    );
  }
}

async function handlePhotoMessage(message, caption, options = {}) {
  const chatId = message.chat.id;
  const businessConnectionId = options.isBusiness ? message.business_connection_id : undefined;

  if (!options.isGroupMention && !shouldRespond(message, caption || "[图片消息]")) return;

  if (!imageAnalysisEnabled) {
    if (options.isGroupMention) {
      console.log(`Group mention image skipped: image analysis disabled chat=${chatId}`);
      return;
    }
    await sendUnsupportedImageReply(message, options);
    return;
  }

  if (options.isBusiness) {
    console.log(`Business photo received: connection=${businessConnectionId}, chat=${chatId}, from=${formatSender(message)}`);
    const businessConnection = await refreshBusinessConnection(businessConnectionId);
    if (isBusinessOwnerMessage(message, businessConnection)) {
      remember(getMemoryKey(message), { role: "user", content: `${ownerDisplayName}: [图片消息]${caption ? ` ${caption}` : ""}` });
      markOwnerTakeover(message, businessConnectionId);
      console.log(`Business owner photo skipped: connection=${businessConnectionId}, chat=${chatId}`);
      return;
    }
  } else if (!options.isGroupMention) {
    await sendChatAction(chatId, "typing");
  }

  try {
    const ownerPaused = options.isBusiness && isReplyPausedByOwner(businessConnectionId, chatId);
    const image = await downloadTelegramPhoto(message);
    const memoryKey = getMemoryKey(message);
    const decision = await draftImageSecretaryDecision(memoryKey, message, caption, image, {
      ...options,
      ownerPaused,
    });
    const memoryText = `[图片消息${caption ? `，附言：${caption}` : ""}]`;

    if (shouldSuppressForBotLoop(message, businessConnectionId, memoryText, decision)) {
      remember(memoryKey, { role: "user", content: `${formatSender(message)}: ${memoryText}` });
      remember(memoryKey, { role: "assistant", content: "[已静默：疑似机器人或自动回复循环]" });
      return;
    }

    remember(memoryKey, { role: "user", content: `${formatSender(message)}: ${memoryText}` });
    remember(memoryKey, { role: "assistant", content: decision.owner_report });
    decision.email_context = buildEmailContext(memoryKey);

    if (options.isGroupMention) {
      await sendMessage(chatId, buildSenderDecisionText(decision), { replyToMessageId: message.message_id });
      if (decision.status === "pass") {
        decision.email_subject_tag = "群提及";
        await notifyOwnerByEmail(message, decision);
      } else {
        console.log(`Group mention image ignored after AI decision: chat=${message.chat.id}, status=${decision.status}`);
      }
      return;
    }

    if (ownerPaused) {
      decision.email_subject_tag = "已接管";
      recordPausedInbound(message, businessConnectionId);
      if (shouldNotifyForPausedInbound(message, businessConnectionId, decision)) {
        await notifyOwnerByEmail(message, decision);
        markPausedInboundNotified(message, businessConnectionId);
      } else {
        console.log(`Paused business image notification deferred: chat=${message.chat.id}`);
      }
      return;
    }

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
    console.error("Image secretary analysis failed:", error);
    const ownerPaused = options.isBusiness && isReplyPausedByOwner(businessConnectionId, chatId);
    await notifyOwnerOfDecisionFailure(message, error, {
      ...options,
      ownerPaused,
      sourceText: `[图片消息]${caption ? ` ${caption}` : ""}`,
    });
    if (ownerPaused || options.isGroupMention) return;

    await sendMessage(
      chatId,
      options.isBusiness
        ? `您好，我是 ${ownerDisplayName} 的 ${secretaryDisplayName}。刚刚暂时没能完成图片判断，已经先记录下来，会交给 ${ownerDisplayName} 看一下。`
        : "我这边分析图片时出错了。你可以稍后再试，或用文字描述一下图片内容。",
      { replyToMessageId: message.message_id, businessConnectionId },
    );
  }
}

async function sendUnsupportedImageReply(message, options = {}) {
  const businessConnectionId = options.isBusiness ? message.business_connection_id : undefined;
  const text = `您好，我是 ${ownerDisplayName} 的 ${secretaryDisplayName}。当前图片识别功能未开启，请您用文字描述一下要沟通的事情。`;

  if (options.isBusiness && !canReplyToBusinessMessage(businessConnectionId)) {
    console.warn(`Image reply skipped: no can_reply for connection=${businessConnectionId}`);
    return;
  }

  await sendMessage(message.chat.id, text, {
    businessConnectionId,
    replyToMessageId: message.message_id,
  });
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

async function draftImageSecretaryDecision(memoryKey, message, caption, image, options = {}) {
  const context = chatMemory.get(memoryKey) || [];
  const prompt = buildImagePrompt(message, caption, options);
  const raw = await generateWithGeminiParts(context, prompt, [
    {
      inlineData: {
        mimeType: image.mimeType,
        data: image.base64,
      },
    },
  ]);
  return parseSecretaryDecision(raw, message, caption || "[图片消息]", { strict: options.isBusiness });
}

async function generateText(context, prompt) {
  return generateWithGemini(context, prompt);
}

async function generatePlainText(context, prompt) {
  return generateWithGeminiPlainText(context, prompt);
}

async function generateWithGemini(context, prompt) {
  return generateWithGeminiParts(context, prompt);
}

async function generateWithGeminiPlainText(context, prompt) {
  const fullPrompt = [
    `回复语言：${botLanguage}`,
    "不要编造事实；只基于当前消息和上下文回答。直接输出可读文本，不要 JSON，不要 Markdown 代码块。",
    "",
    context.length ? "最近上下文：" : "",
    ...context.map((item) => `${item.role}: ${item.content}`),
    "",
    prompt,
  ].join("\n");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), geminiTimeoutMs);

  try {
    const response = await fetch(`${geminiBaseUrl}/models/${encodeURIComponent(geminiModel)}:generateContent`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": geminiApiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: fullPrompt }],
          },
        ],
        generationConfig: {
          temperature: 0.2,
        },
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Gemini API ${response.status}: ${body.slice(0, 500)}`);
    }

    const data = await response.json();
    const content = data.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || "")
      .join("")
      .trim();
    if (!content) throw new Error("Gemini API returned an empty response.");
    return stripMarkdownCodeFence(content);
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error(`Gemini API timed out after ${geminiTimeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function generateWithGeminiParts(context, prompt, extraParts = []) {
  const fullPrompt = [
    botPersona,
    `回复语言：${botLanguage}`,
    "严格输出 JSON，不要 Markdown，不要解释 JSON 之外的内容。",
    "",
    context.length ? "最近上下文：" : "",
    ...context.map((item) => `${item.role}: ${item.content}`),
    "",
    prompt,
  ].join("\n");

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), geminiTimeoutMs);

  try {
    const response = await fetch(`${geminiBaseUrl}/models/${encodeURIComponent(geminiModel)}:generateContent`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": geminiApiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: fullPrompt }, ...extraParts],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: "application/json",
        },
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Gemini API ${response.status}: ${body.slice(0, 500)}`);
    }

    const data = await response.json();
    const content = data.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || "")
      .join("")
      .trim();
    if (!content) throw new Error("Gemini API returned an empty response.");
    return content;
  } catch (error) {
    if (error.name === "AbortError") {
      throw new Error(`Gemini API timed out after ${geminiTimeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function downloadTelegramPhoto(message) {
  const photo = selectLargestPhoto(message.photo);
  if (!photo?.file_id) throw new Error("Telegram photo has no file_id.");

  const file = await telegram("getFile", { file_id: photo.file_id });
  if (!file?.file_path) throw new Error("Telegram getFile returned no file_path.");

  const response = await fetch(`${telegramFileBaseUrl}/${file.file_path}`);
  if (!response.ok) {
    throw new Error(`Telegram file download failed: ${response.status}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > imageMaxBytes) {
    throw new Error(`Image is too large for analysis: ${arrayBuffer.byteLength} bytes.`);
  }

  return {
    base64: Buffer.from(arrayBuffer).toString("base64"),
    mimeType: detectImageMimeType(file.file_path),
    fileSize: arrayBuffer.byteLength,
  };
}

function buildPrompt(message, text, options = {}) {
  const forwardedFrom = message.forward_origin
    ? `\n转发信息：${formatForwardOrigin(message.forward_origin)}`
    : "";
  const repliedText = extractText(message.reply_to_message);
  const replyContext = repliedText ? `\n上一条被回复的消息：\n${repliedText}\n` : "";
  const batchContext =
    options.batchMessageCount && options.batchMessageCount > 1
      ? `\n是否是短时间聚合消息：是，共 ${options.batchMessageCount} 条`
      : "";
  const strictMode = isStrictSender(message);

  return `请作为 ${ownerDisplayName} 的 Telegram ${secretaryDisplayName}，分析下面这条消息，并决定是否应该通过给 ${ownerDisplayName} 处理。${forwardedFrom}${replyContext}

发信人：${formatSender(message)}
${options.isGroupMention ? `群聊：${formatChatTitle(message)}\n` : ""}聊天类型：${message.chat.type}
是否是 Telegram Secretary Mode 代收消息：${options.isBusiness ? "是" : "否"}
是否是群聊里用 ${groupTriggerLabel} 前缀呼叫 ${secretaryDisplayName}的消息：${options.isGroupMention ? "是" : "否"}
发送者是否在严格过滤名单：${strictMode ? "是" : "否"}
当前是否已由 ${ownerDisplayName} 接管并暂停自动回复：${options.ownerPaused ? "是" : "否"}${batchContext}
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
  "owner_report": "给 ${ownerDisplayName} 的 ${secretaryDisplayName}简报，包含摘要、优先级、原因和建议处理方式",
  "loop_risk": true,
  "reply_to_sender": "给对方的回复。必须以 ${secretaryDisplayName}身份表达。pass 时告诉对方已判断需要 ${ownerDisplayName} 处理；need_more 时礼貌请对方补充缺失信息；ignore 时告诉对方已收到但暂不打扰 ${ownerDisplayName}"
}

判断规则：
- 发送者是否为官方 bot 已由程序通过 Telegram Bot API 的 from.is_bot 处理，你不需要猜测。
- 如果最近上下文显示双方在重复确认、重复补充、重复“收到/会转交/请描述”等内容，loop_risk 设为 true。
- loop_risk=true 时，status 必须是 ignore，不要建议继续回复。
- pass：事情具体、与我有关、需要我亲自决定或回复。
- 如果是群聊里用 ${groupTriggerLabel} 前缀呼叫 ${secretaryDisplayName}：像私聊一样判断是否值得打扰 ${ownerDisplayName}；只有明确需要 ${ownerDisplayName} 关注、决策、回答、确认或处理时才 pass；玩梗、调侃、无上下文呼叫、机器人互怼、普通闲聊都 ignore。
- 如果是群聊里用 ${groupTriggerLabel} 前缀呼叫 ${secretaryDisplayName}，并且内容疑似诈骗、钓鱼、违法违规、冒充身份、可疑链接、可疑二维码、广告引流、金钱交易风险或可能影响群成员安全，status 设为 pass，priority 设为 high 或 medium，并在 reason 里说明风险点。
- 如果只是普通广告、推广、营销或无关群发，且没有安全风险、没有点名 ${ownerDisplayName}、也不需要 ${ownerDisplayName} 处理，status 设为 ignore。
- 如果“发送者是否在严格过滤名单”为“是”：提高 pass 门槛。只有存在明确、具体、可执行、时间敏感、涉及安全风险、或必须 ${ownerDisplayName} 本人处理的信息时才 pass。
- 如果严格过滤名单发送者只是让你叫 ${ownerDisplayName} 进群、闲聊、玩梗、调侃、问候、测试、重复呼叫、没有说明具体事情，status 必须是 ignore，不要用 need_more。
- 如果严格过滤名单发送者的信息看起来可能有正事但缺少关键事实，才使用 need_more；不要因为“可能想找人”就 pass。
- need_more：意图不清、缺少时间/金额/目标/背景/链接/具体问题，无法判断是否值得打扰我。
- ignore：寒暄、广告、无明确请求、明显不需要我回复。
- reply_to_sender 必须明确说明你是 ${ownerDisplayName} 的 ${secretaryDisplayName}，不要假装是真人。
- reply_to_sender 不要说“系统判断”。
- 如果是群聊里用 ${groupTriggerLabel} 前缀呼叫 ${secretaryDisplayName}，reply_to_sender 必须像 Telegram Secretary Mode 一样直接回复对方；pass 时说明会交给 ${ownerDisplayName} 看，need_more 时请对方补充，ignore 时礼貌说明暂不打扰。
- 如果当前未配置通知我的方式，pass 时不要说“已经通知/提醒 ${ownerDisplayName}”，只说“您好，我是 ${ownerDisplayName} 的 ${secretaryDisplayName}。这件事需要 ${ownerDisplayName} 处理，我会交给他看”。`;
}

function buildImagePrompt(message, caption, options = {}) {
  const strictMode = isStrictSender(message);

  return `请作为 ${ownerDisplayName} 的 Telegram ${secretaryDisplayName}，分析对方发来的图片，并判断 ${ownerDisplayName} 是否需要处理。

发信人：${formatSender(message)}
${options.isGroupMention ? `群聊：${formatChatTitle(message)}\n` : ""}聊天类型：${message.chat.type}
是否是 Telegram Secretary Mode 代收消息：${options.isBusiness ? "是" : "否"}
是否是群聊里用 ${groupTriggerLabel} 前缀呼叫 ${secretaryDisplayName}的消息：${options.isGroupMention ? "是" : "否"}
发送者是否在严格过滤名单：${strictMode ? "是" : "否"}
当前是否已由 ${ownerDisplayName} 接管并暂停自动回复：${options.ownerPaused ? "是" : "否"}
当前是否已配置通知我的方式：${ownerChatId ? "是" : "否"}
图片附言：${caption || "无"}

请只输出一个 JSON 对象，字段如下：
{
  "status": "pass | need_more | ignore",
  "need_owner_reply": true,
  "priority": "high | medium | low",
  "summary": "一句话总结图片和附言表达什么，并说明是否像广告",
  "reason": "一句话说明判断依据",
  "missing_info": "如果 status 是 need_more，写清楚缺什么；否则为空字符串",
  "owner_report": "给 ${ownerDisplayName} 的 ${secretaryDisplayName}简报，包含图片内容摘要、是否广告、优先级和原因",
  "loop_risk": true,
  "reply_to_sender": "给对方的回复。必须以 ${secretaryDisplayName}身份表达。pass 时告诉对方图片内容需要 ${ownerDisplayName} 处理；need_more 时礼貌请对方用文字补充诉求；ignore 时告诉对方已收到但暂不打扰 ${ownerDisplayName}"
}

图片判断规则：
- 如果图片明显是广告、推广海报、营销二维码、抽奖活动、无关截图、群发促销或垃圾信息，status 设为 ignore，priority 设为 low，除非附言里明确说明与 ${ownerDisplayName} 有关且需要他决策。
- 如果是群聊里用 ${groupTriggerLabel} 前缀呼叫 ${secretaryDisplayName}：像私聊一样判断是否值得打扰 ${ownerDisplayName}；只有图片或附言明确需要 ${ownerDisplayName} 关注、决策、回答或处理时才 pass；随手呼叫、玩梗、普通广告图都 ignore。
- 如果是群聊里用 ${groupTriggerLabel} 前缀呼叫 ${secretaryDisplayName}，并且图片或附言疑似诈骗、钓鱼、违法违规、冒充身份、可疑链接、可疑二维码、广告引流、金钱交易风险或可能影响群成员安全，status 设为 pass，priority 设为 high 或 medium，并在 reason 里说明风险点。
- 如果“发送者是否在严格过滤名单”为“是”：提高 pass 门槛。只有图片或附言明确包含具体事项、时间敏感信息、安全风险、交易风险、账号/合同/账单/错误截图，或必须 ${ownerDisplayName} 本人处理的信息时才 pass。
- 如果严格过滤名单发送者只是发梗图、表情包、普通广告图、无附言截图、重复呼叫或没有说明诉求，status 必须是 ignore，不要用 need_more。
- 如果严格过滤名单发送者的图片可能有正事但无法从图片可靠判断具体诉求，才使用 need_more。
- 如果图片是账单、合同、报价、错误截图、会议/行程信息、身份/账号/业务相关证明、对方明确要求 ${ownerDisplayName} 查看或处理，status 设为 pass。
- 如果图片内容看得懂但不知道对方想让 ${ownerDisplayName} 做什么，status 设为 need_more，请对方用文字说明诉求。
- 如果图片模糊、文字太小、无法可靠识别，status 设为 need_more，请对方用文字描述图片内容和诉求。
- 不要编造图片里没有的信息；不确定时明确说不确定。
- 发送者是否为官方 bot 已由程序通过 Telegram Bot API 的 from.is_bot 处理，你不需要猜测。
- 如果最近上下文显示双方在重复确认、重复补充、重复“收到/会转交/请描述”等内容，loop_risk 设为 true。
- loop_risk=true 时，status 必须是 ignore，不要建议继续回复。
- reply_to_sender 必须明确说明你是 ${ownerDisplayName} 的 ${secretaryDisplayName}，不要假装是真人。
- reply_to_sender 不要说“系统判断”。
- 如果是群聊里用 ${groupTriggerLabel} 前缀呼叫 ${secretaryDisplayName}，reply_to_sender 必须像 Telegram Secretary Mode 一样直接回复对方；pass 时说明会交给 ${ownerDisplayName} 看，need_more 时请对方补充，ignore 时礼貌说明暂不打扰。
- 如果当前未配置通知我的方式，pass 时不要说“已经通知/提醒 ${ownerDisplayName}”，只说“您好，我是 ${ownerDisplayName} 的 ${secretaryDisplayName}。这张图片需要 ${ownerDisplayName} 看一下，我会交给他看”。`;
}

function shouldRespond(message, text) {
  if (message.business_connection_id) return true;
  if (message.chat.type === "private") return true;
  if (alwaysReplyInGroups) return true;
  if (botUsername && text.includes(botUsername)) return true;
  return message.reply_to_message?.from?.username === botUsername.replace("@", "");
}

function isUnauthorizedBotInteraction(message, text, options = {}) {
  if (!restrictBotUsageToOwner || options.isBusiness) return false;
  if (!isDirectBotInteraction(message, text)) return false;
  if (!ownerTelegramUserId) return false;
  return !isOwnerTelegramMessage(message);
}

function isDirectBotInteraction(message, text) {
  if (message.chat?.type === "private") return true;
  if (isTelegramCommand(text)) return true;
  if (isMentioningBot(text)) return true;
  if (isReplyToBot(message)) return true;
  return false;
}

function isOwnerTelegramMessage(message) {
  return Boolean(message.from?.id && ownerTelegramUserId && String(message.from.id) === String(ownerTelegramUserId));
}

function isStrictSender(message) {
  const senderId = message.from?.id ? String(message.from.id) : "";
  const username = normalizeUsername(message.from?.username || "");
  return Boolean((senderId && strictSenderIds.has(senderId)) || (username && strictSenderUsernames.has(username)));
}

function normalizeUsername(username) {
  return String(username || "").replace(/^@/u, "").toLowerCase();
}

function isTelegramCommand(text) {
  return /^\/[a-z0-9_]+(?:@[a-z0-9_]+)?(?:\s|$)/iu.test(String(text || "").trim());
}

function isReplyToBot(message) {
  const botName = botUsername.replace("@", "");
  if (!botName) return false;
  return message.reply_to_message?.from?.username === botName;
}

function extractText(message) {
  if (!message) return "";
  return (message.text || message.caption || "").trim();
}

function hasPhoto(message) {
  return Array.isArray(message?.photo) && message.photo.length > 0;
}

function isGroupChat(message) {
  return message?.chat?.type === "group" || message?.chat?.type === "supergroup";
}

function shouldHandleGroupMention(message, text) {
  if (!groupMentionEnabled || !isGroupChat(message)) return false;
  return isGroupTriggerPrefixText(text) || isBotUsernameTriggerText(text);
}

function isGroupTriggerPrefixText(text) {
  const value = String(text || "");
  if (!value) return false;

  return groupTriggerPrefixes.some((prefix) => {
    const normalized = prefix.trim();
    if (!normalized) return false;
    return new RegExp(`^\\s*${escapeRegExp(normalized)}(?:\\s|[:：,，.!！?？]|$)`, "iu").test(value);
  });
}

function isBotUsernameTriggerText(text) {
  if (!botUsername) return false;
  const username = botUsername.replace(/^@/, "");
  return new RegExp(`^\\s*@${escapeRegExp(username)}(?:\\s|[:：,，.!！?？]|$)`, "iu").test(String(text || ""));
}

function isMentioningBot(text) {
  if (!botUsername) return false;
  const username = botUsername.replace(/^@/, "");
  return new RegExp(`@${escapeRegExp(username)}(?![\\p{Letter}\\p{Number}_])`, "iu").test(String(text || ""));
}

function hasSticker(message) {
  return Boolean(message?.sticker);
}

function formatStickerText(sticker) {
  const parts = [`[贴纸消息：emoji=${sticker.emoji || "无"}`];
  if (sticker.set_name) parts.push(`贴纸包=${sticker.set_name}`);
  if (sticker.type) parts.push(`类型=${sticker.type}`);
  if (sticker.is_animated) parts.push("animated=true");
  if (sticker.is_video) parts.push("video=true");
  return `${parts.join("，")}]`;
}

function isOnlyEmojiMessage(text) {
  const compact = String(text || "")
    .trim()
    .replace(/\s+/g, "");
  if (!compact) return false;
  if (/[\p{Letter}\p{Number}]/u.test(compact)) return false;
  return /^\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*$/u.test(compact);
}

function selectLargestPhoto(photos) {
  return [...(photos || [])].sort((a, b) => {
    const sizeA = Number(a.file_size || 0);
    const sizeB = Number(b.file_size || 0);
    if (sizeA !== sizeB) return sizeB - sizeA;
    return Number(b.width || 0) * Number(b.height || 0) - Number(a.width || 0) * Number(a.height || 0);
  })[0];
}

function detectImageMimeType(filePath) {
  const lower = String(filePath || "").toLowerCase();
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".webp")) return "image/webp";
  if (lower.endsWith(".gif")) return "image/gif";
  return "image/jpeg";
}

function getBatchDebounceMs(options = {}) {
  if (options.isGroupMention) return Math.max(0, Number(groupMentionDebounceSeconds || 0)) * 1000;
  const seconds = options.ownerPaused ? ownerPauseBatchDebounceSeconds : messageBatchDebounceSeconds;
  return Math.max(0, Number(seconds || 0)) * 1000;
}

function isUrgentBatchText(texts) {
  if (!urgentKeywordBypassBatch) return false;
  const pattern = buildUrgentKeywordPattern();
  return texts.some((text) => pattern.test(text));
}

function buildUrgentKeywordPattern() {
  try {
    return new RegExp(urgentKeywords, "iu");
  } catch (error) {
    console.warn(`Invalid URGENT_KEYWORDS pattern, urgent bypass disabled: ${error.message}`);
    return /a^/u;
  }
}

function buildBatchedText(texts) {
  const cleanTexts = texts.map((text) => String(text || "").trim()).filter(Boolean);
  if (cleanTexts.length <= 1) return cleanTexts[0] || "";

  return [
    `对方在短时间内连续发送了 ${cleanTexts.length} 条消息，请作为一个整体理解：`,
    "",
    ...cleanTexts.map((text, index) => `${index + 1}. ${text}`),
  ].join("\n");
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

function isBusinessOwnerMessage(message, connection) {
  const ownerId = connection?.user?.id;
  return Boolean(ownerId && message.from?.id && String(message.from.id) === String(ownerId));
}

function isBotSender(message) {
  return message.from?.is_bot === true;
}

function takeoverKey(businessConnectionId, chatId) {
  return `${businessConnectionId}:${chatId}`;
}

function getTakeoverEntry(businessConnectionId, chatId) {
  return takeoverState.chats[takeoverKey(businessConnectionId, chatId)] || null;
}

function isReplyPausedByOwner(businessConnectionId, chatId) {
  if (!autoPauseReplyOnOwnerReply) return false;
  const entry = getTakeoverEntry(businessConnectionId, chatId);
  if (!entry?.pausedUntil) return false;
  return new Date(entry.pausedUntil).getTime() > Date.now();
}

function markOwnerTakeover(message, businessConnectionId) {
  if (!autoPauseReplyOnOwnerReply || !businessConnectionId || !message.chat?.id) return;

  const now = Date.now();
  const pausedUntil = new Date(now + ownerReplyPauseHours * 60 * 60 * 1000).toISOString();
  const key = takeoverKey(businessConnectionId, message.chat.id);
  const previous = takeoverState.chats[key] || {};

  takeoverState.chats[key] = {
    ...previous,
    businessConnectionId,
    chatId: message.chat.id,
    pausedUntil,
    pausedAt: new Date(now).toISOString(),
    reason: "owner_replied",
    pendingCount: 0,
    lastOwnerMessageId: message.message_id,
    lastOwnerReplyAt: new Date(now).toISOString(),
  };
  saveTakeoverState();
  clearPendingMessageBatch(getMemoryKey(message), "owner_takeover");
}

function clearPendingMessageBatch(memoryKey, reason) {
  const batch = pendingMessageBatches.get(memoryKey);
  if (!batch) return;
  if (batch.timer) clearTimeout(batch.timer);
  pendingMessageBatches.delete(memoryKey);
  console.log(`Pending message batch cleared: key=${memoryKey}, reason=${reason}, count=${batch.messages.length}`);
}

function recordPausedInbound(message, businessConnectionId, count = 1) {
  const key = takeoverKey(businessConnectionId, message.chat.id);
  const entry = takeoverState.chats[key] || {
    businessConnectionId,
    chatId: message.chat.id,
  };

  entry.pendingCount = Number(entry.pendingCount || 0) + Math.max(1, Number(count || 1));
  entry.lastInboundAt = new Date().toISOString();
  entry.lastInboundMessageId = message.message_id;
  takeoverState.chats[key] = entry;
  saveTakeoverState();
}

function shouldNotifyForPausedInbound(message, businessConnectionId, decision) {
  if (!notifyDuringOwnerPause) return false;
  if (ownerPauseUrgentBypass && decision.priority === "high") return true;

  const entry = getTakeoverEntry(businessConnectionId, message.chat.id);
  if (!entry) return true;
  if (Number(entry.pendingCount || 0) >= ownerPauseEmailDigestMessages) return true;

  const baseline = entry.lastNotifiedAt || entry.pausedAt || entry.lastOwnerReplyAt;
  if (!baseline) return true;
  const elapsedMs = Date.now() - new Date(baseline).getTime();
  return elapsedMs >= ownerPauseEmailCooldownMinutes * 60 * 1000;
}

function markPausedInboundNotified(message, businessConnectionId) {
  const key = takeoverKey(businessConnectionId, message.chat.id);
  const entry = takeoverState.chats[key] || {
    businessConnectionId,
    chatId: message.chat.id,
  };

  entry.pendingCount = 0;
  entry.lastNotifiedAt = new Date().toISOString();
  takeoverState.chats[key] = entry;
  saveTakeoverState();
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
    rememberOwnerTelegramUserId(connection);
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
  const name = formatSenderName(message);
  const username = from.username ? `@${from.username}` : "";
  const id = from.id ? `id:${from.id}` : "";
  return [name, username, id].filter(Boolean).join(" ");
}

function formatSenderName(message) {
  const from = message.from || {};
  return [from.first_name, from.last_name].filter(Boolean).join(" ") || "未知用户";
}

function rememberOwnerTelegramUserId(connection) {
  if (ownerTelegramUserId || !connection?.user?.id) return;
  ownerTelegramUserId = String(connection.user.id);
  console.log(`Owner Telegram user id learned from business connection: ${ownerTelegramUserId}`);
}

function formatChatTitle(message) {
  return message.chat?.title || message.chat?.username || String(message.chat?.id || "未知群聊");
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
  items.push({
    ...entry,
    createdAt: entry.createdAt || new Date().toISOString(),
  });
  chatMemory.set(chatId, items.slice(-maxContextMessages));
  pruneChatMemory();
  saveChatMemory();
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
      loop_risk: Boolean(parsed.loop_risk),
      owner_report: String(parsed.owner_report || "").trim() || fallbackOwnerReport(parsed, message),
      reply_to_sender: String(parsed.reply_to_sender || "").trim() || fallbackSenderReply(status, parsed),
    };
  }

  if (options.strict) {
    throw new Error(`AI provider returned an unparseable secretary decision: ${raw.slice(0, 500)}`);
  }

  return {
    status: "need_more",
    need_owner_reply: false,
    priority: "medium",
    summary: `${formatSender(message)} 发来消息：${text}`,
    reason: "模型没有返回可解析的结构化判断。",
    missing_info: "请对方把事情背景、具体诉求和期望你怎么处理说清楚。",
    loop_risk: false,
    owner_report: `摘要：${formatSender(message)} 发来消息：${text}\n需要回复：待补充\n优先级：中\n原因：模型没有返回可解析的结构化判断。\n建议：让对方补充背景、具体诉求和期望处理方式。`,
    reply_to_sender: `您好，我是 ${ownerDisplayName} 的 ${secretaryDisplayName}。我先帮您看了一下，这条信息还不够明确。麻烦补充一下背景、具体诉求，以及希望 ${ownerDisplayName} 怎么处理，我再重新判断。`,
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

function stripMarkdownCodeFence(text) {
  return String(text || "")
    .trim()
    .replace(/^```(?:\w+)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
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

function shouldSuppressForBotLoop(message, businessConnectionId, text, decision) {
  if (!botLoopDetectionEnabled || !message.business_connection_id) return false;
  const repeated = recordInboundTextFingerprint(message, businessConnectionId, text);
  const suppress = decision.loop_risk === true || repeated;

  if (suppress) {
    console.log(
      `Business reply suppressed: auto_loop_detected connection=${businessConnectionId}, chat=${message.chat.id}, loop_risk=${decision.loop_risk}, repeated=${repeated}`,
    );
  }

  return suppress;
}

function recordInboundTextFingerprint(message, businessConnectionId, text) {
  const key = takeoverKey(businessConnectionId, message.chat.id);
  const entry = takeoverState.chats[key] || {
    businessConnectionId,
    chatId: message.chat.id,
  };
  const fingerprint = normalizeTextFingerprint(text);

  if (entry.lastInboundFingerprint === fingerprint) {
    entry.repeatCount = Number(entry.repeatCount || 1) + 1;
  } else {
    entry.lastInboundFingerprint = fingerprint;
    entry.repeatCount = 1;
  }

  takeoverState.chats[key] = entry;
  saveTakeoverState();
  return Number(entry.repeatCount || 0) >= botLoopRepeatedTextThreshold;
}

function normalizeTextFingerprint(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[，。！？、,.!?;；:："'“”‘’()[\]{}<>《》]/g, "")
    .slice(0, 200);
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
  if (status === "pass") return `您好，我是 ${ownerDisplayName} 的 ${secretaryDisplayName}。这件事需要 ${ownerDisplayName} 看一下，我会交给他处理。`;
  if (status === "ignore") return `您好，我是 ${ownerDisplayName} 的 ${secretaryDisplayName}。这条我先记录一下，暂时不打扰 ${ownerDisplayName}。`;
  const missing = parsed.missing_info || `背景、具体诉求和希望 ${ownerDisplayName} 怎么处理`;
  return `您好，我是 ${ownerDisplayName} 的 ${secretaryDisplayName}。我先看了一下，还需要您补充${missing}，我再重新判断要不要交给 ${ownerDisplayName} 处理。`;
}

function buildSenderDecisionText(decision) {
  return trimTelegramMessage(decision.reply_to_sender);
}

function helpText() {
  return [
    `我是 ${ownerDisplayName} 的 Telegram ${secretaryDisplayName}，可以总结消息并判断是否需要 ${ownerDisplayName} 回复。`,
    "",
    "用法：",
    "1. 启用 Telegram Secretary Mode 并把我连接到你的账号后，我会自动接收被授权聊天里的私聊消息。",
    "2. 我会先总结判断，再回复对方；信息不足时请对方补充后重新判断。",
    "3. 复制或转发消息给我只是未连接 Secretary Mode 时的备用用法。",
    `4. 之后配置 OWNER_CHAT_ID 后，我可以把需要你处理的 ${secretaryDisplayName}简报转发给你。`,
    "5. 用 /whoami 查看当前 chat id。",
    "6. 用 /reset 清空当前聊天上下文。",
    "7. 在群里用 /summary 总结我最后发言之后的近期群聊；私聊可用 /summary 群聊ID。",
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

  const emailContent = await buildEmailNotificationContent(message, decision);
  const subject = addEmailSubjectTag(emailContent.subject, decision.email_subject_tag);

  try {
    await sendEmail({
      from: emailFrom,
      to: emailTo,
      subject,
      text: emailContent.body,
      html: emailContent.html,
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
    options.sourceText || extractText(message) || "[非文本消息]",
  ].join("\n");

  const fallbackDecision = {
    status: "pass",
    priority: "high",
    summary: "秘书 bot 判断失败，需要人工查看",
    owner_report: report,
    reply_to_sender: "",
    email_context: buildEmailContext(getMemoryKey(message)),
    skip_ai_email_summary: true,
  };

  await notifyOwnerByEmail(message, fallbackDecision);

  if (ownerChatId) {
    await sendMessage(ownerChatId, report);
  }
}

async function sendEmail({ from, to, subject, text, html }) {
  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpSecure,
    auth: smtpUser ? { user: smtpUser, pass: smtpPass } : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });

  await transporter.sendMail({ from, to, subject, text, html });
}

function priorityLabel(priority) {
  if (priority === "high") return "高优先级";
  if (priority === "low") return "低优先级";
  return "中优先级";
}

function urgencyLabel(urgency) {
  if (urgency === "high") return "高";
  if (urgency === "low") return "低";
  return "中";
}

function normalizeUrgency(value) {
  const urgency = String(value || "").toLowerCase();
  if (urgency.includes("high") || urgency.includes("高") || urgency.includes("urgent") || urgency.includes("紧急")) {
    return "high";
  }
  if (urgency.includes("low") || urgency.includes("低")) return "low";
  return "medium";
}

function formatEmailSubject(subject, urgency) {
  const cleanSubject = String(subject || "需要处理").replace(/^\[[高中低]\]\s*/u, "").trim();
  return `[${urgencyLabel(urgency)}] ${cleanSubject}`.slice(0, 60);
}

function addEmailSubjectTag(subject, tag) {
  if (!tag) return subject;
  const cleanTag = String(tag).trim();
  if (!cleanTag) return subject;
  const current = String(subject || "需要处理");
  if (current.includes(`[${cleanTag}]`)) return current;
  return current.replace(/^(\[[^\]]+\])\s*/u, `$1[${cleanTag}] `);
}

async function buildEmailNotificationContent(message, decision) {
  const fallback = buildFallbackEmailNotificationContent(message, decision);
  if (!emailAiSummaryEnabled || decision.skip_ai_email_summary) return fallback;
  const notificationTime = formatNotificationTime(message.date);

  const prompt = `请只根据下面的 Telegram 对话上下文和当前消息，给 ${ownerDisplayName} 生成一封极简通知邮件。

要求：
- 只输出 JSON 对象，不要 Markdown。
- subject 控制在 32 个中文字符以内，格式接近“某某：简短事项”。
- urgency 必须基于上下文判断紧急程度，只能是 high、medium、low。
- high：时间敏感、对方正在等待、会议/到场/付款/故障/明确催促。
- medium：需要处理但没有明显即时性。
- low：寒暄、通知、长期事项、不急。
- body ${isGroupChat(message) ? "只保留 4 个字段：时间、群聊、对方、信息；每个字段之间空一行。" : "只保留 3 个字段：时间、对方、信息；每个字段之间空一行。"}
- 不要写聊天 ID、优先级、原始上下文标题、建议、建议回复、链接、系统/模型说明。
- “信息”必须由你综合全部上下文后重新总结，不要复制已有摘要或判断。
- 不要告诉 ${ownerDisplayName} 应该怎么处理，只总结对方名称和信息。

材料：
时间：${notificationTime}
${isGroupChat(message) ? `群聊：${formatChatTitle(message)}\n` : ""}发信人：${formatSender(message)}
当前消息：
${extractText(message) || "[非文本消息]"}

全部可用上下文：
${decision.email_context || "暂无历史上下文。"}

输出 JSON 格式：
{
  "urgency": "high | medium | low",
  "subject": "邮件标题",
  "body": "${isGroupChat(message) ? "时间：...\\n\\n群聊：...\\n\\n对方：...\\n\\n信息：..." : "时间：...\\n\\n对方：...\\n\\n信息：..."}"
}`;

  try {
    const raw = await generateText([], prompt);
    const parsed = parseJsonObject(raw);
    if (!parsed?.subject || !parsed?.body) {
      throw new Error("AI email summary returned incomplete JSON.");
    }

    const body = String(parsed.body).trim();
    const urgency = normalizeUrgency(parsed.urgency);
    return {
      subject: formatEmailSubject(parsed.subject, urgency),
      body,
      html: renderEmailHtml(body),
    };
  } catch (error) {
    console.error(`AI email summary failed, using fallback email content: ${error.message}`);
    return fallback;
  }
}

function buildFallbackEmailNotificationContent(message, decision) {
  const sender = formatSender(message);
  const subjectSummary = decision.summary || "需要处理";
  const bodyParts = [
    `时间：${formatNotificationTime(message.date)}`,
    "",
  ];

  if (isGroupChat(message)) {
    bodyParts.push(`群聊：${formatChatTitle(message)}`, "");
  }

  bodyParts.push(
    `对方：${sender}`,
    "",
    `信息：${decision.summary || compactText(decision.owner_report)}`,
  );

  const body = bodyParts.join("\n");

  return {
    subject: formatEmailSubject(
      `${isGroupChat(message) ? `${formatChatTitle(message)} ` : ""}${senderName(sender)}：${subjectSummary}`,
      normalizeUrgency(decision.priority),
    ),
    body,
    html: renderEmailHtml(body),
  };
}

function formatNotificationTime(unixSeconds) {
  const date = unixSeconds ? new Date(unixSeconds * 1000) : new Date();
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: notificationTimezone,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function formatIsoTime(isoString) {
  const date = isoString ? new Date(isoString) : new Date();
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: notificationTimezone,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(Number.isNaN(date.getTime()) ? new Date() : date);
}

function senderName(sender) {
  return sender.replace(/\s+id:\d+.*$/u, "").trim() || sender;
}

function compactText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function parseList(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function loadTakeoverState() {
  try {
    if (!existsSync(takeoverStateFile)) return { chats: {} };
    const parsed = JSON.parse(readFileSync(takeoverStateFile, "utf8"));
    return {
      chats: parsed.chats && typeof parsed.chats === "object" ? parsed.chats : {},
    };
  } catch (error) {
    console.warn(`Takeover state load failed: ${error.message}`);
    return { chats: {} };
  }
}

function saveTakeoverState() {
  try {
    mkdirSync(dirname(takeoverStateFile), { recursive: true });
    const tmpFile = `${takeoverStateFile}.tmp`;
    writeFileSync(tmpFile, `${JSON.stringify(takeoverState, null, 2)}\n`);
    renameSync(tmpFile, takeoverStateFile);
  } catch (error) {
    console.warn(`Takeover state save failed: ${error.message}`);
  }
}

function loadChatMemory() {
  try {
    if (!existsSync(chatMemoryFile)) return new Map();
    const parsed = JSON.parse(readFileSync(chatMemoryFile, "utf8"));
    const chats = parsed.chats && typeof parsed.chats === "object" ? parsed.chats : {};
    return new Map(
      Object.entries(chats).map(([key, items]) => [
        key,
        Array.isArray(items) ? items.filter(isValidMemoryItem).slice(-maxContextMessages) : [],
      ]),
    );
  } catch (error) {
    console.warn(`Chat memory load failed: ${error.message}`);
    return new Map();
  }
}

function saveChatMemory() {
  try {
    mkdirSync(dirname(chatMemoryFile), { recursive: true });
    const chats = Object.fromEntries(chatMemory.entries());
    const tmpFile = `${chatMemoryFile}.tmp`;
    writeFileSync(tmpFile, `${JSON.stringify({ chats }, null, 2)}\n`);
    renameSync(tmpFile, chatMemoryFile);
  } catch (error) {
    console.warn(`Chat memory save failed: ${error.message}`);
  }
}

function loadGroupMemory() {
  try {
    if (!existsSync(groupMemoryFile)) return new Map();
    const parsed = JSON.parse(readFileSync(groupMemoryFile, "utf8"));
    const chats = parsed.chats && typeof parsed.chats === "object" ? parsed.chats : {};
    return new Map(
      Object.entries(chats).map(([key, items]) => [
        key,
        Array.isArray(items) ? items.filter(isValidGroupMemoryItem).slice(-groupMemoryMaxMessages) : [],
      ]),
    );
  } catch (error) {
    console.warn(`Group memory load failed: ${error.message}`);
    return new Map();
  }
}

function saveGroupMemory() {
  try {
    mkdirSync(dirname(groupMemoryFile), { recursive: true });
    const chats = Object.fromEntries(groupMemory.entries());
    const tmpFile = `${groupMemoryFile}.tmp`;
    writeFileSync(tmpFile, `${JSON.stringify({ chats }, null, 2)}\n`);
    renameSync(tmpFile, groupMemoryFile);
  } catch (error) {
    console.warn(`Group memory save failed: ${error.message}`);
  }
}

function pruneChatMemory() {
  const cutoff = Date.now() - chatMemoryTtlDays * 24 * 60 * 60 * 1000;
  for (const [key, items] of chatMemory.entries()) {
    const kept = items
      .filter(isValidMemoryItem)
      .filter((item) => new Date(item.createdAt || 0).getTime() >= cutoff)
      .slice(-maxContextMessages);

    if (kept.length) {
      chatMemory.set(key, kept);
    } else {
      chatMemory.delete(key);
    }
  }
}

function pruneGroupMemory() {
  const cutoff = Date.now() - groupMemoryTtlDays * 24 * 60 * 60 * 1000;
  for (const [key, items] of groupMemory.entries()) {
    const kept = items
      .filter(isValidGroupMemoryItem)
      .filter((item) => new Date(item.createdAt || 0).getTime() >= cutoff)
      .slice(-groupMemoryMaxMessages);

    if (kept.length) {
      groupMemory.set(key, kept);
    } else {
      groupMemory.delete(key);
    }
  }
}

function isValidMemoryItem(item) {
  return Boolean(
    item &&
      typeof item === "object" &&
      (item.role === "user" || item.role === "assistant") &&
      typeof item.content === "string",
  );
}

function isValidGroupMemoryItem(item) {
  return Boolean(
    item &&
      typeof item === "object" &&
      typeof item.text === "string" &&
      typeof item.sender === "string" &&
      typeof item.createdAt === "string",
  );
}

function renderEmailHtml(body) {
  const rows = body.split(/\n\n+/).map((block) => {
    const escaped = escapeHtml(block).replace(/\n/g, "<br>");
    return `<p>${escaped}</p>`;
  });

  return [
    '<div style="font-family:-apple-system,BlinkMacSystemFont,Segoe UI,sans-serif;line-height:1.55;font-size:15px;color:#111">',
    ...rows,
    "</div>",
  ].join("");
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildEmailContext(memoryKey) {
  const items = chatMemory.get(memoryKey) || [];
  const recent = items.slice(-emailContextMessages);
  if (!recent.length) return "";

  return recent
    .map((item) => {
      const label = item.role === "assistant" ? "AI秘书判断" : "对方消息";
      return `${label}: ${item.content}`;
    })
    .join("\n\n");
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

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
