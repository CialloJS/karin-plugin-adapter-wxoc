import { dir } from "./dir.js";
import { a as sleep, i as msgId, n as config, o as uuid, r as saveConfig, t as botConfig } from "./config-APaOqPe-.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AdapterBase, contactFriend, createBotOfflineNotice, createFriendMessage, db, logger, redis, registerBot, segment, senderFriend, unregisterBot, watch } from "node-karin";
import QRCode from "qrcode";
import crypto, { createHash } from "node:crypto";
import fs, { mkdir, writeFile } from "node:fs/promises";
import { fileTypeFromBuffer } from "file-type";
import axios from "node-karin/axios";

// src/core/aes.ts
/** 根据密钥长度获取算法 */
const algo = (key) => {
	if (key.length === 16) return "aes-128-ecb";
	if (key.length === 24) return "aes-192-ecb";
	if (key.length === 32) return "aes-256-ecb";
	throw new Error(`不支持的 AES 密钥长度: ${key.length}`);
};
/** PKCS7 填充 */
const pad = (data, size = 16) => {
	const len = size - data.length % size;
	return Buffer.concat([data, Buffer.alloc(len, len)]);
};
/** PKCS7 去填充 */
const unpad = (data, size = 16) => {
	const len = data[data.length - 1];
	if (!len || len < 1 || len > size) return data;
	return data.subarray(0, data.length - len);
};
/** AES-ECB 加密 */
const encrypt = (data, key) => {
	const cipher = crypto.createCipheriv(algo(key), key, null);
	cipher.setAutoPadding(false);
	return Buffer.concat([cipher.update(pad(data)), cipher.final()]);
};
/** AES-ECB 解密 */
const decrypt = (data, key) => {
	const decipher = crypto.createDecipheriv(algo(key), key, null);
	decipher.setAutoPadding(false);
	return unpad(Buffer.concat([decipher.update(data), decipher.final()]));
};

// src/core/calls.ts
/** 每个账号保留条数 */
const MAX = 200;
const dbKey$1 = (botId) => `wxoc:calls:${botId}`;
/** 写队列 串行化读改写 避免并发覆盖 */
let tail$1 = Promise.resolve();
/** 记录一次接口调用 新的在前 超出上限裁剪最旧 */
const call = (botId, item) => {
	if (!botId) return;
	const run = async () => {
		const list = await db.get(dbKey$1(botId)) || [];
		list.unshift(item);
		if (list.length > MAX) list.splice(MAX);
		await db.set(dbKey$1(botId), list);
	};
	const next = tail$1.then(run);
	tail$1 = next.catch(() => {});
};
/** 读取账号最近调用 */
const calls = async (botId) => {
	if (!botId) return [];
	return await db.get(dbKey$1(botId)) || [];
};
/** 删除账号调用记录 */
const clearCalls = async (botId) => {
	if (!botId) return;
	await db.del(dbKey$1(botId));
};

// src/utils/http.ts
/** 统一请求 超时原样抛出 其余包装为带 status 的 Error */
const http = async (config, label) => axios(config).catch((error) => {
	/** 超时原样抛出 由长轮询识别为正常控制流 */
	if (["ECONNABORTED", "ETIMEDOUT"].includes(error.code || "")) throw error;
	const status = error.response?.status;
	const data = error.response?.data;
	const detail = typeof data === "string" && data ? data : error?.message || "未知";
	throw Object.assign(new Error(`${label}: ${status ? `HTTP ${status}: ${detail}` : detail}`), { status });
});

// src/core/media.ts
/** 去除路径 保留文件名 */
const safeName = (name, fallback = "file") => path.basename(String(name || "").replaceAll("\\", "/")).trim() || fallback;
/** 识别扩展名 优先文件头 其次文件名 */
const detectExt = async (buffer, fileName = "") => {
	const type = await fileTypeFromBuffer(buffer);
	return type ? `.${type.ext}` : path.extname(fileName).toLowerCase();
};
/** 解码 base64 并校验大小 Buffer 自动忽略空白与缺失的填充 */
const decodeBase64 = (payload, maxBytes) => {
	const buffer = Buffer.from(payload, "base64");
	if (buffer.length > maxBytes) throw new Error(`媒体大小超出限制 (${maxBytes})`);
	return buffer;
};
/** 解析 base64 data URI */
const parseDataUri = (uri, maxBytes) => {
	const comma = uri.indexOf(",");
	if (comma < 0) throw new Error("无效的 data URI");
	if (!uri.slice(5, comma).split(";").some((flag) => flag.toLowerCase() === "base64")) throw new Error("仅支持 base64 data URI");
	return decodeBase64(uri.slice(comma + 1), maxBytes);
};
/** 从 URL 路径提取文件名 */
const nameFromUrl = (url) => {
	const name = url.pathname.split("/").pop() || "";
	try {
		return safeName(decodeURIComponent(name));
	} catch {
		return safeName(name);
	}
};
/** 解析 URL 非 URL 返回 null */
const parseUrl = (value) => {
	try {
		return new URL(value);
	} catch {
		return null;
	}
};
/** 下载远程媒体 */
const fetchMedia = async (url, timeoutMs, maxBytes) => {
	const response = await http({
		url: url.href,
		method: "get",
		timeout: Math.max(timeoutMs, 1),
		responseType: "arraybuffer"
	}, "下载媒体失败");
	const buffer = Buffer.from(response.data);
	if (buffer.length > maxBytes) throw new Error(`媒体大小超出限制 (${maxBytes})`);
	return buffer;
};
/** 读取本地文件 */
const readLocalFile = async (filePath, maxBytes) => {
	const stat = await fs.stat(filePath);
	if (!stat.isFile()) throw new Error("路径不是文件");
	if (stat.size > maxBytes) throw new Error(`媒体大小超出限制 (${maxBytes})`);
	return await fs.readFile(filePath);
};
/** 解析媒体引用 支持 Buffer/base64/data:/http(s)/file/本地路径/裸 base64 */
const resolveMedia = async (mediaRef, options = {}) => {
	const { timeoutMs = 15e3, maxBytes = 100 * 1024 * 1024, fileName: suppliedName = "" } = options;
	let fileName = safeName(suppliedName);
	let buffer;
	if (Buffer.isBuffer(mediaRef)) {
		buffer = mediaRef;
	} else if (mediaRef.toLowerCase().startsWith("base64://")) {
		buffer = decodeBase64(mediaRef.slice(9), maxBytes);
	} else if (mediaRef.toLowerCase().startsWith("data:")) {
		buffer = parseDataUri(mediaRef, maxBytes);
	} else {
		const url = parseUrl(mediaRef);
		if (url && (url.protocol === "http:" || url.protocol === "https:")) {
			buffer = await fetchMedia(url, timeoutMs, maxBytes);
			if (!suppliedName) fileName = nameFromUrl(url);
		} else {
			const filePath = url && url.protocol === "file:" ? fileURLToPath(url) : mediaRef;
			try {
				buffer = await readLocalFile(filePath, maxBytes);
				if (!suppliedName) fileName = safeName(filePath);
			} catch (error) {
				if (error.code !== "ENOENT") throw error;
				buffer = decodeBase64(mediaRef, maxBytes);
			}
		}
	}
	const ext = await detectExt(buffer, fileName);
	if (ext && path.extname(fileName).toLowerCase() !== ext) {
		fileName = `${path.parse(fileName).name || "file"}${ext}`;
	}
	return {
		buffer,
		fileName
	};
};

