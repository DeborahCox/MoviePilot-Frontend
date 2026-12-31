import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cwd } from 'node:process'
import {
  activateLoginBackgroundLayer,
  createLoginBackgroundLayers,
  prepareLoginBackgroundLayer,
  settleLoginBackgroundLayers,
} from '@/utils/loginPresentation'
import type { LoginBackgroundLayer } from '@/utils/loginPresentation'
import { describe, expect, it } from 'vitest'

// 源文件统一按 LF 归一，避免不同 checkout 的行尾差异让字节级断言假失败。
const appSource = readFileSync(resolve(cwd(), 'src/App.vue'), 'utf8').replace(/\r\n/gu, '\n')

/** 截取两个锚点之间的源码片段，锚点缺失时抛错而不是静默返回空串。 */
function sliceBetween(startAnchor: string, endAnchor: string) {
  const start = appSource.indexOf(startAnchor)
  const end = appSource.indexOf(endAnchor, start + startAnchor.length)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)

  return appSource.slice(start, end)
}

const crossfadeSceneSource = sliceBetween('function crossfadeBackgroundScene(', '// 切换期保留上一张背景的渲染状态')
const commitWatchSource = sliceBetween('let contentBackdropCommitToken = 0', '// 壁纸晚于详情页图就绪时补一次回退')
const activateBackgroundImageSource = sliceBetween(
  'function activateBackgroundImage(',
  'let contentBackdropCommitToken',
)
const backgroundImageStyleSource = sliceBetween('.background-image {', '.background-image__source {')
const contentFocusStyleSource = sliceBetween(
  '详情页满铺大海报（仅 /media 与 /music/*）',
  '.app-wrapper--decorative-motion-paused {',
)
const reducedTransparencySource = sliceBetween(
  '@media (prefers-reduced-transparency: reduce) {',
  '.app-wrapper--decorative-motion-paused {',
)

