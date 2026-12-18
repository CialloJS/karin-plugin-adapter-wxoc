import { dir } from "./dir.js";
import path from "node:path";
import { copyConfigSync, requireFileSync } from "node-karin";
import fs from "node:fs";
import crypto from "node:crypto";

// src/utils/common.ts
/** 睡眠 ms 毫秒 */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** 生成无连字符的随机UUID */
const uuid = () => crypto.randomUUID().replaceAll("-", "");
/** 生成消息ID */
const msgId = () => `${Date.now()}${Math.floor(Math.random() * 1e3)}`;

// src/utils/config.ts
const configFile = path.join(dir.ConfigDir, "config.json");
/** 初始化配置文件 */
copyConfigSync(dir.defConfigDir, dir.ConfigDir, [".json"]);
/** 读取配置 force 绕过 requireFileSync 的 300s 缓存 */
const config = () => {
	const cfg = requireFileSync(configFile, { force: true });
	const def = requireFileSync(path.join(dir.defConfigDir, "config.json"));
	return {
		...def,
		...cfg
	};
};
/** 保存配置 */
const saveConfig = (cfg) => {
	fs.writeFileSync(configFile, JSON.stringify({
		...config(),
		...cfg
	}, null, 2));
};
/** 账号级配置覆盖通用默认值 */
const botConfig = (account) => {
	const cfg = config();
	if (account.botAvatar !== undefined) cfg.botAvatar = account.botAvatar;
	if (account.userAvatar !== undefined) cfg.userAvatar = account.userAvatar;
	if (account.downloadFile !== undefined) cfg.downloadFile = account.downloadFile;
	if (account.mediaMaxSizeMb !== undefined) cfg.mediaMaxSizeMb = account.mediaMaxSizeMb;
	if (account.typingKeepalive !== undefined) cfg.typingKeepalive = account.typingKeepalive;
	if (account.typingTicketTtl !== undefined) cfg.typingTicketTtl = account.typingTicketTtl;
	if (account.typingTtl !== undefined) cfg.typingTtl = account.typingTtl;
	return cfg;
};

export { sleep as a, msgId as i, config as n, uuid as o, saveConfig as r, botConfig as t };