import crypto from 'node:crypto'
import * as aes from '@/core/aes'
import { call } from '@/core/calls'
import { resolveMedia } from '@/core/media'
import { dir } from '@/dir'
import { uuid } from '@/utils/common'
import { http } from '@/utils/http'
import type { Config, IlinkMedia, IlinkMessage, QRCodeResponse, QRCodeStatus, SendMessageResponse } from '@/types'

/** API 客户端选项 */
interface ClientOptions {
  cfg: Config
  /** 调用记录归属账号 扫码登录等无账号场景不传 */
  botId?: string
  token?: string
  /** 覆盖 API 地址 扫码登录成功时使用 */
  baseUrl?: string
}

/** API 请求选项 */
interface RequestOptions {
  params?: Record<string, string>
  body?: object
  token?: boolean
  timeout?: number
  headers?: Record<string, string>
}

/** 媒体上传凭证响应 */
interface UploadUrlResponse {
  upload_param?: string
  upload_full_url?: string
}

/** 媒体上传结果 */
interface UploadResult {
  media: IlinkMedia
  fileSize: number
  rawSize: number
  fileName: string
}

/** 消息更新响应 */
interface UpdatesResponse {
  ret?: number
  msgs?: IlinkMessage[]
  get_updates_buf?: string
  /** 服务端建议的下轮长轮询超时 (ms) */
  longpolling_timeout_ms?: number
}

/** iLink API 错误 */
export class IlinkError extends Error {
  /** HTTP 状态码 */
  status?: number
  /** 应用层返回码 */
  ret?: number
  /** 应用层错误码 */
  errcode?: number

  constructor (message: string, status?: number, ret?: number, errcode?: number) {
    super(message)
    this.name = 'IlinkError'
    this.status = status
    this.ret = ret
    this.errcode = errcode
  }
}

/** 是否为登录凭证失效 */
export const isTokenInvalid = (error: unknown): boolean => {
  const e = error as IlinkError
  return e.status === 401 || e.status === 403 ||
    e.ret === 100 || e.errcode === -14
}

/** uint64 标识字段 保持原始字符串避免精度丢失 */
const BIGINT_KEYS = new Set(['message_id', 'msg_id', 'svr_id'])

/** 解析 JSON uint64 标识字段保持字符串 Node 22+ context.source */
const parseJson = <T> (text: string): T => JSON.parse(text, (key: string, value: unknown, context?: { source?: string }) =>
  typeof value === 'number' && BIGINT_KEYS.has(key) ? (context?.source ?? String(value)) : value) as T

