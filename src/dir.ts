import path from 'node:path'
import { URL, fileURLToPath } from 'node:url'
import { karinPathBase, requireFileSync } from 'node-karin'

/** 插件包绝对路径 */
const pluginDir = fileURLToPath(new URL('../', import.meta.url))
/** 插件包目录名称 */
const pluginName = path.basename(pluginDir)
/** package.json */
const pkg = requireFileSync(path.join(pluginDir, 'package.json'))

/** 插件目录信息 */
export const dir = {
  /** 插件版本 */
  get version () {
    return pkg.version
  },
  /** 插件名称 */
  get name () {
    return pkg.name
  },
  /** 插件资源目录 */
  get resourceDir () {
    return path.join(pluginDir, 'resources')
  },
  /** 插件默认配置目录 */
  get defConfigDir () {
    return path.join(pluginDir, 'config')
  },
  /** 在`@karinjs`中的绝对路径 */
  get karinPath () {
    return path.join(karinPathBase, pluginName)
  },
  /** 插件配置目录 */
  get ConfigDir () {
    return path.join(this.karinPath, 'config')
  },
}