// src/adapter/client.ts
/** iLink API 错误 */
var IlinkError = class extends Error {
	/** HTTP 状态码 */
	status;
	/** 应用层返回码 */
	ret;
	/** 应用层错误码 */
	errcode;
	constructor(message, status, ret, errcode) {
		super(message);
		this.name = "IlinkError";
		this.status = status;
		this.ret = ret;
		this.errcode = errcode;
	}
};
/** 是否为登录凭证失效 */
const isTokenInvalid = (error) => {
	const e = error;
	return e.status === 401 || e.status === 403 || e.ret === 100 || e.errcode === -14;
};
/** uint64 标识字段 保持原始字符串避免精度丢失 */
const BIGINT_KEYS = new Set([
	"message_id",
	"msg_id",
	"svr_id"
]);
/** 解析 JSON uint64 标识字段保持字符串 Node 22+ context.source */
const parseJson = (text) => JSON.parse(text, (key, value, context) => typeof value === "number" && BIGINT_KEYS.has(key) ? context?.source ?? String(value) : value);
/** 截断长文本 避免调用记录过大 */
const clip = (value, max = 600) => {
	const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
	return text.length > max ? `${text.slice(0, max)}…` : text;
};
/** 媒体上传超时 按大小估算 至少保留配置的 API 超时（按 128KB/s 下限） */
const uploadTimeout = (base, bytes) => Math.max(base, Math.ceil(bytes / (128 * 1024)) * 1e3);
/** AES 密钥 hex 字符串 */
const HEX_KEY = /^(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{48}|[0-9a-fA-F]{64})$/;
/** 解析媒体 AES 密钥 支持 hex 与 base64 */
const decodeAesKey = (aesKey) => {
	const trimmed = String(aesKey || "").trim();
	if (!trimmed) return null;
	if (HEX_KEY.test(trimmed)) return Buffer.from(trimmed, "hex");
	const decoded = Buffer.from(trimmed, "base64");
	const text = decoded.toString("utf8").trim();
	if (HEX_KEY.test(text)) return Buffer.from(text, "hex");
	return [
		16,
		24,
		32
	].includes(decoded.length) ? decoded : null;
};
/** 微信 ilink API 客户端 */
var WechatClient = class {
	cfg;
	botId;
	token;
	baseUrl;
	constructor(options) {
		this.cfg = options.cfg;
		this.botId = options.botId || "";
		this.token = options.token || "";
		this.baseUrl = options.baseUrl || options.cfg.baseUrl;
	}
	headers(auth) {
		const headers = {
			"Content-Type": "application/json",
			AuthorizationType: "ilink_bot_token",
			"X-WECHAT-UIN": Buffer.from(String(Math.floor(Math.random() * 4294967296))).toString("base64"),
			"iLink-App-Id": "bot",
			"iLink-App-ClientVersion": String(65536)
		};
		if (auth && this.token) headers.Authorization = `Bearer ${this.token}`;
		return headers;
	}
	/** 公共请求元数据 */
	baseInfo() {
		return {
			channel_version: dir.version,
			bot_agent: `${dir.name}/${dir.version}`
		};
	}
	/** 发送请求 处理 iLink 应用层错误 */
	async request(method, endpoint, options = {}) {
		const time = Date.now();
		const request = clip({
			params: options.params,
			body: options.body
		});
		try {
			const response = await http({
				url: `${this.baseUrl}/${endpoint}`,
				method,
				params: options.params,
				headers: {
					...this.headers(options.token ?? false),
					...options.headers
				},
				data: options.body ? JSON.stringify(options.body) : undefined,
				timeout: options.timeout ?? this.cfg.apiTimeout,
				transformResponse: [(data) => data]
			}, "iLink API 请求失败");
			const text = String(response.data);
			const json = text ? parseJson(text) : {};
			const base = json.base_info || json.base_response || {};
			const ret = Number(json.ret ?? base.ret ?? 0);
			const errcode = Number(json.errcode ?? base.errcode ?? 0);
			const record = {
				time,
				method,
				path: endpoint,
				status: response.status,
				duration: Date.now() - time,
				request,
				response: clip(text)
			};
			if (ret !== 0 || errcode !== 0) {
				const message = `iLink API 错误: ret=${ret}, errcode=${errcode}, errmsg=${json.errmsg || base.errmsg || "none"}`;
				call(this.botId, {
					...record,
					error: message
				});
				throw new IlinkError(message, response.status, ret, errcode);
			}
			call(this.botId, record);
			return json;
		} catch (error) {
			/** 长轮询超时是正常控制流 不记 */
			const timeout = ["ECONNABORTED", "ETIMEDOUT"].includes(error.code || "");
			if (!(error instanceof IlinkError) && !(timeout && endpoint === "ilink/bot/getupdates")) {
				call(this.botId, {
					time,
					method,
					path: endpoint,
					status: error.status ?? 0,
					duration: Date.now() - time,
					request,
					error: error.message
				});
			}
			throw error;
		}
	}
	/** 获取登录二维码 */
	getQRCode() {
		return this.request("GET", "ilink/bot/get_bot_qrcode", {
			params: { bot_type: this.cfg.botType },
			timeout: 15e3
		});
	}
	/** 轮询二维码扫码状态 */
	pollQRStatus(qrcode) {
		return this.request("GET", "ilink/bot/get_qrcode_status", {
			params: { qrcode },
			timeout: this.cfg.apiTimeout
		});
	}
	/** 长轮询获取消息 timeout 覆盖默认时长 */
	async getUpdates(syncBuf = "", timeout) {
		try {
			return await this.request("POST", "ilink/bot/getupdates", {
				body: {
					base_info: this.baseInfo(),
					get_updates_buf: syncBuf
				},
				token: true,
				timeout: timeout ?? this.cfg.longPollTimeout
			});
		} catch (error) {
			/** 长轮询超时属正常控制流 返回空响应供重试 */
			if (["ECONNABORTED", "ETIMEDOUT"].includes(error.code || "")) {
				return {
					ret: 0,
					get_updates_buf: syncBuf
				};
			}
			throw error;
		}
	}
	/** 通知服务端连接状态 */
	notify(start) {
		return this.request("POST", `ilink/bot/msg/notify${start ? "start" : "stop"}`, {
			body: { base_info: this.baseInfo() },
			token: true,
			timeout: 1e4
		});
	}
	/** 发送消息 */
	async sendMessage(toUserId, itemList, contextToken) {
		const clientId = uuid();
		return this.request("POST", "ilink/bot/sendmessage", {
			body: {
				base_info: this.baseInfo(),
				msg: {
					from_user_id: "",
					to_user_id: toUserId,
					client_id: clientId,
					message_type: 2,
					message_state: 2,
					context_token: contextToken,
					item_list: itemList
				}
			},
			token: true
		});
	}
	/** 获取媒体上传凭证 */
	getUploadUrl(params) {
		return this.request("POST", "ilink/bot/getuploadurl", {
			body: params,
			token: true
		});
	}
	/** 上传加密文件到 CDN 返回加密查询参数 */
	async uploadToCdn(uploadParam, uploadFullUrl, fileKey, aesKeyHex, buffer) {
		if (!uploadFullUrl && !uploadParam) throw new Error("CDN 上传地址缺失");
		const url = uploadFullUrl || `${this.cfg.cdnUrl}/upload?encrypted_query_param=${encodeURIComponent(uploadParam)}&filekey=${encodeURIComponent(fileKey)}`;
		const response = await http({
			url,
			method: "post",
			data: new Uint8Array(encrypt(buffer, Buffer.from(aesKeyHex, "hex"))),
			headers: { "Content-Type": "application/octet-stream" },
			timeout: uploadTimeout(this.cfg.apiTimeout, buffer.length)
		}, "CDN 上传失败");
		return String(response.headers?.["x-encrypted-param"] || "");
	}
	/** 从 CDN 下载并解密媒体文件 */
	async downloadMedia(encryptQueryParam, aesKey) {
		const response = await http({
			url: `${this.cfg.cdnUrl}/download?encrypted_query_param=${encodeURIComponent(encryptQueryParam)}`,
			method: "get",
			timeout: this.cfg.apiTimeout,
			responseType: "arraybuffer"
		}, "CDN 下载失败");
		const encrypted = Buffer.from(response.data);
		const key = decodeAesKey(aesKey);
		return key ? decrypt(encrypted, key) : encrypted;
	}
	/** 上传媒体文件 file 支持 base64://、http(s)://、本地路径、Buffer */
	async uploadMedia(file, toUserId, kind, fileName = "") {
		const resolved = await resolveMedia(file, {
			timeoutMs: this.cfg.apiTimeout,
			maxBytes: Math.max(1, this.cfg.mediaMaxSizeMb) * 1024 * 1024,
			fileName
		});
		const fileKey = uuid();
		const aesKeyHex = uuid();
		const rawSize = resolved.buffer.length;
		const cipherSize = rawSize + (16 - rawSize % 16 || 16);
		const mediaType = kind === "image" ? 1 : kind === "video" ? 2 : 3;
		const uploadUrl = await this.getUploadUrl({
			filekey: fileKey,
			media_type: mediaType,
			to_user_id: toUserId,
			rawsize: rawSize,
			rawfilemd5: crypto.createHash("md5").update(resolved.buffer).digest("hex"),
			filesize: cipherSize,
			no_need_thumb: true,
			aeskey: aesKeyHex,
			base_info: this.baseInfo()
		});
		const encryptQueryParam = await this.uploadToCdn(uploadUrl.upload_param, uploadUrl.upload_full_url, fileKey, aesKeyHex, resolved.buffer);
		return {
			media: {
				encrypt_query_param: encryptQueryParam,
				aes_key: Buffer.from(aesKeyHex).toString("base64"),
				encrypt_type: 1
			},
			fileSize: cipherSize,
			rawSize,
			fileName: resolved.fileName
		};
	}
	/** 获取"正在输入" ticket */
	getTypingTicket(userId, contextToken) {
		return this.request("POST", "ilink/bot/getconfig", {
			body: {
				ilink_user_id: userId,
				context_token: contextToken,
				base_info: this.baseInfo()
			},
			token: true
		});
	}
	/** 发送"正在输入"状态 */
	sendTypingState(userId, typingTicket, cancel = false) {
		return this.request("POST", "ilink/bot/sendtyping", {
			body: {
				ilink_user_id: userId,
				typing_ticket: typingTicket,
				status: cancel ? 2 : 1,
				base_info: this.baseInfo()
			},
			token: true
		});
	}
};