describe('App 详情页满铺背景的交叉淡化', () => {
  it('不再用详情页图重建整个背景层，改为复用既有双槽位', () => {
    // 旧实现直接 createLoginBackgroundLayers(contentBackdropUrl.value) 重建图层，
    // 新图在解码前就进入可见层，露出容器底色形成黑闪。
    expect(appSource).not.toContain('createLoginBackgroundLayers(contentBackdropUrl')
    expect(appSource).not.toContain('createLoginBackgroundLayers(contentBackdropKind')
    expect(appSource).toContain('backgroundLayers.value = prepareLoginBackgroundLayer(')
    expect(appSource).toContain('backgroundLayers.value = activateLoginBackgroundLayer(')
    expect(appSource).toContain('backgroundLayers.value = settleLoginBackgroundLayers(')

    const renderedLayers = sliceBetween('const renderedBackgroundLayers = computed(', 'const getOpticalBackgroundImage')
    expect(renderedLayers).toContain('backgroundLayers.value')
    expect(renderedLayers).not.toContain('createLoginBackgroundLayers')
  })

  it('新图先进隐藏槽位，下一帧才交换职责，settle 时长与传入值一致', () => {
    const prepareIndex = crossfadeSceneSource.indexOf('prepareLoginBackgroundLayer(')
    const frameIndex = crossfadeSceneSource.indexOf('requestAnimationFrame(')
    const activateIndex = crossfadeSceneSource.indexOf('activateLoginBackgroundLayer(')
    // 槽位归位与过渡收尾各有一处 settle，这里取收尾那次（在 rAF 之后）。
    const settleIndex = crossfadeSceneSource.lastIndexOf('settleLoginBackgroundLayers(')

    expect(prepareIndex).toBeGreaterThanOrEqual(0)
    expect(frameIndex).toBeGreaterThan(prepareIndex)
    // 交换职责必须发生在下一帧，否则隐藏槽位还没绘制过，CSS 过渡不会从 opacity 0 起步。
    expect(activateIndex).toBeGreaterThan(frameIndex)
    expect(settleIndex).toBeGreaterThan(activateIndex)
    expect(crossfadeSceneSource).toContain('contentCrossfadeDuration.value = `${durationMs}ms`')
    expect(crossfadeSceneSource).toContain('}, durationMs)')
    // 打断在途过渡时先归位出 standby 槽位，否则新图无处安放会直接不切。
    expect(crossfadeSceneSource).toContain('settleLoginBackgroundLayers(backgroundLayers.value)')
  })

  it('先 await preloadImage 成功再提交可见图，失败则保持当前场景', () => {
    const readyIndex = commitWatchSource.indexOf('const ready = await preloadImage(url)')
    const commitIndex = commitWatchSource.indexOf('committedContentBackdrop.value = url')
    expect(readyIndex).toBeGreaterThanOrEqual(0)
    expect(commitIndex).toBeGreaterThan(readyIndex)
    // 解码失败直接 return，绝不能把空图写进可见状态。
    expect(commitWatchSource).toContain('if (!ready) return')
    // 迟到的预载结果要能被新一次切换作废。
    expect(commitWatchSource).toContain('if (token !== contentBackdropCommitToken) return')
  })

  it('满铺图取数推迟到首屏之后，且仍早于解码与提交', () => {
    expect(commitWatchSource).toContain('const CONTENT_BACKDROP_DEFER_MS = 700')

    const tokenIndex = commitWatchSource.indexOf('const token = ++contentBackdropCommitToken')
    const deferIndex = commitWatchSource.indexOf('await waitContentBackdropDefer(token)')
    const guardIndex = commitWatchSource.indexOf('if (!stillCurrent) return')
    const readyIndex = commitWatchSource.indexOf('const ready = await preloadImage(url)')

    expect(tokenIndex).toBeGreaterThanOrEqual(0)
    // 延迟拿到的是同一套 commit token，不另开一套编号。
    expect(deferIndex).toBeGreaterThan(tokenIndex)
    // 回执失效必须挡在预载之前，否则等于白推迟；预载仍必须在提交之前。
    expect(guardIndex).toBeGreaterThan(deferIndex)
    expect(readyIndex).toBeGreaterThan(guardIndex)
  })

  it('延迟窗口只留一个定时器，失效或离开详情页时不再预载', () => {
    const waitSource = sliceBetween('function waitContentBackdropDefer(', 'function revertContentBackdropScene(')
    const cancelSource = sliceBetween('function cancelContentBackdropDefer(', 'function waitContentBackdropDefer(')
    const revertSource = sliceBetween('function revertContentBackdropScene()', 'watch(')

    // 新的等待先作废上一轮，避免连续切片堆出多个定时器同时预载。
    expect(waitSource.indexOf('cancelContentBackdropDefer()')).toBeGreaterThanOrEqual(0)
    expect(waitSource.indexOf('cancelContentBackdropDefer()')).toBeLessThan(waitSource.indexOf('return new Promise'))
    // 触发时先清空自身引用，再按 token 判定回执是否仍然有效。
    expect(waitSource).toContain('contentBackdropDeferTimer = null')
    expect(waitSource).toContain('resolve(token === contentBackdropCommitToken)')
    // 取消时必须把等待方以 false 唤醒，不能留下永远挂起的 Promise。
    expect(cancelSource).toContain('resolvePending?.(false)')
    // 离开详情页（回退分支）也要清掉未触发的延迟。
    expect(revertSource).toContain('cancelContentBackdropDefer()')
    expect(revertSource.indexOf('cancelContentBackdropDefer()')).toBeLessThan(
      revertSource.indexOf('if (!contentBackdropSceneActive.value) return'),
    )
    // 卸载时同样要清，避免 App 退出后定时器还去拉图。
    expect(appSource).toContain('  stopBackgroundLoading()\n  cancelContentBackdropDefer()')
  })

  it('详情页之间跳转的注册空窗期不退回壁纸', () => {
    expect(commitWatchSource).toContain(
      'if (!url && isContentFocusRoute.value && isGlassTheme.value && isDarkTheme.value) return',
    )
    // 没有可用壁纸时保持现状，而不是切到空背景。
    expect(commitWatchSource).toContain('if (!wallpaperUrl) return')
  })

  it('双向切换都用 3000ms，壁纸轮播仍是 1500ms', () => {
    expect(appSource).toContain('const BACKGROUND_CROSSFADE_DURATION_MS = 1500')
    expect(appSource).toContain('const CONTENT_BACKDROP_CROSSFADE_DURATION_MS = 3000')
    expect(appSource).toContain('crossfadeBackgroundScene(url, CONTENT_BACKDROP_CROSSFADE_DURATION_MS)')
    expect(appSource).toContain('crossfadeBackgroundScene(wallpaperUrl, CONTENT_BACKDROP_CROSSFADE_DURATION_MS)')
    // 过渡时长靠自定义属性下发，不能把全局 1.5s 写死。
    expect(appSource).toContain(':style="{ \'--background-crossfade-duration\': contentCrossfadeDuration }"')
    // 压暗与构图跳变必须和淡入淡出共用同一条过渡，否则旧壁纸会在首帧被瞬间改写。
    expect(backgroundImageStyleSource).toContain('opacity var(--background-crossfade-duration, 1.5s) ease')
    expect(backgroundImageStyleSource).toContain('filter var(--background-crossfade-duration, 1.5s) ease')
    expect(backgroundImageStyleSource).toContain('background-position var(--background-crossfade-duration, 1.5s) ease')
    expect(appSource).not.toContain('transition: opacity 1.5s ease;')
  })

  it('轮播与重置都不得打断详情页满铺场景', () => {
    expect(activateBackgroundImageSource).toContain('if (contentBackdropSceneActive.value) return')
    expect(activateBackgroundImageSource.indexOf('if (contentBackdropSceneActive.value) return')).toBeLessThan(
      activateBackgroundImageSource.indexOf('if (nextIndex === activeImageIndex.value) return'),
    )

    const resetSource = sliceBetween('function resetBackgroundCrossfade()', 'function crossfadeBackgroundScene(')
    expect(resetSource).toContain('if (contentBackdropSceneActive.value) return')
    expect(resetSource.indexOf('if (contentBackdropSceneActive.value) return')).toBeLessThan(
      resetSource.indexOf('createLoginBackgroundLayers('),
    )
  })

  it('容器在场景生效期间保持挂载，不会因为壁纸列表为空被卸载', () => {
    expect(appSource).toContain(
      'v-if="(shouldLoadBackgroundImages && backgroundImages.length > 0) || contentBackdropSceneActive"',
    )
    expect(appSource).toContain(
      ':data-content-backdrop="contentBackdropSceneActive ? committedContentBackdropKind : undefined"',
    )
  })
})

