import fs from 'node:fs'
import path from 'node:path'
import { dir } from '@/dir'
import {
  copyConfigSync,
  requireFileSync,
} from 'node-karin'
import type { Account, Config } from '@/types'

const configFile = path.join(dir.ConfigDir, 'config.json')

/** 初始化配置文件 */
copyConfigSync(dir.defConfigDir, dir.ConfigDir, ['.json'])

/** 读取配置 force 绕过 requireFileSync 的 300s 缓存 */
export const config = (): Config => {
  const cfg = requireFileSync(configFile, { force: true })
  const def = requireFileSync(path.join(dir.defConfigDir, 'config.json'))
  return { ...def, ...cfg }
}

/** 保存配置 */
export const saveConfig = (cfg: Partial<Config>): void => {
  fs.writeFileSync(configFile, JSON.stringify({ ...config(), ...cfg }, null, 2))
}

/** 账号级配置覆盖通用默认值 */
export const botConfig = (account: Account): Config => {
  const cfg = config()
  if (account.botAvatar !== undefined) cfg.botAvatar = account.botAvatar
  if (account.userAvatar !== undefined) cfg.userAvatar = account.userAvatar
  if (account.downloadFile !== undefined) cfg.downloadFile = account.downloadFile
  if (account.mediaMaxSizeMb !== undefined) cfg.mediaMaxSizeMb = account.mediaMaxSizeMb
  if (account.typingKeepalive !== undefined) cfg.typingKeepalive = account.typingKeepalive
  if (account.typingTicketTtl !== undefined) cfg.typingTicketTtl = account.typingTicketTtl
  if (account.typingTtl !== undefined) cfg.typingTtl = account.typingTtl
  return cfg
}
