const API = '/api/v1/wxoc'

/** 与 karin WebUI 共用 localStorage 登录态 登录链接带 token 时写入后清掉参数 */
const urlToken = new URLSearchParams(location.search).get('token')
if (urlToken) {
  localStorage.setItem('accessToken', urlToken)
  history.replaceState(null, '', location.pathname)
}

const authHeaders = () => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${localStorage.getItem('accessToken') ?? ''}`,
  'x-user-id': localStorage.getItem('userId') ?? '',
})

/** 访问令牌过期时用 karin 的刷新接口续期 与 WebUI 共用 refreshToken */
const refreshAccessToken = async () => {
  const accessToken = localStorage.getItem('accessToken') ?? ''
  const refreshToken = localStorage.getItem('refreshToken') ?? ''
  if (!accessToken || !refreshToken) return false
  const res = await fetch('/api/v1/refresh', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accessToken, refreshToken }),
  })
  const json = await res.json().catch(() => ({})) as { code?: number, data?: { accessToken?: string } }
  if (json.code !== 200 || !json.data?.accessToken) return false
  localStorage.setItem('accessToken', json.data.accessToken)
  return true
}

/** 带 karin 鉴权头请求插件接口 token 由 WebUI 存在 localStorage */
export async function api<T> (path: string, body?: unknown): Promise<T> {
  const request = () => fetch(API + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: authHeaders(),
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  let res = await request()
  /** 401 未登录 / 419 令牌过期：续期后重试一次 失败说明 karin 未登录 */
  if ((res.status === 401 || res.status === 419) && await refreshAccessToken()) res = await request()
  if (res.status === 401 || res.status === 419) throw new Error('未登录 Karin，请先登录 Karin WebUI 后刷新本页')
  const json = await res.json().catch(() => ({ message: '请求失败' })) as { code?: number, data?: T, message?: string }
  if (json.code !== 200) throw new Error(json.message || '请求失败')
  return json.data as T
}
