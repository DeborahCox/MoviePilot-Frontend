import { toValue, watch, type MaybeRefOrGetter } from 'vue'

const injectedHosts = new Set<string>()

/** 为图片域名提前建连；同一 host 只注入一次，非法/空值直接跳过。 */
export function useImageHostPreconnect(host: MaybeRefOrGetter<string | undefined>) {
  const inject = (raw?: string) => {
    const value = (raw || '').trim()
    if (!value || injectedHosts.has(value)) return
    // 只接受域名形态（允许带端口），拒绝把任意字符串塞进 href。
    if (!/^[a-zA-Z0-9.-]+(:\d+)?$/u.test(value)) return
    const href = `https://${value}`
    if (document.querySelector(`link[rel="preconnect"][href="${CSS.escape(href)}"]`)) {
      injectedHosts.add(value)
      return
    }
    const preconnect = document.createElement('link')
    preconnect.rel = 'preconnect'
    preconnect.href = href
    document.head.append(preconnect)
    injectedHosts.add(value)
  }

  watch(
    () => toValue(host),
    value => inject(value),
    { immediate: true },
  )
}