describe('详情页压暗层的渐变进入', () => {
  it('压暗渐变常驻 ::before，基础态透明且带 opacity 过渡', () => {
    const beforeStart = backgroundImageStyleSource.indexOf('&::before {')
    const afterStart = backgroundImageStyleSource.indexOf('&::after {', beforeStart)
    expect(beforeStart).toBeGreaterThanOrEqual(0)
    expect(afterStart).toBeGreaterThan(beforeStart)
    const beforeBaseSource = backgroundImageStyleSource.slice(beforeStart, afterStart)

    expect(beforeBaseSource).toContain('position: absolute;')
    // ::before 在 img 之前参与绘制，必须提层才能盖住背景图。
    expect(beforeBaseSource).toContain('z-index: 1;')
    expect(beforeBaseSource).toContain('inset: 0;')
    expect(beforeBaseSource).toContain("content: '';")
    expect(beforeBaseSource).toContain('pointer-events: none;')
    expect(beforeBaseSource).toContain('opacity: 0;')
    expect(beforeBaseSource).toContain('transition: opacity var(--background-crossfade-duration, 1.5s) ease;')
    // ::after 也要能淡出，否则与淡入的压暗层叠加会让最终态比旧实现更暗。
    expect(backgroundImageStyleSource.slice(afterStart)).toContain(
      'transition: opacity var(--background-crossfade-duration, 1.5s) ease;',
    )
    expect(appSource).toContain('background: linear-gradient(rgba(0, 0, 0, 30%) 0%, rgba(0, 0, 0, 60%) 100%);')
    expect(appSource).toContain(
      "html[data-glass-color-scheme='light'] .background-container.is-glass-theme .background-image.active::after,",
    )
  })

  it('三档深色渐变与强调色原样落在 ::before，content-focus 只淡入 opacity', () => {
    const focusBefore =
      "html:where(:not([data-glass-color-scheme='light']))\n" +
      '  .app-wrapper--content-focus\n' +
      '  .background-container.is-glass-theme\n' +
      '  .background-image:is(.active, .previous)::before {\n' +
      '  opacity: 1;\n' +
      '}'
    const focusAfter = focusBefore.replace('::before {', '::after {').replace('opacity: 1;', 'opacity: 0;')

    expect(contentFocusStyleSource).toContain(focusBefore)
    expect(contentFocusStyleSource).toContain(focusAfter)
    // content-focus 段落里不得再直接给 ::after 赋 background。
    expect(contentFocusStyleSource).not.toMatch(/::after\s*\{[^}]*\bbackground\s*:/gs)

    const appearanceSelectors = [
      "html:where(:not([data-glass-color-scheme='light']))\n  .background-container.is-glass-theme\n  .background-image:is(.active, .previous)::before {",
      "html[data-glass-appearance='tinted']:where(:not([data-glass-color-scheme='light']))\n  .background-container.is-glass-theme\n  .background-image:is(.active, .previous)::before {",
      "html[data-glass-appearance='frosted']:where(:not([data-glass-color-scheme='light']))\n  .background-container.is-glass-theme\n  .background-image:is(.active, .previous)::before {",
    ]
    for (const selector of appearanceSelectors) {
      expect(contentFocusStyleSource).toContain(selector)
    }

    // clear / tinted / frosted 的末档与强调色数值逐一保留。
    expect(contentFocusStyleSource).toContain('rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 62%) 100%')
    expect(contentFocusStyleSource).toContain('rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 64%) 100%')
    expect(contentFocusStyleSource).toContain('rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 14%) 100%')
    expect(contentFocusStyleSource).toContain('rgba(var(--glass-material-rgb, 13, 14, 17), 8%)')
  })

  it('poster/square 兜底与 reduced-transparency 的 !important 规则保持不变', () => {
    expect(contentFocusStyleSource).toContain("[data-content-backdrop='poster']")
    expect(contentFocusStyleSource).toContain('background-position: center 24%')
    expect(contentFocusStyleSource).toContain('* 0.5)')
    expect(contentFocusStyleSource).toContain("[data-content-backdrop='square']")
    expect(contentFocusStyleSource).toContain('background-position: center 32%')
    expect(contentFocusStyleSource).toContain('* 0.46)')

    expect(reducedTransparencySource).toContain(
      "html:not([data-glass-color-scheme='light'])\n    .background-container.is-glass-theme\n    .background-image:is(.active, .previous)::before {",
    )
    expect(reducedTransparencySource).toMatch(
      /background: linear-gradient\([\s\S]*?72%[\s\S]*?80%[\s\S]*?\) !important;/,
    )
    expect(reducedTransparencySource).toContain('opacity: 1 !important;')
    expect(reducedTransparencySource).toContain('* 0.3')
  })
})