/** 截断长文本 避免调用记录过大 */
const clip = (value: unknown, max = 600): string => {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/** 媒体上传超时 按大小估算 至少保留配置的 API 超时（按 128KB/s 下限） */
const uploadTimeout = (base: number, bytes: number): number =>
  Math.max(base, Math.ceil(bytes / (128 * 1024)) * 1000)

/** AES 密钥 hex 字符串 */
const HEX_KEY = /^(?:[0-9a-fA-F]{32}|[0-9a-fA-F]{48}|[0-9a-fA-F]{64})$/

/** 解析媒体 AES 密钥 支持 hex 与 base64 */
export const decodeAesKey = (aesKey?: string): Buffer | null => {
  const trimmed = String(aesKey || '').trim()
  if (!trimmed) return null
  if (HEX_KEY.test(trimmed)) return Buffer.from(trimmed, 'hex')

  const decoded = Buffer.from(trimmed, 'base64')
  const text = decoded.toString('utf8').trim()
  if (HEX_KEY.test(text)) return Buffer.from(text, 'hex')
  return [16, 24, 32].includes(decoded.length) ? decoded : null
}

/** 微信 ilink API 客户端 */
export class WechatClient {
  private readonly cfg: Config
  private readonly botId: string
  private readonly token: string
  private readonly baseUrl: string

  constructor (options: ClientOptions) {
    this.cfg = options.cfg
    this.botId = options.botId || ''
    this.token = options.token || ''
    this.baseUrl = options.baseUrl || options.cfg.baseUrl
  }

  private headers (auth: boolean): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      AuthorizationType: 'ilink_bot_token',
      'X-WECHAT-UIN': Buffer.from(String(Math.floor(Math.random() * 4294967296))).toString('base64'),
      'iLink-App-Id': 'bot',
      'iLink-App-ClientVersion': String(0x00010000), // 客户端版本 uint32 编码 0x00MMNNPP
    }
    if (auth && this.token) headers.Authorization = `Bearer ${this.token}`
    return headers
  }

  /** 公共请求元数据 */
  private baseInfo (): object {
    return {
      channel_version: dir.version,
      bot_agent: `${dir.name}/${dir.version}`,
    }
  }

  /** 发送请求 处理 iLink 应用层错误 */
  private async request<T> (method: string, endpoint: string, options: RequestOptions = {}): Promise<T> {
    const time = Date.now()
    const request = clip({ params: options.params, body: options.body })
    try {
      const response = await http({
        url: `${this.baseUrl}/${endpoint}`,
        method,
        params: options.params,
        headers: { ...this.headers(options.token ?? false), ...options.headers },
        data: options.body ? JSON.stringify(options.body) : undefined,
        timeout: options.timeout ?? this.cfg.apiTimeout,
        transformResponse: [(data: string) => data],
      }, 'iLink API 请求失败')

      const text = String(response.data)
      const json = text ? parseJson<Record<string, unknown>>(text) : {}
      const base = (json.base_info || json.base_response || {}) as { ret?: number, errcode?: number, errmsg?: string }
      const ret = Number(json.ret ?? base.ret ?? 0)
      const errcode = Number(json.errcode ?? base.errcode ?? 0)
      const record = { time, method, path: endpoint, status: response.status, duration: Date.now() - time, request, response: clip(text) }
      if (ret !== 0 || errcode !== 0) {
        const message = `iLink API 错误: ret=${ret}, errcode=${errcode}, errmsg=${json.errmsg || base.errmsg || 'none'}`
        call(this.botId, { ...record, error: message })
        throw new IlinkError(message, response.status, ret, errcode)
      }
      call(this.botId, record)

      return json as T
    } catch (error) {
      /** 长轮询超时是正常控制流 不记 */
      const timeout = ['ECONNABORTED', 'ETIMEDOUT'].includes((error as { code?: string }).code || '')
      if (!(error instanceof IlinkError) && !(timeout && endpoint === 'ilink/bot/getupdates')) {
        call(this.botId, { time, method, path: endpoint, status: (error as { status?: number }).status ?? 0, duration: Date.now() - time, request, error: (error as Error).message })
      }
      throw error
    }
  }

  /** 获取登录二维码 */
  getQRCode (): Promise<QRCodeResponse> {
    return this.request('GET', 'ilink/bot/get_bot_qrcode', {
      params: { bot_type: this.cfg.botType },
      timeout: 15000,
    })
  }

  /** 轮询二维码扫码状态 */
  pollQRStatus (qrcode: string): Promise<QRCodeStatus> {
    return this.request('GET', 'ilink/bot/get_qrcode_status', {
      params: { qrcode },
      timeout: this.cfg.apiTimeout,
    })
  }

  /** 长轮询获取消息 timeout 覆盖默认时长 */
  async getUpdates (syncBuf = '', timeout?: number): Promise<UpdatesResponse> {
    try {
      return await this.request('POST', 'ilink/bot/getupdates', {
        body: { base_info: this.baseInfo(), get_updates_buf: syncBuf },
        token: true,
        timeout: timeout ?? this.cfg.longPollTimeout,
      })
    } catch (error) {
      /** 长轮询超时属正常控制流 返回空响应供重试 */
      if (['ECONNABORTED', 'ETIMEDOUT'].includes((error as Error & { code?: string }).code || '')) {
        return { ret: 0, get_updates_buf: syncBuf }
      }
      throw error
    }
  }

  /** 通知服务端连接状态 */
  notify (start: boolean): Promise<unknown> {
    return this.request('POST', `ilink/bot/msg/notify${start ? 'start' : 'stop'}`, {
      body: { base_info: this.baseInfo() },
      token: true,
      timeout: 10000,
    })
  }

  /** 发送消息 */
  async sendMessage (toUserId: string, itemList: Array<object>, contextToken: string): Promise<SendMessageResponse> {
    const clientId = uuid()
    return this.request('POST', 'ilink/bot/sendmessage', {
      body: {
        base_info: this.baseInfo(),
        msg: {
          from_user_id: '',
          to_user_id: toUserId,
          client_id: clientId,
          message_type: 2,
          message_state: 2,
          context_token: contextToken,
          item_list: itemList,
        },
      },
      token: true,
    })
  }

  /** 获取媒体上传凭证 */
  private getUploadUrl (params: object): Promise<UploadUrlResponse> {
    return this.request('POST', 'ilink/bot/getuploadurl', { body: params, token: true })
  }

  /** 上传加密文件到 CDN 返回加密查询参数 */
  private async uploadToCdn (
    uploadParam: string | undefined,
    uploadFullUrl: string | undefined,
    fileKey: string,
    aesKeyHex: string,
    buffer: Buffer
  ): Promise<string> {
    if (!uploadFullUrl && !uploadParam) throw new Error('CDN 上传地址缺失')

    const url = uploadFullUrl ||
      `${this.cfg.cdnUrl}/upload?encrypted_query_param=${encodeURIComponent(uploadParam!)}&filekey=${encodeURIComponent(fileKey)}`

    const response = await http({
      url,
      method: 'post',
      data: new Uint8Array(aes.encrypt(buffer, Buffer.from(aesKeyHex, 'hex'))),
      headers: { 'Content-Type': 'application/octet-stream' },
      timeout: uploadTimeout(this.cfg.apiTimeout, buffer.length),
    }, 'CDN 上传失败')
    return String(response.headers?.['x-encrypted-param'] || '')
  }

  /** 从 CDN 下载并解密媒体文件 */
  async downloadMedia (encryptQueryParam: string, aesKey?: string): Promise<Buffer> {
    const response = await http({
      url: `${this.cfg.cdnUrl}/download?encrypted_query_param=${encodeURIComponent(encryptQueryParam)}`,
      method: 'get',
      timeout: this.cfg.apiTimeout,
      responseType: 'arraybuffer',
    }, 'CDN 下载失败')

    const encrypted = Buffer.from(response.data as ArrayBuffer)
    const key = decodeAesKey(aesKey)
    return key ? aes.decrypt(encrypted, key) : encrypted
  }

  /** 上传媒体文件 file 支持 base64://、http(s)://、本地路径、Buffer */
  async uploadMedia (
    file: string | Buffer,
    toUserId: string,
    kind: 'image' | 'video' | 'file',
    fileName = ''
  ): Promise<UploadResult> {
    const resolved = await resolveMedia(file, {
      timeoutMs: this.cfg.apiTimeout,
      maxBytes: Math.max(1, this.cfg.mediaMaxSizeMb) * 1024 * 1024,
      fileName,
    })

    const fileKey = uuid()
    const aesKeyHex = uuid()
    const rawSize = resolved.buffer.length
    const cipherSize = rawSize + (16 - (rawSize % 16) || 16)
    const mediaType = kind === 'image' ? 1 : kind === 'video' ? 2 : 3

    const uploadUrl = await this.getUploadUrl({
      filekey: fileKey,
      media_type: mediaType,
      to_user_id: toUserId,
      rawsize: rawSize,
      rawfilemd5: crypto.createHash('md5').update(resolved.buffer).digest('hex'),
      filesize: cipherSize,
      no_need_thumb: true,
      aeskey: aesKeyHex,
      base_info: this.baseInfo(),
    })

    const encryptQueryParam = await this.uploadToCdn(
      uploadUrl.upload_param,
      uploadUrl.upload_full_url,
      fileKey,
      aesKeyHex,
      resolved.buffer
    )

    return {
      media: {
        encrypt_query_param: encryptQueryParam,
        aes_key: Buffer.from(aesKeyHex).toString('base64'),
        encrypt_type: 1,
      },
      fileSize: cipherSize,
      rawSize,
      fileName: resolved.fileName,
    }
  }

  /** 获取"正在输入" ticket */
  getTypingTicket (userId: string, contextToken: string): Promise<{ typing_ticket: string }> {
    return this.request('POST', 'ilink/bot/getconfig', {
      body: { ilink_user_id: userId, context_token: contextToken, base_info: this.baseInfo() },
      token: true,
    })
  }

  /** 发送"正在输入"状态 */
  sendTypingState (userId: string, typingTicket: string, cancel = false): Promise<unknown> {
    return this.request('POST', 'ilink/bot/sendtyping', {
      body: {
        ilink_user_id: userId,
        typing_ticket: typingTicket,
        status: cancel ? 2 : 1,
        base_info: this.baseInfo(),
      },
      token: true,
    })
  }
}
