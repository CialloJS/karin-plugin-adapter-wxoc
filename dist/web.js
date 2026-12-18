import { n as calls, t as manager } from "./adapter-CcxKw7X9.js";
import { i as restartAutoUpdate, n as task } from "./update-Bjb39h7g.js";
import { n as config, r as saveConfig } from "./config-APaOqPe-.js";
import { dir } from "./dir.js";
import path from "node:path";
import { HTTPStatusCode, app, createResponse, createServerErrorResponse, createSuccessResponse, router } from "node-karin";
import fs from "node:fs";

// src/web.ts
/** 配置页面 同源 iframe 加载 无鉴权 数据走带鉴权的 /api/v1/wxoc 接口 */
const WEB_DIR = path.join(dir.resourceDir, "web");
/** 通用毫秒配置 key 与范围 [min, max] 越界回退当前值 */
const NUMBER_KEYS = {
	apiTimeout: [1e3, 6e4],
	longPollTimeout: [1e4, 12e4],
	qrPollInterval: [500, 3e4]
};
/** bot 级数字配置 key 与范围 [min, max] */
const BOT_NUMBER_KEYS = {
	mediaMaxSizeMb: [1, 10240],
	typingKeepalive: [1e3, 3e4],
	typingTicketTtl: [1e4, 6e5],
	typingTtl: [3e4, 18e5]
};
/** 页面与静态资源由 web 目录 vite 构建到 resources/web */
const sendFile = (res, file, type) => {
	try {
		res.type(type).send(fs.readFileSync(file, "utf8"));
	} catch (error) {
		createServerErrorResponse(res, `页面资源加载失败: ${error.message}`);
	}
};
app.get("/wxoc", (_req, res) => {
	sendFile(res, path.join(WEB_DIR, "index.html"), "html");
});
/** 构建产物文件名带 hash 只取 basename 防目录穿越 */
app.get("/wxoc/assets/:file", (req, res) => {
	const file = path.basename(req.params.file);
	sendFile(res, path.join(WEB_DIR, "assets", file), path.extname(file).slice(1));
});
/** 账号最近接口调用 每账号保留最近 200 条 */
router.get("/wxoc/calls/:botId", (req, res) => {
	calls(req.params.botId).then((list) => createSuccessResponse(res, list)).catch((error) => createServerErrorResponse(res, error.message));
});
/** 账号与基础配置 不下发登录凭证 */
router.get("/wxoc/state", (_req, res) => {
	const { accounts, ...settings } = config();
	createSuccessResponse(res, {
		accounts: accounts.map((account) => ({
			botId: account.botId,
			accountId: account.accountId,
			userId: account.userId,
			nickname: account.nickname,
			baseUrl: account.baseUrl,
			isDisable: Boolean(account.isDisable),
			online: manager.bots.has(account.botId),
			botAvatar: account.botAvatar,
			userAvatar: account.userAvatar,
			downloadFile: account.downloadFile,
			mediaMaxSizeMb: account.mediaMaxSizeMb,
			typingKeepalive: account.typingKeepalive,
			typingTicketTtl: account.typingTicketTtl,
			typingTtl: account.typingTtl
		})),
		settings
	});
});
/** 发起扫码登录 */
router.post("/wxoc/login", (req, res) => {
	const seq = typeof req.body?.seq === "string" && req.body.seq ? req.body.seq : undefined;
	manager.startWebLogin(seq).then((result) => {
		if ("error" in result) return createResponse(res, HTTPStatusCode.InternalServerError, null, result.error);
		createSuccessResponse(res, result);
	}).catch((error) => createServerErrorResponse(res, error.message));
});
/** 查询扫码结果 */
router.get("/wxoc/login/:id", (req, res) => {
	const session = manager.getWebLogin(req.params.id);
	if (!session) return createResponse(res, HTTPStatusCode.NotFound, null, "二维码已失效，请重新获取");
	createSuccessResponse(res, session);
});
/** 启用/禁用账号 */
router.post("/wxoc/account/toggle", (req, res) => {
	const { botId, isDisable } = req.body ?? {};
	if (!botId) return createResponse(res, HTTPStatusCode.BadRequest, null, "缺少账号ID");
	manager.toggleAccount(botId, Boolean(isDisable)).then((message) => createSuccessResponse(res, null, message)).catch((error) => createServerErrorResponse(res, error.message));
});
/** 删除账号 */
router.post("/wxoc/account/remove", (req, res) => {
	const { botId } = req.body ?? {};
	if (!botId) return createResponse(res, HTTPStatusCode.BadRequest, null, "缺少账号ID");
	manager.removeAccount(botId).then((message) => createSuccessResponse(res, null, message)).catch((error) => createServerErrorResponse(res, error.message));
});
/** 保存通用配置 */
router.post("/wxoc/settings", (req, res) => {
	const body = req.body ?? {};
	const cfg = config();
	const payload = {};
	/** 地址为空回退当前值 避免客户端拼出无效 URL */
	for (const key of ["baseUrl", "cdnUrl"]) {
		payload[key] = String(body[key] ?? "").trim() || cfg[key];
	}
	for (const key of ["botType", "updateCron"]) {
		if (typeof body[key] === "string") payload[key] = body[key].trim();
	}
	for (const key of ["autoUpdate", "debug"]) {
		if (typeof body[key] === "boolean") payload[key] = body[key];
	}
	for (const key of Object.keys(NUMBER_KEYS)) {
		const [min, max] = NUMBER_KEYS[key];
		const value = Number(body[key]);
		payload[key] = Number.isFinite(value) && value >= min && value <= max ? value : cfg[key];
	}
	saveConfig(payload);
	/** 自动更新开关或 cron 变更立即重建调度 */
	restartAutoUpdate(task);
	createSuccessResponse(res, null, "保存成功");
});
/** 保存 bot 级配置 留空的字段沿用通用配置 */
router.post("/wxoc/account/settings", (req, res) => {
	const body = req.body ?? {};
	const accounts = config().accounts;
	const account = accounts.find((item) => item.botId === String(body.botId ?? ""));
	if (!account) return createResponse(res, HTTPStatusCode.NotFound, null, "未找到账号");
	for (const key of ["botAvatar", "userAvatar"]) {
		if (typeof body[key] !== "string") continue;
		const value = body[key].trim();
		if (value) account[key] = value;
		else delete account[key];
	}
	if (typeof body.downloadFile === "boolean") account.downloadFile = body.downloadFile;
	for (const key of Object.keys(BOT_NUMBER_KEYS)) {
		const raw = body[key];
		if (raw === "" || raw === undefined || raw === null) {
			delete account[key];
			continue;
		}
		const [min, max] = BOT_NUMBER_KEYS[key];
		const value = Number(raw);
		if (!Number.isFinite(value) || value < min || value > max) {
			return createResponse(res, HTTPStatusCode.BadRequest, null, `${key} 需在 ${min}-${max} 之间`);
		}
		account[key] = value;
	}
	saveConfig({ accounts });
	createSuccessResponse(res, null, "保存成功");
});

export {  };