import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Accordion, AlertDialog, Avatar, Badge, Button, Card, Description, Input, Label, ListBox, Modal, ScrollShadow, Skeleton, Spinner, Surface, Switch, TextField, Toast, toast, Tooltip, Typography, useDisclosureGroupNavigation } from '@heroui/react'
import { ArrowLeft, ArrowsRotateLeft, ArrowsRotateRight, ChevronDown, ChevronUp, CircleCheck, CircleXmark, Clock, FloppyDisk, Gear, ListUl, Persons, Plus, Xmark } from '@gravity-ui/icons'
import { AnimatePresence, motion, MotionConfig } from 'framer-motion'
import { api } from './api'

interface Account {
  botId: string
  accountId: string
  userId: string
  nickname: string
  baseUrl?: string
  isDisable: boolean
  online: boolean
  /** 以下 bot 级配置留空表示沿用通用配置 */
  botAvatar?: string
  userAvatar?: string
  downloadFile?: boolean
  mediaMaxSizeMb?: number
  typingKeepalive?: number
  typingTicketTtl?: number
  typingTtl?: number
}

interface Session {
  id: string
  image: string
  status: 'waiting' | 'scanned' | 'done' | 'failed'
  message: string
  account?: Account
}

interface Login {
  seq?: string
  session?: Session
  error?: string
}

interface ApiCall {
  time: number
  method: string
  path: string
  status: number
  duration: number
  request: string
  response?: string
  error?: string
}

type FieldValue = string | boolean

const initial = (account: Account) => (account.nickname || account.botId || '?').slice(0, 1)

const statusOf = (account: Account) => {
  if (account.isDisable) return { text: '已禁用', color: 'default' as const, dot: 'bg-default' }
  if (account.online) return { text: '在线', color: 'success' as const, dot: 'bg-success' }
  return { text: '离线', color: 'warning' as const, dot: 'bg-warning' }
}

/** 表单值统一成字符串或布尔 提交时后端再转数字校验 */
function toForm (settings: Record<string, unknown>): Record<string, FieldValue> {
  return Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, typeof value === 'boolean' ? value : String(value)]))
}

type View = 'accounts' | 'settings' | 'calls'

/** 侧边栏导航 */
const NAV: { id: View, label: string, icon: typeof Persons }[] = [
  { id: 'accounts', label: '账号', icon: Persons },
  { id: 'settings', label: '配置', icon: Gear },
  { id: 'calls', label: '接口', icon: ListUl },
]

/** 页面标题与说明 */
const TITLES: Record<View, { title: string, desc: string }> = {
  accounts: { title: '账号', desc: '管理微信Claw账号，扫码添加后自动连接' },
  settings: { title: '配置', desc: '修改后点击保存立即生效' },
  calls: { title: '接口调用', desc: '每个账号的 ilink 接口调用记录' },
}

/** 状态码对应圆点颜色 */
const statusDot = (status: number) => !status || status >= 500 ? 'bg-danger' : status >= 400 ? 'bg-warning' : 'bg-success'

const timeText = (time: number) => new Date(time).toLocaleTimeString('zh-CN', { hour12: false })

/** 上次停留的页面与账号 刷新后恢复 */
const LOCATION_KEY = 'wxoc:location'
/** 当天首次打开欢迎提示的标记 */
const HELLO_KEY = 'wxoc:hello'
const savedLocation = (): { view?: View, botId?: string, callBot?: string } => {
  try {
    const saved = JSON.parse(localStorage.getItem(LOCATION_KEY) || '{}')
    return {
      view: saved.view in TITLES ? saved.view : undefined,
      botId: typeof saved.botId === 'string' ? saved.botId : undefined,
      callBot: typeof saved.callBot === 'string' ? saved.callBot : undefined,
    }
  } catch {
    return {}
  }
}

function TextRow ({ label, value, onChange, type = 'text' }: {
  label: string
  value: string
  onChange: (value: string) => void
  type?: 'text' | 'number'
}) {
  return (
    <TextField className="w-full" type={type} value={value} onChange={onChange}>
      <Label>{label}</Label>
      <Input className="w-full" />
    </TextField>
  )
}

function SwitchRow ({ label, value, onChange }: {
  label: string
  value: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <Switch isSelected={value} onChange={onChange}>
      <Switch.Content>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
        <Label>{label}</Label>
      </Switch.Content>
    </Switch>
  )
}

