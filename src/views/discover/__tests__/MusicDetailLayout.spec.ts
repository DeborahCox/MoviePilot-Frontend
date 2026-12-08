import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cwd } from 'node:process'
import vuetify from '@/plugins/vuetify'
import MusicDetailLayout from '@/views/discover/MusicDetailLayout.vue'
import { screen } from '@testing-library/vue'
import { renderWithProviders } from '@tests/support/render'
import { clearContentBackdrop, contentBackdropKind, contentBackdropUrl } from '@/composables/useContentBackdrop'
import { defineComponent, h } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const VImgStub = defineComponent({
  name: 'VImg',
  props: {
    alt: String,
    src: String,
    position: String,
  },
  setup(props) {
    return () => h('img', { alt: props.alt || '', src: props.src, 'data-position': props.position })
  },
})

/** 让 useMediaQuery 在渲染时看到指定视口宽度。 */
function stubViewportWidth(width: number) {
  vi.spyOn(window, 'matchMedia').mockImplementation(query => ({
    addEventListener: vi.fn(),
    addListener: vi.fn(),
    dispatchEvent: vi.fn(),
    matches: query === '(min-width: 1280px)' ? width >= 1280 : query === '(min-width: 768px)' ? width >= 768 : false,
    media: query,
    onchange: null,
    removeEventListener: vi.fn(),
    removeListener: vi.fn(),
  }))
}

function renderLayout(props: { cover?: string; title?: string; attributes?: string[]; rounded?: boolean } = {}) {
  return renderWithProviders(MusicDetailLayout, {
    props: { cover: '/images/album-cover.jpg', title: 'PRIMA', ...props },
    global: { stubs: { VImg: VImgStub, VSkeletonLoader: true, VSheet: true, VIcon: true } },
  })
}

