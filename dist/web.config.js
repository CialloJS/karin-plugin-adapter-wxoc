import { dir } from "./dir.js";
import { defineConfig } from "node-karin";

// src/web.config.ts
/** WebUI 配置面板 自定义页面由 src/web.ts 提供 */
var web_config_default = defineConfig({
	/** 插件信息 */
	info: {
		id: "karin-plugin-adapter-wxoc",
		name: "微信Claw适配器",
		author: {
			name: "CialloJS",
			home: "https://github.com/CialloJS/karin-plugin-adapter-wxoc",
			avatar: "https://github.com/CialloJS.png"
		},
		icon: {
			name: "forum",
			size: 24,
			color: "#F44336"
		},
		version: dir.version,
		description: "Karin 微信Claw适配器 基于 ilink 协议"
	},
	/** 自定义配置页面 */
	page: {
		url: "/wxoc",
		title: "微信Claw适配器",
		description: "管理微信Claw账号与基础配置"
	}
});

export { web_config_default as default };