// src/adapter/convert.ts
/** base64 数据URL */
const b64 = (buffer) => `base64://${buffer.toString("base64")}`;
/** 下载并解密消息条目中的媒体 超过上限抛错 */
const downloadItemMedia = async (cfg, client, specific, label) => {
	const param = specific?.media?.encrypt_query_param;
	if (!param) throw new Error(`媒体下载参数缺失 (${label})`);
	const buffer = await client.downloadMedia(param, specific?.aeskey || specific?.media?.aes_key);
	if (buffer.length > Math.max(1, cfg.mediaMaxSizeMb) * 1024 * 1024) throw new Error(`媒体超过大小上限 (${label})`);
	return buffer;
};
/** 解析单个消息条目为 karin 元素 */
const parseItem = async (cfg, client, item) => {
	switch (item?.type) {
		case 1: {
			const text = item.text_item?.text;
			return text ? segment.text(text) : null;
		}
		case 2: {
			const buffer = await downloadItemMedia(cfg, client, item.image_item, "image_item");
			const name = `image${await detectExt(buffer) || ".jpg"}`;
			return segment.image(b64(buffer), { name });
		}
		case 3: {
			const text = item.voice_item?.text;
			if (text) return segment.text(text);
			const buffer = await downloadItemMedia(cfg, client, item.voice_item, "voice_item");
			return segment.record(b64(buffer));
		}
		case 4: {
			const name = item.file_item?.file_name || "file";
			if (!cfg.downloadFile) return segment.text(`[文件: ${name}]`);
			const buffer = await downloadItemMedia(cfg, client, item.file_item, "file_item");
			return segment.file(b64(buffer), { name });
		}
		case 5: {
			const buffer = await downloadItemMedia(cfg, client, item.video_item, "video_item");
			return segment.video(b64(buffer));
		}
		case 11:
		case 12: {
			const name = (item.tool_call_start_item || item.tool_call_result_item)?.tool_name;
			return segment.text(`[工具调用: ${name || "未知"}]`);
		}
		default: return null;
	}
};
/** 解析引用消息链 返回引用消息ID与引用条目 */
const collectRefs = (itemList = []) => {
	const items = [];
	let messageId = "";
	const walk = (ref) => {
		if (!ref) return;
		if (!messageId) messageId = ref.message_id || ref.msg_id || ref.svr_id || ref.client_id || "";
		const item = ref.message_item;
		if (item) {
			items.push(item);
			walk(item.ref_msg);
		}
	};
	for (const item of itemList) walk(item?.ref_msg);
	return {
		messageId: messageId || msgId(),
		items
	};
};
/** 按局部引用元数据截取文本元素 */
const applyPartial = (elements, ref) => {
	const p = ref.partial_text;
	if (!p) return elements;
	return elements.map((el) => el.type === "text" ? segment.text(String(el.text || "").slice(Number(p.startindex) || 0, Number(p.endindex) || undefined)) : el);
};
/** 解析 ilink 消息条目 lookupRef 用于引用还原 */
const parseItems = async (cfg, client, itemList = [], lookupRef) => {
	const quote = collectRefs(itemList);
	const elements = [];
	/** 解析条目并追加有效元素 单条失败只跳过 避免卡住整个账号 */
	const append = async (items) => {
		for (const item of items) {
			try {
				const element = await parseItem(cfg, client, item);
				if (element) elements.push(element);
			} catch (error) {
				logger.error(`[微信Claw] 消息条目解析失败: ${error.message}`);
			}
		}
	};
	if (quote.items.length) {
		elements.push(segment.reply(quote.messageId));
		await append([...quote.items, ...itemList]);
	} else {
		/** 新版引用仅带 svr_id 从本地缓存还原 */
		const cached = applyPartial(lookupRef ? lookupRef(quote.messageId) : [], itemList[0]?.ref_msg || {});
		if (cached.length) {
			elements.push(segment.reply(quote.messageId));
			elements.push(...cached);
		}
		await append(itemList);
	}
	return elements;
};
/** 文本条目 */
const textItem = (text) => ({
	type: 1,
	text_item: { text }
});
/** 上传媒体文件并构建消息条目 */
const uploadElement = async (client, peerId, file, kind, fileName = "") => {
	const result = await client.uploadMedia(file, peerId, kind, fileName);
	switch (kind) {
		case "image": return {
			type: 2,
			image_item: {
				media: result.media,
				mid_size: result.fileSize
			}
		};
		case "video": return {
			type: 5,
			video_item: {
				media: result.media,
				video_size: result.fileSize
			}
		};
		default: return {
			type: 4,
			file_item: {
				media: result.media,
				file_name: result.fileName,
				len: String(result.rawSize)
			}
		};
	}
};
/** 从转发节点中提取待发送元素 */
const nodeElements = (node) => {
	if (node.subType !== "fake") return [];
	return (node.message ?? []).map((element) => typeof element === "string" ? segment.text(element) : element);
};
/** karin 元素转 ilink 消息批次 文本合并 多媒体各自一批 */
const toBatches = async (client, peerId, elements) => {
	const batches = [];
	const nodeQueue = [];
	const texts = [];
	const flush = () => {
		const text = texts.join("").trim();
		if (text) batches.push([textItem(text)]);
		texts.length = 0;
	};
	/** 上传媒体并入批 失败仅记日志 */
	const pushUpload = async (file, name, kind, label, fallback = "") => {
		flush();
		try {
			batches.push([await uploadElement(client, peerId, file, kind, name || fallback)]);
		} catch (error) {
			logger.error(`[微信Claw] ${label}上传失败: ${error.message}`);
		}
	};
	for (const element of elements) {
		switch (element?.type) {
			case "text":
				texts.push(element.text);
				break;
			/** 微信客户端可渲染 markdown 直接作为文本发送 */
			case "markdown":
				texts.push(element.markdown);
				break;
			case "image":
				await pushUpload(element.file, element.name, "image", "图片");
				break;
			case "video":
				await pushUpload(element.file, element.name, "video", "视频");
				break;
			case "file":
				await pushUpload(element.file, element.name, "file", "文件");
				break;
			case "record":
				await pushUpload(element.file, element.name, "file", "语音", "voice.amr");
				break;
			case "node":
				flush();
				nodeQueue.push(element);
				break;
			default: break;
		}
	}
	flush();
	return {
		batches,
		nodes: nodeQueue
	};
};