describe('MusicDetailLayout backdrop composition', () => {
  beforeEach(() => {
    // 满铺背景是模块级单例：每个用例前清空，避免上一个用例的注册串场。
    clearContentBackdrop()
  })

  it('hides both decorative backdrop layers from assistive technology in the glass theme', async () => {
    const previousTheme = vuetify.theme.global.name.value

    try {
      vuetify.theme.global.name.value = 'glass'
      const { container } = await renderLayout()

      expect(await screen.findByRole('heading', { name: 'PRIMA' })).toBeInTheDocument()
      expect(container.querySelectorAll('.vue-music-back[aria-hidden="true"]')).toHaveLength(2)
      expect(container.querySelector('.vue-music-back-image')).toHaveAttribute('aria-hidden', 'true')
      expect(container.querySelector('.vue-music-back-overlay')).toHaveAttribute('aria-hidden', 'true')
      expect(container.querySelector('.vue-music-back-image')).toHaveClass('h-64', 'md:h-72', 'xl:h-80')
      expect(container.querySelector('.vue-music-back-overlay')).toHaveClass('h-64', 'md:h-72', 'xl:h-80')
      expect(container.querySelector('.vue-music-back-image img')).toHaveClass('h-64', 'md:h-72', 'xl:h-80')
    } finally {
      vuetify.theme.global.name.value = previousTheme
    }
  })

  it('keeps the current cover as the decorative backdrop source', async () => {
    const { container } = await renderLayout({ cover: '/images/current-album.jpg', title: '当前专辑' })

    expect(await screen.findByRole('heading', { name: '当前专辑' })).toBeInTheDocument()
    expect(container.querySelector('.vue-music-back-image img')).toHaveAttribute('src', '/images/current-album.jpg')
  })

  it.each([
    [1440, 'center 28%'],
    [900, 'center 26%'],
    [480, 'center 24%'],
  ])('frames the backdrop at %s px with %s', async (width, expected) => {
    stubViewportWidth(width as number)
    const { container } = await renderLayout()

    expect(await screen.findByRole('heading', { name: 'PRIMA' })).toBeInTheDocument()
    expect(container.querySelector('.vue-music-back-image img')).toHaveAttribute('data-position', expected)
  })

  it('registers the cover as a square full-bleed backdrop for the app shell', async () => {
    const { unmount } = await renderLayout({ cover: '/images/full-bleed-album.jpg', title: '满铺专辑' })

    expect(await screen.findByRole('heading', { name: '满铺专辑' })).toBeInTheDocument()
    await vi.waitFor(() => expect(contentBackdropKind.value).toBe('square'))
    expect(contentBackdropUrl.value).toBe('/images/full-bleed-album.jpg')

    unmount()
    expect(contentBackdropUrl.value).toBe('')
  })

  it('drops the top backdrop band in dark glass so the full-bleed layer does not double up', async () => {
    const previousTheme = vuetify.theme.global.name.value
    const glassTheme = vuetify.theme.themes.value.glass
    const previousDark = glassTheme.dark

    try {
      vuetify.theme.global.name.value = 'glass'
      glassTheme.dark = true
      const { container } = await renderLayout()

      expect(await screen.findByRole('heading', { name: 'PRIMA' })).toBeInTheDocument()
      expect(container.querySelector('.vue-music-back')).toBeNull()
    } finally {
      glassTheme.dark = previousDark
      vuetify.theme.global.name.value = previousTheme
    }
  })

  it('hands the full-bleed backdrop to the app shell and keeps the plain-theme band intact', () => {
    // 统一换行符，避免工作副本的 CRLF 让下面的源码断言失效。
    const source = readFileSync(resolve(cwd(), 'src/views/discover/MusicDetailLayout.vue'), 'utf8').replace(
      /\r\n/gu,
      '\n',
    )

    function ruleFrom(selector: string, startAt = 0) {
      const start = source.indexOf(`${selector} {`, startAt)
      expect(start, `missing rule ${selector}`).toBeGreaterThanOrEqual(0)
      const end = source.indexOf('\n}', start)
      expect(end).toBeGreaterThan(start)
      return { body: source.slice(start, end), next: end }
    }

    const normalBack = ruleFrom('.vue-music-back')
    const glassPoster = ruleFrom('.music-detail-glass .music-poster')
    const glassHeader = ruleFrom('.music-detail-glass .music-header')

    // 深色玻璃下由 App 外壳的满铺大海报接管：背景带整体不渲染，旧的 glass 遮罩/蒙版规则必须删净。
    expect(source).toContain(
      'const usesFullBleedBackdrop = computed(() => isGlassTheme.value && theme.current.value.dark)',
    )
    expect(source).toContain('<template v-if="showCover && !usesFullBleedBackdrop">')
    expect(source).not.toContain('.music-detail-glass .vue-music-back-overlay')
    expect(source).not.toContain('.music-detail-glass .vue-music-back-image')
    expect(source).not.toContain('mask-composite: intersect')

    // 方图/艺人纵向图都按 square 满铺，交给 App 侧用更大半径的模糊兜底。
    expect(source).toContain("setContentBackdrop(url, 'square')")
    expect(source).toContain('onDeactivated(() => clearContentBackdrop(registeredBackdropUrl))')
    expect(source).toContain('onUnmounted(() => clearContentBackdrop(registeredBackdropUrl))')

    // 普通主题的背景带与渐变原样保留，且不带任何滤镜。
    expect(normalBack.body).toContain('--media-backdrop-edge-opacity: 0.9')
    expect(normalBack.body).toContain('rgba(var(--v-theme-background), 0) 32%')
    expect(normalBack.body).toContain('rgba(var(--v-theme-background), 0) 64%')
    expect(normalBack.body).not.toContain('filter:')
    expect(normalBack.body).not.toContain('blur(')
    expect(normalBack.body).not.toContain('saturate(')

    expect(glassPoster.body).toContain('0 24px 60px -16px rgba(0, 0, 0, 0.55)')
    expect(glassPoster.body).toContain('border: 1px solid rgba(255, 255, 255, 0.14)')

    // 音乐头部是玻璃卡：只把边缘与投影提到「清楚」，不加标题托底、不改尺寸。
    expect(glassHeader.body).toContain('border: 1px solid var(--glass-border)')
    expect(source).toContain(":global(html:not([data-glass-color-scheme='light'])) .music-detail-glass .music-header")
    expect(source).toContain('0 24px 56px -22px rgba(0, 0, 0, 0.62)')
    expect(source).toContain('inset 0 1px 0 rgba(255, 255, 255, 0.16)')
    expect(glassHeader.body).not.toContain('font-size')

    expect(source).toContain(':position="backdropPosition"')
    expect(source).not.toContain('position="top"')
    expect(source).not.toContain('.music-detail-glass .music-title::before')
    expect(source).toContain('.music-poster--rounded {\n  border-radius: 50%;')
    expect(source).toContain('aspect-ratio="1"')
  })
})