export default function App () {
  const [accounts, setAccounts] = useState<Account[]>([])
  const [form, setForm] = useState<Record<string, FieldValue>>({})
  const [login, setLogin] = useState<Login | null>(null)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [saving, setSaving] = useState(false)
  const [view, setView] = useState<View>(() => savedLocation().view ?? 'accounts')
  const [selectedId, setSelectedId] = useState<string | null>(() => savedLocation().botId ?? null)
  const [botForm, setBotForm] = useState<Record<string, FieldValue>>({})
  const [removeOpen, setRemoveOpen] = useState(false)
  const [loading, setLoading] = useState(true)
  const [unauthorized, setUnauthorized] = useState(false)
  const [calls, setCalls] = useState<ApiCall[] | null>(null)
  const [callBot, setCallBot] = useState<string | null>(() => savedLocation().callBot ?? null)
  const [selectedApi, setSelectedApi] = useState<string | null>(null)
  const [footerStuck, setFooterStuck] = useState(false)
  const [expanded, setExpanded] = useState<Set<string | number>>(new Set(['basic']))
  const detailRef = useRef<HTMLDivElement>(null)
  const { isNextDisabled, isPrevDisabled, onNext, onPrevious } = useDisclosureGroupNavigation({ expandedKeys: expanded, itemIds: ['basic', 'timeout', 'update'], onExpandedChange: setExpanded })

  /** 操作栏吸底悬浮时显示收起按钮 */
  useEffect(() => {
    const el = detailRef.current
    if (!el) return
    const onScroll = () => setFooterStuck(el.scrollTop + el.clientHeight < el.scrollHeight - 16)
    onScroll()
    el.addEventListener('scroll', onScroll)
    return () => el.removeEventListener('scroll', onScroll)
  }, [view, selectedId, loading])

  /** 记住当前页面与选中账号 */
  useEffect(() => {
    localStorage.setItem(LOCATION_KEY, JSON.stringify({ view, botId: selectedId, callBot }))
  }, [view, selectedId, callBot])

  /** HeroUI 轻提示 自动消失 */
  const notify = useCallback((text: string, error = false) => {
    if (error) toast.danger(text)
    else toast.success(text)
  }, [])

  /** 未登录 karin 时切整页引导 其它错误只弹提示 */
  const fail = useCallback((error: Error) => {
    if (error.message.startsWith('未登录 Karin')) setUnauthorized(true)
    else notify(error.message, true)
  }, [notify])

  const refresh = useCallback(async () => {
    const data = await api<{ accounts: Account[], settings: Record<string, unknown> }>('/state')
    setAccounts(data.accounts)
    setForm(toForm(data.settings))
    return data.accounts
  }, [])

  const refreshCalls = useCallback(async (botId: string) => {
    setCalls(await api<ApiCall[]>(`/calls/${botId}`))
  }, [])

  /** 接口页选中的账号 未选时显示账号列表 */
  const callAccount = accounts.find(item => item.botId === callBot)
  const callBotId = callAccount?.botId ?? ''

  /** 切到接口页或换账号时拉取调用记录 */
  useEffect(() => {
    if (view !== 'calls' || !callBotId) return
    setCalls(null)
    setSelectedApi(null)
    refreshCalls(callBotId).catch(fail)
  }, [view, callBotId, refreshCalls, fail])

  /** 按接口分组 最近调用的排前面 */
  const groups = useMemo(() => {
    const map = new Map<string, { key: string, method: string, path: string, records: ApiCall[] }>()
    for (const item of calls ?? []) {
      const key = `${item.method} ${item.path}`
      const group = map.get(key) ?? { key, method: item.method, path: item.path, records: [] }
      group.records.push(item)
      map.set(key, group)
    }
    return [...map.values()].sort((a, b) => b.records[0].time - a.records[0].time)
  }, [calls])

  const active = groups.find(group => group.key === selectedApi)

  /** 启停与改配置的重连是异步的 轮询到该账号上线或超时 只展示后端真实状态 */
  // shortcut: 最多等 5 秒，重连更慢时会先显示离线，需改为后端回报连接结果
  const settle = async (botId: string) => {
    for (let i = 0; i < 10; i++) {
      const list = await refresh()
      const account = list.find(item => item.botId === botId)
      if (!account || account.isDisable || account.online) return
      await new Promise(resolve => window.setTimeout(resolve, 500))
    }
  }

  const run = useCallback(async (task: () => Promise<unknown>) => {
    try {
      await task()
      await refresh()
    } catch (error) {
      fail(error as Error)
    }
  }, [fail, refresh])

  useEffect(() => {
    refresh().catch(fail).finally(() => setLoading(false))
  }, [fail, refresh])

  /** 当天首次打开弹一次欢迎提示 */
  useEffect(() => {
    if (loading || unauthorized) return
    const day = new Date().toDateString()
    if (localStorage.getItem(HELLO_KEY) === day) return
    localStorage.setItem(HELLO_KEY, day)
    toast('欢迎回来', { description: `共 ${accounts.length} 个账号`, timeout: 3000 })
  }, [loading, unauthorized, accounts.length])

  /** WebUI 切换主题时同步 iframe 内主题 */
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const theme = event.data?.appliedTheme
      if (event.data?.type !== 'karin-theme-change' || (theme !== 'dark' && theme !== 'light')) return
      document.documentElement.className = theme
      document.documentElement.dataset.theme = theme
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  /** 轮询扫码结果 */
  useEffect(() => {
    const session = login?.session
    if (!session || session.status === 'done' || session.status === 'failed') return
    const timer = window.setInterval(async () => {
      try {
        const next = await api<Session>('/login/' + session.id)
        setLogin(prev => prev ? { ...prev, session: next, error: undefined } : prev)
      } catch (error) {
        window.clearInterval(timer)
        setLogin(prev => prev ? { seq: prev.seq, error: (error as Error).message } : prev)
      }
    }, 1000)
    return () => window.clearInterval(timer)
  }, [login?.session?.id, login?.session?.status])

  /** 扫码成功 展示状态并倒计时 3 秒后自动关闭 */
  useEffect(() => {
    if (login?.session?.status !== 'done') return
    let left = 3
    setCountdown(left)
    refresh().catch(fail)
    notify('登录成功')
    const timer = window.setInterval(() => {
      left -= 1
      setCountdown(left)
      if (left <= 0) setLogin(null)
    }, 1000)
    return () => window.clearInterval(timer)
  }, [login?.session?.status, notify, refresh, fail])

  const openLogin = useCallback(async (seq?: string) => {
    setCountdown(null)
    setLogin({ seq })
    try {
      const session = await api<Session>('/login', seq ? { seq } : {})
      setLogin({ seq, session })
    } catch (error) {
      setLogin({ seq, error: (error as Error).message })
    }
  }, [])

  const save = async () => {
    setSaving(true)
    try {
      await api('/settings', form)
      await refresh()
      notify('保存成功')
    } catch (error) {
      fail(error as Error)
    } finally {
      setSaving(false)
    }
  }

  const botAvatar = typeof form.botAvatar === 'string' && form.botAvatar.trim() ? form.botAvatar.trim() : ''

  const text = (value?: number) => value === undefined ? '' : String(value)

  const selected = accounts.find(item => item.botId === selectedId) ?? null

  /** 切换账号或刷新后重置 bot 配置表单 */
  useEffect(() => {
    setBotForm({
      botAvatar: selected?.botAvatar ?? '',
      userAvatar: selected?.userAvatar ?? '',
      downloadFile: selected?.downloadFile ?? true,
      mediaMaxSizeMb: text(selected?.mediaMaxSizeMb),
      typingKeepalive: text(selected?.typingKeepalive),
      typingTicketTtl: text(selected?.typingTicketTtl),
      typingTtl: text(selected?.typingTtl),
    })
  }, [selected])

  const saveBotConfig = async () => {
    if (!selected) return
    try {
      await api('/account/settings', { botId: selected.botId, ...botForm })
      await settle(selected.botId)
      notify('保存成功')
    } catch (error) {
      fail(error as Error)
    }
  }

  if (unauthorized) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Surface variant="secondary" className="flex w-full max-w-sm flex-col items-center gap-3 rounded-2xl p-8 text-center shadow-2xl shadow-black/10">
          <CircleXmark className="size-10 text-danger" />
          <Typography type="h5">未登录 Karin</Typography>
          <Typography color="muted" type="body-sm">插件接口沿用 Karin 的登录态，请先登录 Karin WebUI，登录后回到本页点刷新重试</Typography>
          <div className="mt-2 flex gap-2">
            <Button onPress={() => { location.href = '/web/login' }}>去登录 Karin</Button>
            <Button variant="secondary" onPress={() => location.reload()}>刷新重试</Button>
          </div>
        </Surface>
      </div>
    )
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="flex h-full min-h-0">
        <div className="relative flex h-full shrink-0 items-center border-r border-separator px-2 md:px-4">
          {view === 'accounts' && selected && (
            <Button isIconOnly size="lg" variant="ghost" aria-label="返回" className="absolute top-3 left-1/2 -translate-x-1/2 md:hidden" onPress={() => setSelectedId(null)}>
              <ArrowLeft className="size-5" />
            </Button>
          )}
          <Surface variant="secondary" className="flex flex-col gap-1 rounded-3xl p-1.5 shadow-lg shadow-black/10 backdrop-blur">
            {NAV.map(({ id, label, icon: Icon }) => (
              <Tooltip key={id} delay={0}>
                <Button
                  isIconOnly
                  size="lg"
                  variant="ghost"
                  aria-label={label}
                  onPress={() => setView(id)}
                >
                  {view === id && <motion.span layoutId="nav-active" className="absolute inset-0 rounded-3xl bg-accent/30" transition={{ type: 'spring', stiffness: 500, damping: 40 }} />}
                  <Icon className="relative size-5" />
                </Button>
                <Tooltip.Content placement="right">{label}</Tooltip.Content>
              </Tooltip>
            ))}
          </Surface>
        </div>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex flex-wrap items-center gap-3 border-b border-separator px-4 py-3 md:px-6 md:py-4">
            <div className="min-w-0 flex-1">
              <AnimatePresence initial={false} mode="wait">
                <motion.div
                  key={view === 'accounts' && selected ? selected.botId : view === 'calls' && callAccount ? `calls-${callAccount.botId}` : view}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.15, ease: 'easeOut' }}
                >
                  {view === 'accounts' && selected
                    ? (
                      <>
                        <div className="flex flex-wrap items-center gap-x-2">
                          <Typography className="font-semibold" type="h5">{selected.nickname || selected.botId}</Typography>
                          <span className={`size-2 rounded-full ${statusOf(selected).dot}`} />
                          <Typography color="muted" type="body-sm">{statusOf(selected).text}</Typography>
                        </div>
                        <Typography className="break-all" color="muted" type="body-sm">{selected.accountId || '-'}</Typography>
                      </>
                    )
                    : view === 'calls' && callAccount
                      ? (
                        <>
                          <div className="flex flex-wrap items-center gap-x-2">
                            <Typography className="font-semibold" type="h5">{callAccount.nickname || callAccount.botId}</Typography>
                            <span className={`size-2 rounded-full ${statusOf(callAccount).dot}`} />
                            <Typography color="muted" type="body-sm">{statusOf(callAccount).text}</Typography>
                          </div>
                          <Typography className="break-all" color="muted" type="body-sm">{callAccount.userId || callAccount.botId}</Typography>
                        </>
                      )
                      : (
                      <>
                        <Typography type="h4">{TITLES[view].title}</Typography>
                        <Typography color="muted" type="body-sm">{TITLES[view].desc}</Typography>
                      </>
                    )}
                </motion.div>
              </AnimatePresence>
            </div>
            <Button variant="secondary" onPress={() => { (view === 'calls' && callBotId ? refreshCalls(callBotId) : refresh()).catch(fail) }}>
              <ArrowsRotateRight />刷新
            </Button>
            {view === 'settings' && <Button isDisabled={saving} onPress={save}><FloppyDisk />保存</Button>}
          </header>

          <main className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <AnimatePresence initial={false} mode="wait">
              <motion.div
                key={view}
                className="flex min-h-0 flex-1 flex-col gap-4 p-4 md:gap-6 md:p-6"
                initial={{ opacity: 0, x: 16 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -16 }}
                transition={{ duration: 0.2, ease: 'easeOut' }}
              >
                {view === 'accounts' && (
                  <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row md:gap-6">
                    <div className={`${selected ? 'hidden md:flex' : 'flex'} min-h-0 w-full flex-1 shrink-0 flex-col gap-2 rounded-2xl border border-separator bg-surface/80 p-3 md:w-72 md:flex-none`}>
                      <div className="flex items-center justify-between px-2">
                        <Typography color="muted" type="body-sm">账号</Typography>
                        <Typography color="muted" type="body-sm">{accounts.length}</Typography>
                      </div>
                      <Button variant="secondary" className="w-full" onPress={() => openLogin()}><Plus />添加账号</Button>
                      {loading
                        ? (
                          <div className="flex flex-col gap-2">
                            {[0, 1, 2].map(i => (
                              <div key={i} className="flex items-center gap-3 px-2 py-1.5">
                                <Skeleton className="size-10 shrink-0 rounded-full" />
                                <div className="flex flex-1 flex-col gap-1.5">
                                  <Skeleton className="h-3.5 w-24 rounded" />
                                  <Skeleton className="h-3 w-32 rounded" />
                                </div>
                              </div>
                            ))}
                          </div>
                        )
                        : (
                          <ListBox
                            aria-label="账号列表"
                            className="min-h-0 flex-1 overflow-auto"
                            selectedKeys={selected ? [selected.botId] : []}
                            selectionMode="single"
                            onSelectionChange={keys => {
                              const id = keys === 'all' ? undefined : [...keys][0]
                              setSelectedId(id ? String(id) : null)
                            }}
                          >
                            {accounts.map(item => (
                              <ListBox.Item key={item.botId} id={item.botId} textValue={item.nickname || item.botId}>
                                <Badge.Anchor>
                                  <Avatar>
                                    {(item.botAvatar || botAvatar) && <Avatar.Image src={item.botAvatar || botAvatar} alt={item.nickname || item.botId} />}
                                    <Avatar.Fallback>{initial(item)}</Avatar.Fallback>
                                  </Avatar>
                                  <Badge color={statusOf(item).color} placement="bottom-right" size="sm" />
                                </Badge.Anchor>
                                <div className="flex min-w-0 flex-1 flex-col">
                                  <Label>{item.nickname || item.botId}</Label>
                                  <Description>{item.userId || item.botId}</Description>
                                </div>
                              </ListBox.Item>
                            ))}
                          </ListBox>
                        )}
                      {!loading && accounts.length === 0 && <p className="p-2 text-sm text-muted">暂无账号，点击上方「添加账号」扫码登录</p>}
                    </div>

                    <ScrollShadow ref={detailRef} className={`${selected ? 'flex' : 'hidden md:flex'} min-w-0 flex-1 flex-col`}>
                      {loading
                        ? (
                          <div className="grid grid-cols-12 gap-4">
                            <Skeleton className="col-span-12 h-44 rounded-2xl lg:col-span-6" />
                            <Skeleton className="col-span-12 h-44 rounded-2xl lg:col-span-6" />
                            <Skeleton className="col-span-12 h-36 rounded-2xl" />
                          </div>
                        )
                        : (
                          <AnimatePresence initial={false} mode="wait">
                            {selected
                              ? (
                                <motion.div
                                  key={selected.botId}
                                  className="grid grid-cols-12 gap-4"
                                  initial={{ opacity: 0, y: 12 }}
                                  animate={{ opacity: 1, y: 0 }}
                                  exit={{ opacity: 0, y: -12 }}
                                  transition={{ duration: 0.2, ease: 'easeOut' }}
                                >
                                  <Card className="col-span-12 lg:col-span-6">
                                    <Card.Header className="gap-3">
                                      <Persons className="size-5 shrink-0 text-muted" />
                                      <div className="flex flex-col gap-1">
                                        <Card.Title>头像</Card.Title>
                                        <Card.Description>留空沿用通用配置</Card.Description>
                                      </div>
                                    </Card.Header>
                                    <Card.Content className="grid gap-4">
                                      <TextRow label="Bot 头像地址" value={String(botForm.botAvatar ?? '')} onChange={value => setBotForm({ ...botForm, botAvatar: value })} />
                                      <TextRow label="用户头像地址" value={String(botForm.userAvatar ?? '')} onChange={value => setBotForm({ ...botForm, userAvatar: value })} />
                                    </Card.Content>
                                  </Card>
                                  <Card className="col-span-12 lg:col-span-6">
                                    <Card.Header className="gap-3">
                                      <Gear className="size-5 shrink-0 text-muted" />
                                      <div className="flex flex-col gap-1">
                                        <Card.Title>消息与媒体</Card.Title>
                                        <Card.Description>文件接收与出站媒体限制</Card.Description>
                                      </div>
                                    </Card.Header>
                                    <Card.Content className="grid gap-4">
                                      <TextRow label="出站媒体大小上限 (MB)" type="number" value={String(botForm.mediaMaxSizeMb ?? '')} onChange={value => setBotForm({ ...botForm, mediaMaxSizeMb: value })} />
                                      <SwitchRow label="接收文件自动下载" value={Boolean(botForm.downloadFile)} onChange={value => setBotForm({ ...botForm, downloadFile: value })} />
                                    </Card.Content>
                                  </Card>
                                  <Card className="col-span-12">
                                    <Card.Header className="gap-3">
                                      <Clock className="size-5 shrink-0 text-muted" />
                                      <div className="flex flex-col gap-1">
                                        <Card.Title>正在输入</Card.Title>
                                        <Card.Description>输入状态心跳与超时</Card.Description>
                                      </div>
                                    </Card.Header>
                                    <Card.Content className="grid gap-4 sm:grid-cols-3">
                                      <TextRow label="正在输入心跳间隔 (ms)" type="number" value={String(botForm.typingKeepalive ?? '')} onChange={value => setBotForm({ ...botForm, typingKeepalive: value })} />
                                      <TextRow label="正在输入 Ticket 有效期 (ms)" type="number" value={String(botForm.typingTicketTtl ?? '')} onChange={value => setBotForm({ ...botForm, typingTicketTtl: value })} />
                                      <TextRow label="正在输入最长持续时间 (ms)" type="number" value={String(botForm.typingTtl ?? '')} onChange={value => setBotForm({ ...botForm, typingTtl: value })} />
                                    </Card.Content>
                                  </Card>
                                  <Card className="sticky bottom-0 z-10 col-span-12">
                                    <Card.Footer className="flex flex-wrap items-center justify-between gap-3">
                                      <Typography color="muted" type="body-sm">留空的字段沿用通用配置，保存后该账号自动重连生效</Typography>
                                      <div className="flex flex-wrap gap-2">
                                        <Button onPress={saveBotConfig}><FloppyDisk />保存</Button>
                                        <Button
                                          variant="secondary"
                                          onPress={() => run(async () => {
                                            await api('/account/toggle', { botId: selected.botId, isDisable: !selected.isDisable })
                                            await settle(selected.botId)
                                          })}
                                        >
                                          {selected.isDisable ? '启用' : '禁用'}
                                        </Button>
                                        <Button variant="secondary" onPress={() => openLogin(selected.botId)}>重新扫码</Button>
                                        <Button variant="danger-soft" onPress={() => setRemoveOpen(true)}>删除</Button>
                                        <AnimatePresence>
                                          {footerStuck && (
                                            <motion.div
                                              initial={{ opacity: 0, scale: 0.8 }}
                                              animate={{ opacity: 1, scale: 1 }}
                                              exit={{ opacity: 0, scale: 0.8 }}
                                              transition={{ duration: 0.15 }}
                                            >
                                              <Button
                                                isIconOnly
                                                variant="ghost"
                                                aria-label="回到原位"
                                                onPress={() => detailRef.current?.scrollTo({ top: detailRef.current.scrollHeight, behavior: 'smooth' })}
                                              >
                                                <Xmark />
                                              </Button>
                                            </motion.div>
                                          )}
                                        </AnimatePresence>
                                      </div>
                                    </Card.Footer>
                                  </Card>
                                </motion.div>
                              )
                              : (
                                <motion.div
                                  key="empty"
                                  className="h-full"
                                  initial={{ opacity: 0, y: 12 }}
                                  animate={{ opacity: 1, y: 0 }}
                                  exit={{ opacity: 0, y: -12 }}
                                  transition={{ duration: 0.2, ease: 'easeOut' }}
                                >
                                  <Surface className="relative flex h-full min-h-72 flex-col items-center justify-center gap-2 overflow-hidden rounded-2xl border border-dashed border-separator shadow-lg shadow-black/10 backdrop-blur-xl" variant="default">
                                    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-16 bg-linear-to-b from-neutral-500/8 to-transparent dark:from-neutral-400/10" />
                                    <Persons className="size-8" />
                                    <Typography color="muted" type="body-sm">选择左侧账号查看配置</Typography>
                                  </Surface>
                                </motion.div>
                              )}
                          </AnimatePresence>
                        )}
                    </ScrollShadow>
                  </div>
                )}

                {view === 'settings' && (
                  <ScrollShadow className="min-h-0 flex-1">
                    <div className="mx-auto w-full max-w-4xl">
                      {loading
                        ? (
                          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                            {Array.from({ length: 6 }, (_, i) => (
                              <div key={i} className="flex flex-col gap-2">
                                <Skeleton className="h-3.5 w-20 rounded" />
                                <Skeleton className="h-9 w-full rounded-xl" />
                              </div>
                            ))}
                          </div>
                        )
                        : (
                          <>
                            <div className="flex items-center justify-end gap-2 pb-3">
                              <Button isIconOnly size="sm" variant="secondary" aria-label="上一项" isDisabled={isPrevDisabled} onPress={onPrevious}><ChevronUp className="size-4" /></Button>
                              <Button isIconOnly size="sm" variant="secondary" aria-label="下一项" isDisabled={isNextDisabled} onPress={onNext}><ChevronDown className="size-4" /></Button>
                            </div>
                            <Accordion variant="surface" allowsMultipleExpanded expandedKeys={expanded} onExpandedChange={setExpanded}>
                              <Accordion.Item id="basic">
                                <Accordion.Heading>
                                  <Accordion.Trigger>
                                    <Gear className="me-3 size-4 shrink-0 text-muted" />
                                    基础配置
                                    <Accordion.Indicator><ChevronDown /></Accordion.Indicator>
                                  </Accordion.Trigger>
                                </Accordion.Heading>
                                <Accordion.Panel>
                                  <Accordion.Body className="grid gap-4 text-foreground sm:grid-cols-2 xl:grid-cols-3">
                                    <TextRow label="API 地址" value={String(form.baseUrl ?? '')} onChange={value => setForm({ ...form, baseUrl: value })} />
                                    <TextRow label="CDN 地址" value={String(form.cdnUrl ?? '')} onChange={value => setForm({ ...form, cdnUrl: value })} />
                                    <TextRow label="机器人类型" value={String(form.botType ?? '')} onChange={value => setForm({ ...form, botType: value })} />
                                  </Accordion.Body>
                                </Accordion.Panel>
                              </Accordion.Item>
                              <Accordion.Item id="timeout">
                                <Accordion.Heading>
                                  <Accordion.Trigger>
                                    <Clock className="me-3 size-4 shrink-0 text-muted" />
                                    网络与超时
                                    <Accordion.Indicator><ChevronDown /></Accordion.Indicator>
                                  </Accordion.Trigger>
                                </Accordion.Heading>
                                <Accordion.Panel>
                                  <Accordion.Body className="grid gap-4 text-foreground sm:grid-cols-2 xl:grid-cols-3">
                                    <TextRow label="API 超时 (ms)" type="number" value={String(form.apiTimeout ?? '')} onChange={value => setForm({ ...form, apiTimeout: value })} />
                                    <TextRow label="长轮询超时 (ms)" type="number" value={String(form.longPollTimeout ?? '')} onChange={value => setForm({ ...form, longPollTimeout: value })} />
                                    <TextRow label="二维码轮询间隔 (ms)" type="number" value={String(form.qrPollInterval ?? '')} onChange={value => setForm({ ...form, qrPollInterval: value })} />
                                  </Accordion.Body>
                                </Accordion.Panel>
                              </Accordion.Item>
                              <Accordion.Item id="update">
                                <Accordion.Heading>
                                  <Accordion.Trigger>
                                    <ArrowsRotateLeft className="me-3 size-4 shrink-0 text-muted" />
                                    自动更新与调试
                                    <Accordion.Indicator><ChevronDown /></Accordion.Indicator>
                                  </Accordion.Trigger>
                                </Accordion.Heading>
                                <Accordion.Panel>
                                  <Accordion.Body className="grid gap-4 text-foreground sm:grid-cols-2 xl:grid-cols-3">
                                    <TextRow label="自动更新 Cron 表达式" value={String(form.updateCron ?? '')} onChange={value => setForm({ ...form, updateCron: value })} />
                                    <SwitchRow label="自动更新" value={Boolean(form.autoUpdate)} onChange={value => setForm({ ...form, autoUpdate: value })} />
                                    <SwitchRow label="调试模式" value={Boolean(form.debug)} onChange={value => setForm({ ...form, debug: value })} />
                                  </Accordion.Body>
                                </Accordion.Panel>
                              </Accordion.Item>
                            </Accordion>
                          </>
                        )}
                    </div>
                  </ScrollShadow>
                )}

                {view === 'calls' && (
                  <div className="flex min-h-0 flex-1 flex-col gap-4 md:flex-row md:gap-6">
                    <div className="flex min-h-0 w-full flex-1 flex-col rounded-2xl border border-separator bg-surface/80 p-3 md:w-72 md:flex-none">
                      <AnimatePresence initial={false} mode="wait">
                        <motion.div
                          key={callBotId ? 'apis' : 'accounts'}
                          className="flex min-h-0 flex-1 flex-col gap-2"
                          initial={{ opacity: 0, x: 12 }}
                          animate={{ opacity: 1, x: 0 }}
                          exit={{ opacity: 0, x: -12 }}
                          transition={{ duration: 0.15, ease: 'easeOut' }}
                        >
                          {callBotId
                            ? (
                              <>
                                <div className="flex items-center gap-1 px-2">
                                  <Button isIconOnly size="sm" variant="ghost" aria-label="返回账号列表" onPress={() => { setCallBot(null); setSelectedApi(null) }}>
                                    <ArrowLeft className="size-4" />
                                  </Button>
                                  <Typography color="muted" type="body-sm">接口</Typography>
                                  <Typography className="ml-auto" color="muted" type="body-sm">{groups.length}</Typography>
                                </div>
                                {calls === null
                                  ? [0, 1, 2].map(i => (
                                    <div key={i} className="flex flex-col gap-1.5 px-2 py-1.5">
                                      <Skeleton className="h-3.5 w-32 rounded" />
                                      <Skeleton className="h-3 w-20 rounded" />
                                    </div>
                                  ))
                                  : groups.length === 0
                                    ? <p className="px-2 text-sm text-muted">暂无调用</p>
                                    : (
                                      <ListBox
                                        aria-label="接口列表"
                                        className="min-h-0 flex-1 overflow-auto"
                                        selectedKeys={selectedApi ? [selectedApi] : []}
                                        selectionMode="single"
                                        onSelectionChange={keys => {
                                          const key = keys === 'all' ? undefined : [...keys][0]
                                          setSelectedApi(key ? String(key) : null)
                                        }}
                                      >
                                        {groups.map(group => (
                                          <ListBox.Item key={group.key} id={group.key} textValue={group.key}>
                                            <div className="flex min-w-0 flex-1 flex-col">
                                              <Label>{group.path}</Label>
                                              <Description>{group.method} · {group.records.length} 次 · {timeText(group.records[0].time)}</Description>
                                            </div>
                                          </ListBox.Item>
                                        ))}
                                      </ListBox>
                                    )}
                              </>
                            )
                            : (
                              <>
                                <div className="flex items-center justify-between px-2">
                                  <Typography color="muted" type="body-sm">账号</Typography>
                                  <Typography color="muted" type="body-sm">{accounts.length}</Typography>
                                </div>
                                {loading
                                  ? (
                                    <div className="flex flex-col gap-2">
                                      {[0, 1, 2].map(i => (
                                        <div key={i} className="flex items-center gap-3 px-2 py-1.5">
                                          <Skeleton className="size-10 shrink-0 rounded-full" />
                                          <div className="flex flex-1 flex-col gap-1.5">
                                            <Skeleton className="h-3.5 w-24 rounded" />
                                            <Skeleton className="h-3 w-32 rounded" />
                                          </div>
                                        </div>
                                      ))}
                                    </div>
                                  )
                                  : accounts.length === 0
                                    ? <p className="px-2 text-sm text-muted">暂无账号</p>
                                    : (
                                      <ListBox
                                        aria-label="账号列表"
                                        className="min-h-0 flex-1 overflow-auto"
                                        selectionMode="single"
                                        onSelectionChange={keys => {
                                          const key = keys === 'all' ? undefined : [...keys][0]
                                          setCallBot(key ? String(key) : null)
                                        }}
                                      >
                                        {accounts.map(item => (
                                          <ListBox.Item key={item.botId} id={item.botId} textValue={item.nickname || item.botId}>
                                            <Badge.Anchor>
                                              <Avatar>
                                                {(item.botAvatar || botAvatar) && <Avatar.Image src={item.botAvatar || botAvatar} alt={item.nickname || item.botId} />}
                                                <Avatar.Fallback>{initial(item)}</Avatar.Fallback>
                                              </Avatar>
                                              <Badge color={statusOf(item).color} placement="bottom-right" size="sm" />
                                            </Badge.Anchor>
                                            <div className="flex min-w-0 flex-1 flex-col">
                                              <Label>{item.nickname || item.botId}</Label>
                                              <Description>{item.userId || item.botId}</Description>
                                            </div>
                                          </ListBox.Item>
                                        ))}
                                      </ListBox>
                                    )}
                              </>
                            )}
                        </motion.div>
                      </AnimatePresence>
                    </div>
                    <ScrollShadow className={`${callBotId ? 'flex flex-col' : 'hidden md:flex md:flex-col'} min-h-0 flex-1`}>
                      {active
                        ? (
                          <div className="flex flex-col gap-4 rounded-2xl border border-separator bg-surface/80 p-4">
                            <div className="flex flex-col gap-1">
                              <Typography type="h5">{active.path}</Typography>
                              <Typography color="muted" type="body-sm">{active.method} {active.path}</Typography>
                            </div>
                            <div className="grid gap-3 sm:grid-cols-3">
                              <div className="flex flex-col gap-1 rounded-xl border border-separator p-3">
                                <Typography color="muted" type="body-sm">调用次数</Typography>
                                <Typography type="h5">{active.records.length}</Typography>
                              </div>
                              <div className="flex flex-col gap-1 rounded-xl border border-separator p-3">
                                <Typography color="muted" type="body-sm">最近调用</Typography>
                                <Typography type="h5">{timeText(active.records[0].time)}</Typography>
                              </div>
                              <div className="flex flex-col gap-1 rounded-xl border border-separator p-3">
                                <Typography color="muted" type="body-sm">最近耗时</Typography>
                                <Typography type="h5">{active.records[0].duration} ms</Typography>
                              </div>
                            </div>
                            <div className="flex flex-col gap-2">
                              <Typography color="muted" type="body-sm">最新请求参数</Typography>
                              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-default/40 p-3 text-xs">{active.records[0].request || '无'}</pre>
                              <Typography color="muted" type="body-sm">最新返回</Typography>
                              <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-xl bg-default/40 p-3 text-xs">{active.records[0].response ?? active.records[0].error ?? '无'}</pre>
                            </div>
                            <div className="flex flex-col gap-1">
                              <Typography color="muted" type="body-sm">调用记录</Typography>
                              {active.records.map((item, index) => (
                                <div key={`${item.time}-${index}`} className="flex items-center gap-3 rounded-xl px-2 py-1.5 hover:bg-default/40">
                                  <span className={`size-2 shrink-0 rounded-full ${statusDot(item.status)}`} />
                                  <Typography className="shrink-0 tabular-nums" color="muted" type="body-sm">{timeText(item.time)}</Typography>
                                  <Typography className="w-10 shrink-0 tabular-nums" type="body-sm">{item.status}</Typography>
                                  <Typography className="shrink-0 tabular-nums" color="muted" type="body-sm">{item.duration} ms</Typography>
                                </div>
                              ))}
                            </div>
                          </div>
                        )
                        : (
                          <Surface className="flex h-full min-h-72 flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-separator" variant="default">
                            <ListUl className="size-8" />
                            <Typography color="muted" type="body-sm">{callBotId ? '选择左侧接口查看详情' : '选择左侧账号查看接口调用'}</Typography>
                          </Surface>
                        )}
                    </ScrollShadow>
                  </div>
                )}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>

        <Modal.Backdrop isOpen={login !== null} variant="blur" onOpenChange={open => { if (!open) setLogin(null) }}>
          <Modal.Container>
            <Modal.Dialog className="relative overflow-hidden bg-surface/90 shadow-2xl ring-1 ring-black/5 backdrop-blur-xl sm:max-w-[360px] dark:ring-white/10">
              <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-linear-to-b from-neutral-500/8 to-transparent dark:from-neutral-400/10" />
              <Modal.CloseTrigger />
              <Modal.Header className="relative">
                {login?.session?.status === 'done'
                  ? (
                    <Modal.Icon className="bg-success-soft text-success-soft-foreground">
                      <CircleCheck className="size-5" />
                    </Modal.Icon>
                  )
                  : login?.error || login?.session?.status === 'failed'
                    ? (
                      <Modal.Icon className="bg-danger-soft text-danger-soft-foreground">
                        <CircleXmark className="size-5" />
                      </Modal.Icon>
                    )
                    : login?.session?.status === 'scanned'
                      ? (
                        <Modal.Icon className="bg-warning-soft text-warning-soft-foreground">
                          <Clock className="size-5" />
                        </Modal.Icon>
                      )
                      : (
                        <Modal.Icon className="bg-warning-soft text-warning-soft-foreground">
                          <Spinner size="sm" color="warning" />
                        </Modal.Icon>
                      )}
                <Modal.Heading>{login?.seq ? '重新扫码登录' : '微信扫码登录'}</Modal.Heading>
                <p className="text-sm text-muted">{login?.error ?? login?.session?.message ?? '等待扫码中'}</p>
              </Modal.Header>
              <Modal.Body>
                <div className="flex flex-col items-center gap-3">
                  {login?.session?.image && login.session.status !== 'failed'
                    ? <img className="size-56 rounded-xl bg-white p-1" src={login.session.image} alt="登录二维码" />
                    : login?.error || login?.session?.status === 'failed'
                      ? <div className="flex size-56 items-center justify-center rounded-xl bg-default px-4 text-center text-sm text-muted">{login?.error ?? login?.session?.message ?? '二维码已过期，请重新登录'}</div>
                      : <Skeleton className="size-56 rounded-xl" />}
                  {countdown !== null && <p className="text-sm text-muted">{countdown} 秒后自动关闭</p>}
                </div>
              </Modal.Body>
              <Modal.Footer>
                {(login?.error || login?.session?.status === 'failed') && <Button variant="secondary" onPress={() => openLogin(login.seq)}>重新生成</Button>}
                {login?.session?.status === 'done' && <Button onPress={() => setLogin(null)}>完成登录</Button>}
              </Modal.Footer>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>

        <AlertDialog isOpen={removeOpen} onOpenChange={setRemoveOpen}>
          <AlertDialog.Backdrop variant="blur">
            <AlertDialog.Container>
              <AlertDialog.Dialog>
                <AlertDialog.Header>
                  <AlertDialog.Icon status="danger" />
                  <AlertDialog.Heading>删除账号</AlertDialog.Heading>
                </AlertDialog.Header>
                <AlertDialog.Body>
                  <p>确认删除账号 {selected?.nickname || selected?.botId}？该操作不可恢复。</p>
                </AlertDialog.Body>
                <AlertDialog.Footer>
                  <Button variant="secondary" onPress={() => setRemoveOpen(false)}>取消</Button>
                  <Button
                    variant="danger"
                    onPress={() => {
                      setRemoveOpen(false)
                      if (selected) void run(() => api('/account/remove', { botId: selected.botId }))
                    }}
                  >
                    删除
                  </Button>
                </AlertDialog.Footer>
              </AlertDialog.Dialog>
            </AlertDialog.Container>
          </AlertDialog.Backdrop>
        </AlertDialog>

        <Toast.Provider placement="bottom" />
      </div>
    </MotionConfig>
  )
}
