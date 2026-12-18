/** 微信 ilink 协议类型定义 */

/** 媒体加密信息 */
export interface IlinkMedia {
  /** 加密查询参数 */
  encrypt_query_param: string
  /** AES 密钥 (base64) */
  aes_key: string
  /** 加密类型 */
  encrypt_type: number
}

/** 文本条目 */
interface TextItem {
  type: 1
  text_item: { text: string }
}

/** 图片条目 */
interface ImageItem {
  type: 2
  image_item: { media: IlinkMedia; mid_size: number }
}

/** 语音条目 */
interface VoiceItem {
  type: 3
  voice_item: { media?: IlinkMedia; text?: string }
}

/** 文件条目 */
interface FileItem {
  type: 4
  file_item: { media: IlinkMedia; file_name: string; len: string }
}

/** 视频条目 */
interface VideoItem {
  type: 5
  video_item: { media: IlinkMedia; video_size: number }
}

/** 工具调用条目 */
interface ToolCallItem {
  type: 11 | 12
  tool_call_start_item?: { tool_name?: string }
  tool_call_result_item?: { tool_name?: string }
}

/** 消息条目 */
export type IlinkItem = TextItem | ImageItem | VoiceItem | FileItem | VideoItem | ToolCallItem

/** 局部引用元数据 */
export interface PartialText {
  start: string
  end: string
  startindex: number
  endindex: number
  quotemd5: string
}

/** 引用消息 */
export interface RefMessage {
  message_item?: ItemWithRef
  message_id?: string
  msg_id?: string
  /** 新版客户端仅带 svr_id 用于缓存还原引用 */
  svr_id?: string
  client_id?: string
  from_user_id?: string
  from_user_name?: string
  partial_text?: PartialText
}

/** 带引用的消息条目 */
export type ItemWithRef = Partial<IlinkItem> & { ref_msg?: RefMessage }

/** 接收到的消息 */
export interface IlinkMessage {
  from_user_id: string
  from_user_name?: string
  message_id?: string
  msg_id?: string
  client_id?: string
  context_token?: string
  item_list?: ItemWithRef[]
}

/** 二维码响应 */
export interface QRCodeResponse {
  qrcode: string
  qrcode_img_content: string
}

/** 二维码扫码状态 */
export interface QRCodeStatus {
  /** 官方真实取值 长轮询仅在 confirmed/expired 时提前返回 scaned 实际不会下发 */
  status: 'wait' | 'scaned' | 'confirmed' | 'expired' | 'binded_redirect'
  ilink_user_id?: string
  ilink_bot_id?: string
  bot_token?: string
  nickname?: string
  baseurl?: string
}

/** 发送消息响应 */
export interface SendMessageResponse {
  msg?: { message_id?: string }
  message_id?: string
}

/** 下线回调 */
export type OfflineCallback = (botId: string, message: string) => Promise<void>

/** 微信Claw账号 */
export interface Account {
  /** 账号ID 9位数字 */
  botId: string
  /** 登录凭证 */
  token: string
  /** ilink 机器人ID */
  accountId: string
  /** ilink 用户ID */
  userId: string
  /** 昵称 */
  nickname: string
  /** 登录返回的 API 地址 优先于全局配置 */
  baseUrl?: string
  /** 是否已禁用 */
  isDisable?: boolean
  /** Bot 头像地址 留空用全局配置 */
  botAvatar?: string
  /** 用户头像地址 留空用全局配置 */
  userAvatar?: string
  /** 接收文件是否自动下载 留空用全局配置 */
  downloadFile?: boolean
  /** 出站媒体大小上限 (MB) 留空用全局配置 */
  mediaMaxSizeMb?: number
  /** 正在输入续期间隔 (ms) 留空用全局配置 */
  typingKeepalive?: number
  /** 正在输入 ticket 有效期 (ms) 留空用全局配置 */
  typingTicketTtl?: number
  /** 正在输入最长持续时间 (ms) 留空用全局配置 */
  typingTtl?: number
}

/** 网页扫码登录会话 */
export interface WebLoginSession {
  /** 会话ID */
  id: string
  /** 二维码图片 data url */
  image: string
  /** waiting 等待扫码 scanned 已扫码待确认 done 登录成功 failed 过期或失败 */
  status: 'waiting' | 'scanned' | 'done' | 'failed'
  /** 提示文本 */
  message: string
  /** 登录成功的账号 */
  account?: Account
}

/** 插件配置 通用部分 bot 级配置见 Account */
export interface Config {
  /** ilink API 地址 */
  baseUrl: string
  /** CDN 地址 */
  cdnUrl: string
  /** 机器人类型 */
  botType: string
  /** API 超时 (ms) */
  apiTimeout: number
  /** 长轮询超时 (ms) */
  longPollTimeout: number
  /** 二维码轮询间隔 (ms) */
  qrPollInterval: number
  /** 出站媒体大小上限 (MB) bot 级配置未设置时的默认值 */
  mediaMaxSizeMb: number
  /** 接收文件是否自动下载 bot 级配置未设置时的默认值 */
  downloadFile: boolean
  /** 正在输入续期间隔 (ms) bot 级配置未设置时的默认值 */
  typingKeepalive: number
  /** 正在输入 ticket 有效期 (ms) bot 级配置未设置时的默认值 */
  typingTicketTtl: number
  /** 正在输入最长持续时间 (ms) bot 级配置未设置时的默认值 */
  typingTtl: number
  /** 调试模式 */
  debug: boolean
  /** 自动更新开关 */
  autoUpdate: boolean
  /** 自动更新 cron 表达式 */
  updateCron: string
  /** Bot 头像地址 bot 级配置未设置时的默认值 */
  botAvatar: string
  /** 用户头像地址 bot 级配置未设置时的默认值 */
  userAvatar: string
  /** 已登录账号 */
  accounts: Account[]
}