// src/core/history.ts
/** 每个会话历史条数上限 */
const HISTORY_MAX = 200;
const dbKey = (botId) => `wxoc:history:${botId}`;
/** 读取账号历史 */
const read = async (botId) => await db.get(dbKey(botId)) || {};
/** 写队列 串行化读改写 避免并发覆盖 */
let tail = Promise.resolve();
/** 历史消息存储 (Karin kv 数据库) */
const history = {
	/** 保存历史消息 超出上限裁剪最旧 */
	save(botId, raw) {
		const run = async () => {
			if (!botId || !raw?.messageId) return;
			const peer = raw.contact?.peer;
			if (!peer) return;
			const data = await read(botId);
			const list = data[peer] || [];
			const index = list.findIndex((item) => item.messageId === raw.messageId);
			if (index !== -1) list[index] = raw;
			else list.push(raw);
			if (list.length > HISTORY_MAX) list.splice(0, list.length - HISTORY_MAX);
			data[peer] = list;
			await db.set(dbKey(botId), data);
		};
		const next = tail.then(run);
		tail = next.catch(() => {});
		return next;
	},
	/** 获取单条历史消息 */
	async get(botId, messageId) {
		if (!botId || !messageId) return null;
		const data = await read(botId);
		for (const list of Object.values(data)) {
			const raw = list.find((item) => item.messageId === messageId);
			if (raw) return raw;
		}
		return null;
	},
	/** 获取会话历史 startMsgId 为空取最新 count 条 否则取该消息及之前 新→旧 */
	async list(botId, userId, startMsgId, count) {
		if (!botId || !userId) return [];
		const list = (await read(botId))[userId] || [];
		if (!list.length) return [];
		let selected;
		if (startMsgId) {
			const index = list.findIndex((item) => item.messageId === startMsgId);
			if (index === -1) return [];
			selected = list.slice(Math.max(0, index - count + 1), index + 1);
		} else {
			selected = list.slice(-count);
		}
		return selected.reverse();
	},
	/** 删除账号历史 */
	async clear(botId) {
		if (!botId) return;
		await db.del(dbKey(botId));
	}
};