describe('背景双槽位的可见性不变量', () => {
  /** 复刻 crossfadeBackgroundScene 的槽位序列，逐步校验始终存在可见图。 */
  function runSceneSwap(layers: LoginBackgroundLayer[], nextUrl: string) {
    const prepared = prepareLoginBackgroundLayer(layers, nextUrl)
    expect(prepared.some(layer => Boolean(layer.url))).toBe(true)

    const activated = activateLoginBackgroundLayer(prepared)
    expect(activated.some(layer => Boolean(layer.url))).toBe(true)

    const settled = settleLoginBackgroundLayers(activated)
    expect(settled.some(layer => Boolean(layer.url))).toBe(true)

    return { activated, prepared, settled }
  }

  it('壁纸换详情页图时两槽位同时可见，旧壁纸留到 settle 才释放', () => {
    const { activated, prepared } = runSceneSwap(createLoginBackgroundLayers('wallpaper.jpg'), 'backdrop.jpg')

    // 交换职责前：壁纸仍是 active，新图只在 standby 里待命。
    expect(prepared.find(layer => layer.role === 'active')?.url).toBe('wallpaper.jpg')
    expect(prepared.find(layer => layer.role === 'standby')?.url).toBe('backdrop.jpg')

    // 交换后：新图淡入、旧壁纸在 previous 槽位继续可见直到过渡结束。
    expect(activated.find(layer => layer.role === 'active')?.url).toBe('backdrop.jpg')
    expect(activated.find(layer => layer.role === 'previous')?.url).toBe('wallpaper.jpg')
  })

  it('详情页图退回壁纸时同样保留 outgoing 图，settle 后才清空槽位', () => {
    const onBackdrop = settleLoginBackgroundLayers(
      activateLoginBackgroundLayer(
        prepareLoginBackgroundLayer(createLoginBackgroundLayers('wallpaper.jpg'), 'backdrop.jpg'),
      ),
    )
    expect(onBackdrop.find(layer => layer.role === 'active')?.url).toBe('backdrop.jpg')
    expect(onBackdrop.every(layer => layer.role !== 'previous')).toBe(true)

    const { activated, settled } = runSceneSwap(onBackdrop, 'wallpaper.jpg')
    expect(activated.find(layer => layer.role === 'active')?.url).toBe('wallpaper.jpg')
    expect(activated.find(layer => layer.role === 'previous')?.url).toBe('backdrop.jpg')

    // settle 只清空 previous 槽位，可见层始终留着一张图。
    expect(settled.find(layer => layer.role === 'active')?.url).toBe('wallpaper.jpg')
    expect(settled.find(layer => layer.role === 'previous')).toBeUndefined()
    expect(settled.filter(layer => Boolean(layer.url))).toHaveLength(1)
  })
})
