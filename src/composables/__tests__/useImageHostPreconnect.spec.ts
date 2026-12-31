import { beforeEach, describe, expect, it, vi } from 'vitest'

/** 模块内的已注入集合要逐例重置，否则重复 host 的用例会被前一个用例污染。 */
async function loadPreconnectModule() {
  vi.resetModules()
  const vue = await import('vue')
  const { useImageHostPreconnect } = await import('@/composables/useImageHostPreconnect')

  return { nextTick: vue.nextTick, ref: vue.ref, useImageHostPreconnect }
}

function preconnectHrefs() {
  return Array.from(document.querySelectorAll('link[rel="preconnect"]')).map(link => link.getAttribute('href'))
}

describe('useImageHostPreconnect', () => {
  beforeEach(() => {
    document.head.innerHTML = ''
  })

  it('为 TMDB 默认图床注入一条无 crossorigin 的 preconnect', async () => {
    const { useImageHostPreconnect } = await loadPreconnectModule()

    useImageHostPreconnect(() => 'image.tmdb.org')

    const links = Array.from(document.querySelectorAll('link[rel="preconnect"]'))
    expect(links).toHaveLength(1)
    expect(links[0].getAttribute('href')).toBe('https://image.tmdb.org')
    // 页面图片走普通 <img> 与 CSS background-image，属非 CORS；加 crossorigin 会另开一条连接池。
    expect(links[0].hasAttribute('crossorigin')).toBe(false)
    expect(links[0].getAttribute('rel')).toBe('preconnect')
  })

  it('同一 host 重复声明（含首尾空白）只注入一次', async () => {
    const { useImageHostPreconnect } = await loadPreconnectModule()

    useImageHostPreconnect(() => 'image.tmdb.org')
    useImageHostPreconnect(() => 'image.tmdb.org')
    useImageHostPreconnect(() => '  image.tmdb.org  ')

    expect(preconnectHrefs()).toEqual(['https://image.tmdb.org'])
  })

  it.each(['', '   ', 'evil.com/x', 'javascript:alert(1)', 'https://image.tmdb.org', 'img.example.com?a=1'])(
    '拒绝非法或空域名 %j',
    async raw => {
      const { useImageHostPreconnect } = await loadPreconnectModule()

      useImageHostPreconnect(() => raw)

      expect(preconnectHrefs()).toEqual([])
    },
  )

  it('undefined 与未定义来源不注入，也不抛错', async () => {
    const { useImageHostPreconnect } = await loadPreconnectModule()

    expect(() => useImageHostPreconnect(() => undefined)).not.toThrow()
    expect(preconnectHrefs()).toEqual([])
  })

  it('头里已有同 href 的 preconnect 时不重复插入节点', async () => {
    const existing = document.createElement('link')
    existing.rel = 'preconnect'
    existing.href = 'https://image.tmdb.org'
    document.head.append(existing)

    const { useImageHostPreconnect } = await loadPreconnectModule()
    useImageHostPreconnect(() => 'image.tmdb.org')

    const links = Array.from(document.querySelectorAll('link[rel="preconnect"]'))
    expect(links).toHaveLength(1)
    expect(links[0]).toBe(existing)
  })

  it('自定义镜像域名切换后逐个建连，允许带端口', async () => {
    const { nextTick, ref, useImageHostPreconnect } = await loadPreconnectModule()
    const host = ref('image.tmdb.org')

    useImageHostPreconnect(host)
    host.value = 'tmdb.example.com:8443'
    await nextTick()

    expect(preconnectHrefs()).toEqual(['https://image.tmdb.org', 'https://tmdb.example.com:8443'])
  })
})