// src/core/state.ts
const hashKey = (botId) => `karin:wechat-oc:${botId}`;
/** 读取哈希字段 失败仅记录日志 */
const hget = async (botId, field) => {
	try {
		return await redis.hGet(hashKey(botId), field) || "";
	} catch (error) {
		logger.error(`[微信Claw] 读取 ${field} 失败: ${error.message}`);
		return "";
	}
};
/** 账号状态存储 (syncBuf / contextToken) */
const state = {
	/** 获取长轮询游标 */
	async getSyncBuf(botId) {
		return botId ? hget(botId, "syncBuf") : "";
	},
	/** 保存长轮询游标 */
	async setSyncBuf(botId, syncBuf) {
		if (!botId || !syncBuf) return;
		await redis.hSet(hashKey(botId), "syncBuf", syncBuf);
	},
	/** 获取会话上下文 token */
	async getContext(botId, userId) {
		if (!botId || !userId) return "";
		return hget(botId, `context:${userId}`);
	},
	/** 保存会话上下文 token */
	async setContext(botId, userId, contextToken) {
		if (!botId || !userId || !contextToken) return;
		await redis.hSet(hashKey(botId), `context:${userId}`, contextToken);
	},
	/** 删除会话上下文 token */
	async clearContext(botId, userId) {
		if (!botId || !userId) return;
		await redis.hDel(hashKey(botId), `context:${userId}`);
	},
	/** 记录联系人昵称 */
	async setContact(botId, userId, name) {
		if (!botId || !userId || !name) return;
		/** shortcut: 旧数据为 JSON 字符串，收到新消息后自动覆盖为新格式 */
		await redis.hSet(hashKey(botId), `contact:${userId}`, name);
	},
	/** 获取单个联系人昵称 */
	async getContact(botId, userId) {
		if (!botId || !userId) return "";
		return hget(botId, `contact:${userId}`);
	},
	/** 获取全部联系人 */
	async getContacts(botId) {
		if (!botId) return [];
		try {
			const all = await redis.hGetAll(hashKey(botId));
			return Object.entries(all || {}).filter(([key]) => key.startsWith("contact:")).map(([key, name]) => ({
				userId: key.slice(8),
				name
			}));
		} catch (error) {
			logger.error(`[微信Claw] 读取联系人失败: ${error.message}`);
			return [];
		}
	},
	/** 清理账号全部状态 */
	async clear(botId) {
		if (!botId) return;
		await redis.del(hashKey(botId));
	}
};

// src/adapter/bot.ts
/** 微信Claw适配器 */
var WechatAdapter = class extends AdapterBase {
	/** 停止标志 */
	stop = false;
	/** 协议客户端 */
	client;
	/** 账号配置 */
	data;
	#cfg;
	#offline;
	/** 消息去重缓存 */
	#seen = new Map();
	/** 消息缓存 */
	#cache = new Map();
	/** 正在输入状态 */
	#typing = new Map();
	constructor(cfg, account, offline) {
		super();
		this.#cfg = cfg;
		this.#offline = offline;
		this.data = account;
		this.client = new WechatClient({
			cfg,
			botId: account.botId,
			token: account.token,
			baseUrl: account.baseUrl
		});
		this.adapter.name = "WeixinClaw";
		this.adapter.version = dir.version;
		this.adapter.platform = "wechat";
		this.adapter.standard = "other";
		this.adapter.protocol = "wechat-claw";
		this.adapter.communication = "other";
		this.adapter.address = cfg.baseUrl;
		this.account.selfId = account.botId;
		this.account.uid = account.userId;
		this.account.uin = account.botId;
		this.account.name = account.nickname || account.botId;
		this.account.avatar = cfg.botAvatar;
		/** 供 e.bot.super 调用扩展方法 */
		this.super = this;
	}
	/** 注册并启动消息轮询 */
	async start() {
		this.adapter.index = registerBot("other", this);
		/** 通知上线 不阻塞 */
		this.client.notify(true).catch(() => {});
		this.#poll();
	}
	/** 停止轮询并注销 */
	async destroy() {
		this.stop = true;
		unregisterBot("index", this.adapter.index);
		/** 通知下线 不阻塞 */
		this.client.notify(false).catch(() => {});
	}
	/** 下线通知 */
	async offlineNotice(message) {
		const contact = contactFriend(this.selfId);
		createBotOfflineNotice({
			bot: this,
			time: Date.now(),
			eventId: this.selfId,
			rawEvent: { message },
			contact,
			sender: senderFriend(this.selfId, this.account.name),
			content: {
				tag: "账号下线",
				message
			},
			srcReply: (elements) => this.sendMsg(contact, elements)
		});
	}
	/** 消息轮询 */
	async #poll() {
		let errors = 0;
		/** 优先用服务端建议的超时 */
		let pollTimeout = this.#cfg.longPollTimeout;
		while (!this.stop) {
			try {
				const syncBuf = await state.getSyncBuf(this.selfId);
				const result = await this.client.getUpdates(syncBuf, pollTimeout);
				pollTimeout = result.longpolling_timeout_ms || this.#cfg.longPollTimeout;
				if (errors >= 3) logger.bot("info", this.selfId, `[微信Claw] 网络恢复 (共重试${errors}次)`);
				errors = 0;
				/** 全部成功后才推进游标 避免丢消息 */
				for (const msg of result.msgs || []) {
					if (this.stop) return;
					await this.#onMessage(msg);
				}
				if (!this.stop && result.get_updates_buf) {
					await state.setSyncBuf(this.selfId, result.get_updates_buf);
				}
			} catch (error) {
				if (this.stop) return;
				const message = error.message || "";
				if (isTokenInvalid(error)) {
					await this.#offline(this.selfId, `登录凭证已失效: ${message}`);
					return;
				}
				errors++;
				const ms = Math.min(errors * 5e3, 3e5);
				/** 前3次逐条报 之后每10次汇总 避免刷屏 */
				if (errors <= 3 || errors % 10 === 0) {
					logger.bot("warn", this.selfId, `[微信Claw] 轮询断开 (第${errors}次重连 休眠${ms / 1e3}s): ${message}`);
				}
				await sleep(ms);
			}
		}
	}
	/** 处理收到的消息 */
	async #onMessage(msg) {
		const userId = msg.from_user_id;
		if (!userId) return;
		const messageId = msg.message_id || msg.msg_id || msgId();
		const dedupKey = `${this.selfId}:${messageId}:${msg.client_id || ""}`;
		if (this.#seen.has(dedupKey)) return;
		if (msg.context_token) await state.setContext(this.selfId, userId, msg.context_token);
		/** 记录联系人昵称 */
		if (msg.from_user_name) await state.setContact(this.selfId, userId, msg.from_user_name);
		/** 引用还原 仅携带 svr_id 时从本地缓存取 */
		const elements = await parseItems(this.#cfg, this.client, msg.item_list, (id) => this.#cache.get(id)?.elements || []);
		if (!elements.length) return;
		const nickname = msg.from_user_name || this.account.name;
		const contact = contactFriend(userId, nickname);
		const raw = {
			time: Date.now(),
			messageId,
			messageSeq: Number(messageId) || 0,
			contact,
			sender: senderFriend(userId, nickname),
			elements
		};
		this.#cacheMessage(raw);
		createFriendMessage({
			bot: this,
			time: raw.time,
			contact,
			sender: senderFriend(userId, nickname),
			rawEvent: raw,
			messageId,
			messageSeq: raw.messageSeq,
			eventId: messageId,
			elements,
			srcReply: (elements) => this.sendMsg(contact, elements)
		});
		this.#seen.set(dedupKey, Date.now());
		while (this.#seen.size > 500) {
			this.#seen.delete(this.#seen.keys().next().value);
		}
	}
	/** 写入内存缓存 10 分钟过期 上限 100 条 */
	#remember(raw) {
		this.#cache.set(raw.messageId, raw);
		setTimeout(() => this.#cache.delete(raw.messageId), 10 * 60 * 1e3);
		while (this.#cache.size > 100) {
			const first = this.#cache.keys().next().value;
			this.#cache.delete(first);
		}
	}
	/** 缓存消息 内存 + 历史存储 供 getMsg / 引用 / 历史消息用 */
	#cacheMessage(raw) {
		this.#remember(raw);
		history.save(this.selfId, raw).catch((error) => {
			logger.bot("warn", this.selfId, `[微信Claw] 保存历史消息失败: ${error.message}`);
		});
	}
	/** shortcut: 批次发到一半失败时 karin 外层重试会重发已发出的批次，出现重复消息时改为返回部分成功结果 */
	async sendMsg(contact, elements) {
		if (contact.scene !== "friend") throw new Error("微信Claw仅支持好友私聊");
		const peerId = contact.peer;
		const contextToken = await state.getContext(this.selfId, peerId);
		if (!contextToken) {
			throw new Error("缺少上下文 contextToken 无法发送消息 请先让对方给你发一条消息");
		}
		const { batches, nodes } = await toBatches(this.client, peerId, elements);
		if (!batches.length && !nodes.length) throw new Error("消息为空或不支持的消息类型");
		this.stopTyping(peerId).catch(() => {});
		try {
			const results = [];
			for (const batch of batches) {
				results.push(await this.client.sendMessage(peerId, batch, contextToken));
			}
			for (const node of nodes) {
				await this.sendForwardMsg(contact, [node]);
			}
			const messageId = String(results[0]?.msg?.message_id || results[0]?.message_id || uuid().slice(0, 20));
			if (this.#cfg.debug) {
				logger.bot("debug", this.selfId, `[微信Claw] 发送消息: ${JSON.stringify(results)}`);
			}
			/** 发送的消息也存入历史 */
			this.#cacheMessage({
				time: Date.now(),
				messageId,
				messageSeq: Number(messageId) || 0,
				contact,
				sender: senderFriend(this.selfId, this.account.name),
				elements
			});
			return {
				messageId,
				time: Date.now(),
				rawData: results,
				message_id: messageId,
				messageTime: Date.now()
			};
		} catch (error) {
			if (error.ret === -2) {
				await state.clearContext(this.selfId, peerId);
				throw new Error("上下文 contextToken 已过期 请先让对方给你发一条消息");
			}
			throw error;
		}
	}
	/** 发送合并转发消息 降级为逐条发送 */
	async sendForwardMsg(contact, elements) {
		const parts = [];
		for (const node of elements) parts.push(...nodeElements(node));
		let messageId = "";
		for (const part of parts) {
			const result = await this.sendMsg(contact, [part]);
			messageId = result.messageId;
		}
		if (!messageId) throw new Error("合并转发消息为空");
		/** 缓存合成消息 供 getForwardMsg / sendLongMsg 使用 */
		this.#remember({
			time: Date.now(),
			messageId,
			messageSeq: Number(messageId) || 0,
			contact,
			sender: senderFriend(this.selfId, this.account.name),
			elements: parts
		});
		return {
			messageId,
			forwardId: messageId
		};
	}
	/** 获取合并转发消息 仅支持本账号发送过的 */
	async getForwardMsg(resId) {
		const raw = this.#cache.get(resId);
		return raw ? [raw] : [];
	}
	/** 发送长消息 基于已发送的转发内容重发 */
	async sendLongMsg(contact, resId) {
		const [raw] = await this.getForwardMsg(resId);
		if (!raw) throw new Error("长消息内容不存在或已过期");
		return this.sendMsg(contact, raw.elements);
	}
	/** 协议不支持仅上传 降级为发送合并转发 */
	async createResId(contact, elements) {
		const { forwardId } = await this.sendForwardMsg(contact, elements);
		return forwardId;
	}
	/** 上传文件 降级为直接发送文件消息 */
	async uploadFile(contact, file, name) {
		const element = {
			type: "file",
			file: `file://${file}`,
			name
		};
		await this.sendMsg(contact, [element]);
	}
	/** 下载文件到插件数据目录 支持 url 和 base64 */
	async downloadFile(options) {
		const root = path.join(dir.karinPath, "data", "downloads");
		await mkdir(root, { recursive: true });
		let buffer;
		let fileName = options?.fileName || "";
		if (options && "base64" in options && options.base64) {
			buffer = Buffer.from(options.base64, "base64");
			fileName ||= createHash("md5").update(options.base64).digest("hex");
		} else if (options?.url) {
			const response = await http({
				url: options.url,
				method: "get",
				responseType: "arraybuffer",
				timeout: this.#cfg.apiTimeout
			}, "下载文件失败");
			buffer = Buffer.from(response.data);
			const ext = path.extname(new URL(options.url).pathname) || ".bin";
			fileName ||= `${createHash("md5").update(buffer).digest("hex")}${ext}`;
		} else {
			throw new Error("downloadFile 需要 url 或 base64");
		}
		const filePath = path.join(root, path.basename(fileName));
		await writeFile(filePath, buffer);
		return { filePath };
	}
	/** 微信Claw不支持撤回消息 */
	async recallMsg() {
		throw new Error("微信Claw协议不支持撤回消息");
	}
	/** 获取消息 不传 messageId 取会话最新一条 */
	async getMsg(contact, messageId) {
		const id = typeof contact === "string" ? contact : messageId;
		if (id) {
			const raw = this.#cache.get(id) || await history.get(this.selfId, id);
			if (!raw) throw new Error("未找到消息");
			return raw;
		}
		if (typeof contact === "string") throw new Error("获取消息需要提供消息ID");
		const [raw] = await history.list(this.selfId, contact.peer, "", 1);
		if (!raw) throw new Error("未找到历史消息");
		return raw;
	}
	/** 获取历史消息 startMsgId 为空取最新 count 条 */
	async getHistoryMsg(contact, startMsgId, count = 1) {
		return history.list(this.selfId, contact.peer, startMsgId ? String(startMsgId) : "", Math.max(1, count || 1));
	}
	/** 获取头像url bot 用 botAvatar 其余用 userAvatar */
	async getAvatarUrl(userId = this.selfId) {
		return userId === this.selfId ? this.#cfg.botAvatar : this.#cfg.userAvatar;
	}
	/** 微信Claw不支持群聊 */
	async getGroupAvatarUrl() {
		throw new Error("微信Claw不支持群聊");
	}
	/** 获取陌生人信息 */
	async getStrangerInfo(targetId) {
		const nick = await state.getContact(this.selfId, targetId);
		return {
			userId: targetId,
			uid: targetId,
			nick
		};
	}
	/** 好友列表 来自联系人缓存 */
	async getFriendList() {
		const contacts = await state.getContacts(this.selfId);
		return contacts.map((contact) => ({
			userId: contact.userId,
			uid: contact.userId,
			nick: contact.name
		}));
	}
	/** 微信Claw不支持群聊 返回空列表 */
	async getGroupList() {
		return [];
	}
	/** 微信Claw不支持群聊 */
	async getGroupInfo(_groupId) {
		throw new Error("微信Claw不支持群聊");
	}
	/** 微信Claw不支持群聊 返回空列表 */
	async getGroupMemberList(_groupId) {
		return [];
	}
	/** 微信Claw不支持群聊 */
	async getGroupMemberInfo(_groupId, targetId) {
		throw new Error(`微信Claw不支持群聊 (${targetId})`);
	}
	/** 发送"正在输入" 返回 ownerId */
	async sendTyping(peerId) {
		const ownerId = uuid().slice(0, 8);
		let typing = this.#typing.get(peerId);
		if (typing) {
			typing.owners.add(ownerId);
			return ownerId;
		}
		typing = {
			ticket: "",
			contextToken: "",
			expire: 0,
			timer: null,
			autoStop: null,
			owners: new Set([ownerId])
		};
		this.#typing.set(peerId, typing);
		const perform = async () => {
			try {
				const contextToken = await state.getContext(this.selfId, peerId);
				if (!contextToken) return;
				if (!typing.ticket || typing.contextToken !== contextToken || Date.now() > typing.expire) {
					const res = await this.client.getTypingTicket(peerId, contextToken);
					typing.ticket = res.typing_ticket;
					typing.contextToken = contextToken;
					typing.expire = Date.now() + this.#cfg.typingTicketTtl;
				}
				await this.client.sendTypingState(peerId, typing.ticket);
			} catch (error) {
				logger.bot("error", this.selfId, `[微信Claw] 发送正在输入状态失败: ${error.message}`);
			}
		};
		await perform();
		typing.timer = setInterval(perform, this.#cfg.typingKeepalive);
		typing.autoStop = setTimeout(() => this.stopTyping(peerId), this.#cfg.typingTtl);
		return ownerId;
	}
	/** 停止"正在输入" ownerId 仅移除对应触发源 */
	async stopTyping(peerId, ownerId = null) {
		const typing = this.#typing.get(peerId);
		if (!typing) return;
		if (ownerId) {
			typing.owners.delete(ownerId);
		} else {
			typing.owners.clear();
		}
		if (typing.owners.size > 0) return;
		clearInterval(typing.timer);
		clearTimeout(typing.autoStop);
		this.#typing.delete(peerId);
		if (typing.ticket) {
			try {
				await this.client.sendTypingState(peerId, typing.ticket, true);
			} catch {}
		}
	}
};

// src/adapter/index.ts
/** 账号管理 */
var Manager = class {
	/** 在线适配器 */
	bots = new Map();
	/** 正在连接的账号 防止并发重复连接 */
	#connecting = new Set();
	/** 热加载去抖定时器 */
	#reloadTimer;
	/** 网页扫码登录会话 */
	#logins = new Map();
	constructor() {
		/** 监听配置文件 变更后热加载账号 */
		setTimeout(() => watch(path.join(dir.ConfigDir, "config.json"), () => this.#reload()), 2e3);
	}
	/** 配置变更后差异同步账号连接 */
	#reload() {
		clearTimeout(this.#reloadTimer);
		this.#reloadTimer = setTimeout(async () => {
			const accounts = config().accounts;
			const tasks = [];
			/** 配置中已移除、禁用、凭证或 bot 级配置变更的账号 断开 */
			for (const [botId, adapter] of this.bots) {
				const account = accounts.find((a) => a.botId === botId);
				const changed = account && JSON.stringify(botConfig(account)) !== JSON.stringify(botConfig(adapter.data));
				if (!account || account.isDisable || account.token !== adapter.data.token || account.baseUrl !== adapter.data.baseUrl || changed) {
					tasks.push(this.destroy(botId));
				}
			}
			await Promise.all(tasks);
			/** 新增或重新启用的账号 连接 需等断开完成后再判断 */
			const connects = [];
			for (const account of accounts) {
				if (!account.token || account.isDisable || this.bots.has(account.botId) || this.#connecting.has(account.botId)) continue;
				connects.push(this.connect(account));
			}
			await Promise.all(connects);
		}, 1e3);
	}
	/** 生成新的账号ID 9位数字 */
	#nextId() {
		const accounts = config().accounts;
		while (true) {
			const id = String(Math.floor(Math.random() * 1e9)).padStart(9, "0");
			if (!accounts.some((a) => a.botId === id) && !this.bots.has(id)) return id;
		}
	}
	/** 按序号/ID/昵称查找账号 */
	findAccount(input) {
		const accounts = config().accounts;
		const index = Number(input) - 1;
		if (Number.isInteger(index) && index >= 0 && index < accounts.length) return accounts[index];
		return accounts.find((a) => a.botId === input || a.userId === input || a.nickname === input);
	}
	/** 启动时并行加载所有账号 */
	async load() {
		const accounts = config().accounts.filter((a) => a.token && !a.isDisable && !this.bots.has(a.botId));
		if (!accounts.length) return;
		await Promise.all(accounts.map((account) => this.connect(account)));
	}
	/** 连接账号 凭证失效由轮询下线兜底 */
	async connect(account) {
		if (!account.token) return { error: "缺少登录凭证" };
		/** 已在连接中直接放行 避免重复连接 */
		if (this.#connecting.has(account.botId) || this.bots.has(account.botId)) return {};
		this.#connecting.add(account.botId);
		try {
			await this.#create(account);
			return {};
		} catch (error) {
			logger.error(`[微信Claw] ${account.botId} 连接失败: ${error.message}`);
			return { error: error.message };
		} finally {
			this.#connecting.delete(account.botId);
		}
	}
	/** 创建并启动适配器 已存在先停旧的 失败回滚登记 */
	async #create(account) {
		await this.destroy(account.botId);
		const adapter = new WechatAdapter(botConfig(account), account, (botId, message) => this.#onOffline(botId, message));
		this.bots.set(account.botId, adapter);
		try {
			await adapter.start();
		} catch (error) {
			this.bots.delete(account.botId);
			throw error;
		}
	}
	/** 停止并移除适配器 */
	async destroy(botId) {
		const adapter = this.bots.get(botId);
		if (!adapter) return;
		this.bots.delete(botId);
		await adapter.destroy();
	}
	/** 删除账号 停止适配器并清理状态 */
	async remove(account) {
		await this.destroy(account.botId);
		await state.clear(account.botId);
		await history.clear(account.botId);
		await clearCalls(account.botId);
		saveConfig({ accounts: config().accounts.filter((a) => a.botId !== account.botId) });
	}
	/** 账号下线处理 */
	async #onOffline(botId, message) {
		const adapter = this.bots.get(botId);
		if (adapter) await adapter.offlineNotice(message);
		/** config() 每次读盘返回新对象 必须改同一份数组再保存 */
		const accounts = config().accounts;
		const account = accounts.find((a) => a.botId === botId);
		if (account) {
			account.token = "";
			account.isDisable = true;
			saveConfig({ accounts });
		}
		await this.destroy(botId);
	}
	/** 扫码登录 seq 为重登账号序号 保留其 botId 与数据 */
	async login(e, seq) {
		let target;
		if (seq) {
			target = this.findAccount(seq);
			if (!target) {
				await e.reply("未找到该账号，用 #Claw账号列表 查看序号");
				return false;
			}
		}
		const client = new WechatClient({ cfg: config() });
		const qr = await this.#getQR(client);
		if ("error" in qr) {
			await e.reply(qr.error);
			return false;
		}
		await this.#showQR(e, qr);
		const { account, error } = await this.#pollLogin(client, qr.qrcode, target);
		if (!account) {
			await e.reply(error || "登录失败");
			return false;
		}
		if (error) {
			await e.reply(`微信Claw登录成功但连接失败: ${error}`);
			return false;
		}
		await e.reply(`微信Claw登录成功: ${account.nickname}`);
		return true;
	}
	/** 网页发起扫码登录 结果后台轮询写回会话 */
	async startWebLogin(seq) {
		const target = seq ? this.findAccount(seq) : undefined;
		if (seq && !target) return { error: "未找到该账号" };
		const client = new WechatClient({ cfg: config() });
		const qr = await this.#getQR(client);
		if ("error" in qr) return qr;
		const session = {
			id: uuid(),
			image: await QRCode.toDataURL(qr.qrcode_img_content, {
				width: 300,
				margin: 2
			}),
			status: "waiting",
			message: "等待扫码中"
		};
		this.#logins.set(session.id, session);
		this.#pollLogin(client, qr.qrcode, target, session).then(({ account, error }) => {
			session.status = account && !error ? "done" : "failed";
			session.message = error || "登录成功";
			session.account = account;
		}).catch((error) => {
			session.status = "failed";
			session.message = error.message;
		}).finally(() => {
			/** 结果保留一分钟供页面读取 */
			setTimeout(() => this.#logins.delete(session.id), 6e4).unref();
		});
		return session;
	}
	/** 查询网页扫码登录会话 */
	getWebLogin(id) {
		return this.#logins.get(id);
	}
	/** 获取登录二维码 失败返回错误信息 */
	async #getQR(client) {
		try {
			const qr = await client.getQRCode();
			if (!qr?.qrcode || !qr?.qrcode_img_content) return { error: "获取二维码失败" };
			return qr;
		} catch (error) {
			return { error: `获取二维码失败: ${error.message}` };
		}
	}
	/** 轮询扫码状态 成功返回账号 失败返回错误信息 */
	async #pollLogin(client, qrcode, target, session) {
		/** 登录等待时长 5 分钟 */
		const deadline = Date.now() + 5 * 60 * 1e3;
		while (Date.now() < deadline) {
			await sleep(config().qrPollInterval);
			let status;
			try {
				status = await client.pollQRStatus(qrcode);
			} catch {
				continue;
			}
			if (status.status === "expired") return { error: "二维码已过期，请重新登录" };
			/** 已扫码待确认 兼容 scaned 拼写 */
			if (session && status.status.startsWith("scan")) {
				session.status = "scanned";
				session.message = "已扫码，请在手机上确认";
				continue;
			}
			if (status.status !== "confirmed") continue;
			const { bot_token: token, ilink_user_id: userId, ilink_bot_id: accountId, nickname, baseurl } = status;
			if (!token || !userId) continue;
			const account = await this.#saveLogin({
				ilink_user_id: userId,
				ilink_bot_id: accountId,
				bot_token: token,
				nickname,
				baseurl
			}, target);
			const result = await this.connect(account);
			return result.error ? {
				account,
				error: result.error
			} : { account };
		}
		return { error: "登录超时，请重新尝试" };
	}
	/** 展示登录二维码 */
	async #showQR(e, qr) {
		const link = qr.qrcode_img_content;
		/** 终端适配器直接在终端打印二维码 */
		if (e.bot.adapter.protocol === "console") {
			const terminal = await QRCode.toString(link, {
				type: "terminal",
				small: true
			});
			process.stdout.write(`\n请使用微信扫码登录:\n${terminal}\n${link}\n`);
			return;
		}
		try {
			const image = (await QRCode.toDataURL(link, {
				width: 300,
				margin: 2
			})).split(",")[1];
			await e.reply([segment.text("请使用微信扫码登录"), segment.image(`base64://${image}`)]);
		} catch {
			await e.reply(`请扫码登录 或访问链接: ${link}`);
		}
	}
	/** 保存登录结果 target 为重登的既有账号 保留其 botId 与数据 */
	async #saveLogin(status, target) {
		const accounts = config().accounts;
		const account = target ? accounts.find((a) => a.botId === target.botId) : accounts.find((a) => a.userId === status.ilink_user_id);
		if (account) {
			account.token = status.bot_token;
			account.userId = status.ilink_user_id;
			account.accountId = status.ilink_bot_id || account.accountId;
			if (status.baseurl) account.baseUrl = status.baseurl;
			account.isDisable = false;
			if (!account.botId) account.botId = this.#nextId();
			await this.destroy(account.botId);
		} else {
			accounts.push({
				botId: this.#nextId(),
				token: status.bot_token,
				accountId: status.ilink_bot_id || "",
				userId: status.ilink_user_id,
				nickname: status.nickname || `微信Claw${accounts.length + 1}`,
				baseUrl: status.baseurl
			});
		}
		saveConfig({ accounts });
		return account || accounts[accounts.length - 1];
	}
	/** 账号列表文本 */
	listText() {
		const accounts = config().accounts;
		if (!accounts.length) return "暂无账号，用 #Claw登录 添加";
		const list = accounts.map((account, index) => {
			const status = account.isDisable ? "已禁用" : this.bots.has(account.botId) ? "在线" : "离线";
			return `${index + 1}. ${account.nickname || account.botId} [${status}]\n   ${account.userId}`;
		});
		return `微信Claw账号列表:\n${list.join("\n")}`;
	}
	/** 删除账号 */
	async removeAccount(input) {
		const account = this.findAccount(input);
		if (!account) return "未找到账号，用 #Claw账号列表 查看";
		const name = account.nickname || account.botId;
		await this.remove(account);
		return `已删除 ${name}，剩余 ${config().accounts.length} 个账号`;
	}
	/** 禁用/启用账号 */
	async toggleAccount(input, disable) {
		const account = this.findAccount(input);
		if (!account) return "未找到账号，用 #Claw账号列表 查看";
		if (account.isDisable === disable) return `账号已是${disable ? "禁用" : "启用"}状态`;
		if (disable) await this.destroy(account.botId);
		const accounts = config().accounts;
		const current = accounts.find((a) => a.botId === account.botId);
		if (current) current.isDisable = disable;
		saveConfig({ accounts });
		return `已${disable ? "禁用" : "启用"} ${account.nickname || account.botId}`;
	}
};
const manager = new Manager();
/** 启动时加载账号 */
manager.load();

export { calls as n, manager as t };