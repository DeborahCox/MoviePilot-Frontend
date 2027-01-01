<script lang="ts" setup>
import Mousetrap from 'mousetrap'
import { usePreferredReducedMotion } from '@vueuse/core'
import { useTheme } from 'vuetify'
import { useToast } from 'vue-toastification'
import { BROWSER_PUSH_REVOKE_WARNING_EVENT } from '@/utils/browserPush'
import { ensureRenderComplete, removeEl } from './@core/utils/dom'
import api from '@/api'
import { useAuthStore, useGlobalSettingsStore, useUserStore } from '@/stores'
import { getBrowserLocale, setI18nLanguage } from './plugins/i18n'
import { SupportedLocale } from '@/types/i18n'
import { checkAndEmitUnreadMessages } from '@/utils/badge'
import { preloadImage } from './@core/utils/image'
import { globalLoadingStateManager } from '@/utils/loadingStateManager'
import { addBackgroundTimer, removeBackgroundTimer } from '@/utils/backgroundManager'
import PWAInstallPrompt from '@/components/pwa/PWAInstallPrompt.vue'
import GithubTokenPrompt from '@/components/github/GithubTokenPrompt.vue'
import SharedDialogHost from '@/components/dialog/SharedDialogHost.vue'
import NativeNavigationHost from '@/components/native/NativeNavigationHost.vue'
import {
  applyStoredThemeCustomizerAppearance,
  restoreThemeCustomizerSettingsFromServer,
  themeCustomizerPrimaryColors,
  useEffectiveGlassSettings,
} from '@/composables/useThemeCustomizer'
import { useHolidayEffect } from '@/composables/useHolidayEffect'
import { isHolidayLayerExcludedRoute, printConsoleEasterEgg } from '@/utils/holiday'
import { completeLaunchLoading } from '@/composables/useLaunchLoading'
import { useImageHostPreconnect } from '@/composables/useImageHostPreconnect'
import { usePWA } from '@/composables/usePWA'
import '@/styles/themes/glass.scss'
import { nativeChromeActive } from '@/native/layout'
import { applyDocumentThemeChrome, readThemePreference } from '@/utils/themePalette'
import { getDisplayImageUrl } from '@/utils/imageUtils'
import { localResource } from '@/utils/localLibrary'
import { normalizeThemeMaterialAccent } from '@/utils/glassColor'
import { configureApexChartsTheme } from '@/utils/apexCharts'
import { useGlobalOfflineStatus } from '@/composables/useOfflineStatus'
import { useServerConnectionProbe } from '@/composables/useServerConnectionProbe'
import { useWebPushNotifications, WEB_PUSH_PERMISSION_REQUEST_KEY } from '@/composables/useWebPushNotifications'
import { useSystemRestartStatus } from '@/composables/useSystemRestart'
import { loadMediaSources } from '@/composables/useMediaSources'
import { getSessionSignal } from '@/utils/sharedDataCache'
import { loadModuleCatalog } from '@/composables/useModuleCatalog'
import { loadStorageCatalog } from '@/composables/useStorageOptions'
import { useAppActivityLifecycle } from '@/composables/useAppActivityLifecycle'
import { useGlassWallpaperTransaction } from '@/composables/useGlassWallpaperTransaction'
import type { ContentBackdropKind } from '@/composables/useContentBackdrop'
import { contentBackdropKind, contentBackdropUrl, hasContentBackdrop } from '@/composables/useContentBackdrop'
import {
  isChromiumFixedShellBackplateBrowser,
  provideGlassFixedShellBackplate,
  shouldUseGlassFixedShellBackplate,
  type GlassFixedShellBackplateLayer,
} from '@/composables/useGlassFixedShellBackplate'
import {
  BACKGROUND_ROTATION_GRACE_MS,
  createBackgroundCandidateOrderResolver,
  findFirstAvailableBackground,
  normalizeBackgroundRotationIntervalSeconds,
  preloadBackgroundRotationImages,
  shouldAllowBackgroundRotation,
} from '@/utils/backgroundRotation'
import {
  activateLoginBackgroundLayer,
  createLoginBackgroundLayers,
  getLoginGlassOpticalSettings,
  prepareLoginBackgroundLayer,
  settleLoginBackgroundLayers,
  shouldDisplayAppBackgroundWallpaper,
  shouldDisplayMainBackgroundWallpaper,
  type LoginBackgroundLayer,
} from '@/utils/loginPresentation'
import {
  DEFAULT_GLASS_WALLPAPER_TONE_PROFILE,
  getLightGlassWallpaperExposure,
  loadGlassWallpaperTone,
  type GlassWallpaperToneProfile,
} from '@/utils/glassWallpaperTone'

const LOGIN_WALLPAPER_ROUTE = '/login'
const nativeTransportAvailable = typeof window !== 'undefined' && window.MoviePilotNative?.transportVersion === 1
const BACKGROUND_CROSSFADE_DURATION_MS = 1500
const LAUNCH_MIN_VISIBLE_MS = 320
const LAUNCH_MAX_WAIT_MS = 1200
const LAUNCH_EXIT_DURATION_MS = 180

function getLaunchNow() {
  return globalThis.performance?.now?.() ?? Date.now()
}

const launchStartedAt = Number.parseFloat(document.documentElement.dataset.launchStartedAt || '') || getLaunchNow()

function getRemainingLaunchBudget() {
  return Math.max(0, LAUNCH_MAX_WAIT_MS - (getLaunchNow() - launchStartedAt))
}

async function waitForLaunchTask(task: Promise<unknown>, timeoutMs: number, label: string) {
  // 即使预算已耗尽，也接住后台任务拒绝，避免降级后产生未处理异常。
  const settledTask = task.catch(error => console.warn(`[Launch] ${label} failed`, error))
  if (timeoutMs <= 0) return
  let timer: number | undefined
  try {
    await Promise.race([
      settledTask,
      new Promise<void>(resolve => {
        timer = window.setTimeout(resolve, timeoutMs)
      }),
    ])
  } finally {
    if (timer !== undefined) window.clearTimeout(timer)
  }
}

async function waitForMinimumLaunchVisibility() {
  const remaining = LAUNCH_MIN_VISIBLE_MS - (getLaunchNow() - launchStartedAt)
  if (remaining > 0) {
    await new Promise<void>(resolve => window.setTimeout(resolve, remaining))
  }
}

function recordGlassLaunchTiming(stage: string, detail?: string) {
  const timingWindow = window as typeof window & {
    __glassPerformanceProbeEnabled?: boolean
    __glassLaunchTimings?: Array<{ detail?: string; stage: string; time: number }>
  }
  if (!import.meta.env.DEV || !timingWindow.__glassPerformanceProbeEnabled) return

  timingWindow.__glassLaunchTimings ??= []
  timingWindow.__glassLaunchTimings.push({ detail, stage, time: performance.now() })
}

// 生效主题
const vuetifyTheme = useTheme()
const { global: globalTheme } = vuetifyTheme
const glassMaterialTintColor = computed(
  () =>
    normalizeThemeMaterialAccent(globalTheme.current.value.colors.primary)?.hex ??
    normalizeThemeMaterialAccent(themeCustomizerPrimaryColors[0].value)!.hex,
)
applyStoredThemeCustomizerAppearance(vuetifyTheme)

// 启动屏和 iOS safe area 在同一层显示，根节点底色需要尽早和当前主题保持一致。
function syncRootLaunchPalette() {
  const { background, primary } = globalTheme.current.value.colors

  applyDocumentThemeChrome(readThemePreference(), {
    background,
    glassEnabled: globalTheme.name.value === 'glass',
    persistLoaderColors: true,
    primary,
  })
}

// 生效语言
const localeValue = getBrowserLocale()
setI18nLanguage(localeValue as SupportedLocale)

// 检查是否登录
const authStore = useAuthStore()
const userStore = useUserStore()
const isLogin = computed(() => authStore.token)
const { requestPermissionAndSync } = useWebPushNotifications(() =>
  authStore.token && userStore.userID > 0 ? { account: String(userStore.userID), token: authStore.token } : null,
)
provide(WEB_PUSH_PERMISSION_REQUEST_KEY, requestPermissionAndSync)
const browserPushToast = useToast()
const { t: translateBrowserPush } = useI18n()
function showBrowserPushRevocationWarning() {
  browserPushToast.warning(translateBrowserPush('notification.webpush.revocationUnconfirmed'))
}
window.addEventListener(BROWSER_PUSH_REVOKE_WARNING_EVENT, showBrowserPushRevocationWarning)
const route = useRoute()
const router = useRouter()
const { initializePWA } = usePWA()
const offlineStatus = useGlobalOfflineStatus()
const { isRestarting: isSystemRestarting } = useSystemRestartStatus()
const serverConnectionProbe = useServerConnectionProbe({
  isLoggedIn: isLogin,
  isRestarting: isSystemRestarting,
  offlineStatus,
  request: (path, config) => api.get(path, config),
})

// 全局设置store
const globalSettingsStore = useGlobalSettingsStore()

// 用户可把 TMDB_IMAGE_DOMAIN 改成镜像站，此时 index.html 里的静态预热就失效了，这里按实际域名补一条。
// 默认值仍是 image.tmdb.org 时，注入会被已有的静态 link 判重吃掉，属于预期。
useImageHostPreconnect(() => globalSettingsStore.globalSettings?.TMDB_IMAGE_DOMAIN)

// 背景图片
const backgroundImages = ref<string[]>([])
const backgroundLayers = ref(createLoginBackgroundLayers())
const backgroundDisplayImages = ref<Record<string, string>>({})
const backgroundCorsReady = ref<Record<string, boolean>>({})
const backgroundToneProfiles = ref<Record<string, GlassWallpaperToneProfile>>({})
const activeImageIndex = ref(0)
const previousImageIndex = ref<number | null>(null)
const isBackgroundCrossfading = ref(false)
const backgroundCrossfadeStartedAt = ref(0)
const {
  acknowledgeActivated: acknowledgeOpticalWallpaperActivated,
  acknowledgePrepared: acknowledgeOpticalWallpaperPrepared,
  activationRevision: activateOpticalWallpaperRevision,
  cancel: cancelOpticalWallpaperTransaction,
  requestedRevision: pendingOpticalWallpaperRevision,
  requestedUrl: pendingOpticalBackgroundImage,
  requestActivation: requestOpticalWallpaperActivation,
  requestPreparation: requestOpticalWallpaperPreparation,
} = useGlassWallpaperTransaction<number>()
const resolveBackgroundCandidateOrder = createBackgroundCandidateOrderResolver()
const { allowsDecorativeMotion, isSuspended: isRenderThrottled, state: appActivityState } = useAppActivityLifecycle()
const preferredMotion = usePreferredReducedMotion()
const backgroundRotationGraceActive = ref(false)
let backgroundRotationGraceTimer: number | null = null
const backgroundRotationIntervalMs = computed(
  () => normalizeBackgroundRotationIntervalSeconds(globalSettingsStore.get('WALLPAPER_ROTATION_INTERVAL')) * 1000,
)
// 壁纸时钟允许短时后台续跑；指针、滚动和流场仍服从更严格的应用活动状态。
const allowsBackgroundRotation = computed(
  () =>
    Boolean(backgroundRotationIntervalMs.value) &&
    shouldAllowBackgroundRotation(
      appActivityState.value,
      backgroundRotationGraceActive.value,
      preferredMotion.value === 'reduce',
    ),
)
const isGlassTheme = computed(() => globalTheme.name.value === 'glass')
const isDarkTheme = computed(() => globalTheme.current.value.dark)
const effectiveGlassSettings = useEffectiveGlassSettings()
const isInitialRouteReady = ref(false)
const isLoginWallpaperRoute = computed(() => !isLogin.value && route.path === LOGIN_WALLPAPER_ROUTE)
/** 详情页用自己的大海报满铺整页；其余页面继续显示用户壁纸。 */
const isContentFocusRoute = computed(() => {
  // 去掉尾斜杠再比较，避免 /media/ 这类写法漏判；不用正则，避免回溯开销。
  let path = route.path
  while (path.endsWith('/')) path = path.slice(0, -1)
  if (!path) path = '/'
  return path === '/media' || path.startsWith('/music/')
})
const shouldRenderContentBackdrop = computed(
  () => isContentFocusRoute.value && hasContentBackdrop.value && isGlassTheme.value && isDarkTheme.value,
)
/** 已解码、允许进入可见层的详情页满铺图；空串表示当前应显示用户壁纸。 */
const committedContentBackdrop = ref('')
/** 与已提交图片同批生效的取景类型：提前切换会让仍在显示的壁纸先被模糊成一片。 */
const committedContentBackdropKind = ref<ContentBackdropKind>('backdrop')
const contentBackdropSceneActive = computed(() => Boolean(committedContentBackdrop.value))
/** 详情页换图用 3000ms（用户要求的缓慢场景过渡）；壁纸轮播继续用 1500ms，互不影响。 */
const CONTENT_BACKDROP_CROSSFADE_DURATION_MS = 3000
const contentCrossfadeDuration = ref<string | undefined>(undefined)
const shouldShowMainBackgroundWallpaper = computed(() =>
  shouldDisplayMainBackgroundWallpaper({
    isAuthenticated: Boolean(isLogin.value),
    isDarkTheme: isDarkTheme.value,
    isGlassTheme: isGlassTheme.value,
  }),
)
const loginVisualProfile = computed(() => (isGlassTheme.value ? 'glass' : 'plain'))
const loginGlassSettings = computed(() =>
  getLoginGlassOpticalSettings({
    appearance: effectiveGlassSettings.value.glassAppearance,
    deformationStrength: effectiveGlassSettings.value.glassDeformationStrength,
    flowStrength: effectiveGlassSettings.value.glassFlowStrength,
    preset: effectiveGlassSettings.value.glassPreset,
    quality: effectiveGlassSettings.value.glassQuality,
    reflectionStrength: effectiveGlassSettings.value.glassReflectionStrength,
    transmissionStrength: effectiveGlassSettings.value.glassTransmissionStrength,
    translationStrength: effectiveGlassSettings.value.glassTranslationStrength,
    transparencyStrength: effectiveGlassSettings.value.glassTransparencyStrength,
  }),
)
const opticalDeformationStrength = computed(() =>
  isLoginWallpaperRoute.value
    ? loginGlassSettings.value.deformationStrength
    : effectiveGlassSettings.value.glassDeformationStrength,
)
const opticalFlowStrength = computed(() =>
  isLoginWallpaperRoute.value ? loginGlassSettings.value.flowStrength : effectiveGlassSettings.value.glassFlowStrength,
)
const opticalQuality = computed(() =>
  isLoginWallpaperRoute.value ? loginGlassSettings.value.quality : effectiveGlassSettings.value.glassQuality,
)
const opticalReflectionStrength = computed(() =>
  isLoginWallpaperRoute.value
    ? loginGlassSettings.value.reflectionStrength
    : effectiveGlassSettings.value.glassReflectionStrength,
)
const opticalTransparencyStrength = computed(() =>
  isLoginWallpaperRoute.value
    ? loginGlassSettings.value.transparencyStrength
    : effectiveGlassSettings.value.glassTransparencyStrength,
)
const opticalTranslationStrength = computed(() =>
  isLoginWallpaperRoute.value
    ? loginGlassSettings.value.translationStrength
    : effectiveGlassSettings.value.glassTranslationStrength,
)
const opticalTransmissionStrength = computed(() =>
  isLoginWallpaperRoute.value
    ? loginGlassSettings.value.transmissionStrength
    : effectiveGlassSettings.value.glassTransmissionStrength,
)
const shouldUseGlassBackgroundTreatment = computed(
  () => isGlassTheme.value && (shouldShowMainBackgroundWallpaper.value || isLoginWallpaperRoute.value),
)
const shouldLoadBackgroundImages = computed(() =>
  shouldDisplayAppBackgroundWallpaper({
    isAuthenticated: Boolean(isLogin.value),
    isDarkTheme: isDarkTheme.value,
    isGlassTheme: isGlassTheme.value,
    isLoginRoute: isLoginWallpaperRoute.value,
  }),
)
const activeBackgroundImage = computed(() =>
  contentBackdropSceneActive.value
    ? committedContentBackdrop.value
    : shouldLoadBackgroundImages.value
      ? (backgroundImages.value[activeImageIndex.value] ?? '')
      : '',
)
const renderedBackgroundLayers = computed(() =>
  shouldLoadBackgroundImages.value || contentBackdropSceneActive.value ? backgroundLayers.value : [],
)
const getOpticalBackgroundImage = (imageUrl: string) => imageUrl
const getPreparedBackgroundImage = (imageUrl: string) => backgroundDisplayImages.value[imageUrl] ?? imageUrl
const getPreparedOpticalBackgroundImage = (imageUrl: string) =>
  backgroundDisplayImages.value[imageUrl] ?? getOpticalBackgroundImage(imageUrl)
const activeOpticalBackgroundImage = computed(() => getPreparedOpticalBackgroundImage(activeBackgroundImage.value))
const previousOpticalBackgroundImage = computed(() => {
  if (!shouldLoadBackgroundImages.value) return ''
  const previousIndex = previousImageIndex.value
  if (previousIndex === null) return ''

  return getPreparedOpticalBackgroundImage(backgroundImages.value[previousIndex] ?? '')
})
const shouldRenderGlassOpticalLayer = computed(
  () => isGlassTheme.value && opticalQuality.value !== 'css' && Boolean(activeBackgroundImage.value),
)
const loadGlassOpticalLayer = () => import('@/components/theme/GlassOpticalLayer.vue')
const GlassOpticalLayer = defineAsyncComponent(loadGlassOpticalLayer)
const HolidayEffectLayer = defineAsyncComponent(() => import('@/components/theme/HolidayEffectLayer.vue'))
const KONAMI_SEQUENCE = 'up up down down left right left right b a'
const { shouldRenderHolidayLayer, triggerEasterEggBurst } = useHolidayEffect()
const shouldMountHolidayLayer = computed(
  () => shouldRenderHolidayLayer.value && !isHolidayLayerExcludedRoute(route.path),
)

// 组件与 Three 并行预载；非 CSS 玻璃档位在深浅色下均启用光学动态层，保持交互参数完整生效。
watch(
  () => isGlassTheme.value && opticalQuality.value !== 'css',
  enabled => {
    if (!enabled) return
    void Promise.all([loadGlassOpticalLayer(), import('three')]).catch(error => {
      console.warn('[Glass] Optical component preload failed', error)
    })
  },
  { immediate: true },
)
let backgroundRetryTimer: number | null = null
let backgroundRequestController: AbortController | null = null
let backgroundCrossfadeTimer: number | null = null
let authenticatedStateTimer: number | null = null
let initialBackgroundLoadPromise: Promise<void> | null = null
let backgroundLoadVersion = 0
let backgroundRecoveryAttemptedVersion = -1
let backgroundRotationVersion = 0
let backgroundPreloadIdleHandle: number | null = null
let backgroundPreloadTimer: number | null = null

/** 让稳定双槽位分别携带当前壁纸的曝光，交叉淡化期间不共享新图参数。 */
function getBackgroundLayerStyle(layer: LoginBackgroundLayer) {
  const profile = backgroundToneProfiles.value[layer.url] ?? DEFAULT_GLASS_WALLPAPER_TONE_PROFILE
  const appearance = effectiveGlassSettings.value.glassAppearance
  const materialExposure = appearance === 'frosted' ? 0.82 : appearance === 'tinted' ? 0.85 : 0.86
  const wallpaperBrightness = globalTheme.current.value.dark
    ? materialExposure * profile.exposure
    : getLightGlassWallpaperExposure(profile)
  const displayUrl = isGlassTheme.value ? getPreparedBackgroundImage(layer.url) : layer.url
  const usesCorsImageElement = isGlassTheme.value && Object.hasOwn(backgroundDisplayImages.value, layer.url)

  return {
    'backgroundImage': !usesCorsImageElement && displayUrl ? `url(${displayUrl})` : undefined,
    '--glass-wallpaper-brightness': String(wallpaperBrightness),
  }
}

/** 玻璃可见层与 tone/WebGL 使用同一图片请求模式，避免 CSS 再创建无 Origin 的缓存变体。 */
function getBackgroundLayerImageSource(layer: LoginBackgroundLayer) {
  if (!isGlassTheme.value || !Object.hasOwn(backgroundDisplayImages.value, layer.url)) return ''

  return getPreparedBackgroundImage(layer.url)
}

function getBackgroundLayerCrossOrigin(layer: LoginBackgroundLayer) {
  return backgroundCorsReady.value[layer.url] ? 'anonymous' : undefined
}

const needsStableFixedBackdrop = isChromiumFixedShellBackplateBrowser()
const fixedShellBackplateLayers = computed<readonly GlassFixedShellBackplateLayer[]>(() => {
  const hasWallpaper = renderedBackgroundLayers.value.some(layer => Boolean(layer.url))
  if (
    !shouldUseGlassFixedShellBackplate({
      appearance: effectiveGlassSettings.value.glassAppearance,
      hasWallpaper,
      isAuthenticated: Boolean(isLogin.value),
      needsStableFixedBackdrop,
      quality: effectiveGlassSettings.value.glassQuality,
      themeName: globalTheme.name.value,
    })
  ) {
    return []
  }

  return renderedBackgroundLayers.value.map(layer => ({
    ...layer,
    crossOrigin: getBackgroundLayerCrossOrigin(layer),
    src: getBackgroundLayerImageSource(layer),
    style: getBackgroundLayerStyle(layer),
  }))
})

provideGlassFixedShellBackplate({
  layers: fixedShellBackplateLayers,
  transitionDurationMs: BACKGROUND_CROSSFADE_DURATION_MS,
})

/** 首路由完成导航后才允许玻璃材质接管页面，异常导航也要释放启动屏屏障。 */
const initialRouteReadyPromise = router
  .isReady()
  .catch(error => {
    console.warn('[Launch] Initial route readiness failed', error)
  })
  .finally(() => {
    isInitialRouteReady.value = true
  })

let prefersColorSchemeMediaQuery: MediaQueryList | null = null

watch(
  () => offlineStatus.connectionCheckRequestId.value,
  () => {
    if (isLogin.value) void serverConnectionProbe.probeServerConnection(true)
  },
)

watch(
  () => offlineStatus.connectionStatus.value,
  status => {
    if (status !== 'online') return
    serverConnectionProbe.resetAfterServerOnline()
  },
)

watch(
  () => offlineStatus.browserOnline.value,
  browserIsOnline => {
    if (!isLogin.value) return
    offlineStatus.requestConnectionCheck(browserIsOnline ? undefined : 'browser-offline')
  },
)

/** 同步材质选择器和启动层配色，关闭玻璃后不恢复玻璃根属性。 */
function updateHtmlThemeAttribute(themeName: string) {
  document.documentElement.setAttribute('data-theme', themeName)
  document.body.setAttribute('data-theme', themeName)
  syncRootLaunchPalette()
}

/** 恢复前台、跨窗口变更和原生接管变化时重新应用已保存的玻璃明暗与布局。 */
function syncThemePreferenceFromStorage() {
  applyStoredThemeCustomizerAppearance(vuetifyTheme)
  updateHtmlThemeAttribute(globalTheme.name.value)
  configureApexChartsTheme()
}

watch(nativeChromeActive, syncThemePreferenceFromStorage, { flush: 'sync' })

/** 仅跟随系统时响应系统配色，手动选择保持不变。 */
function handleSystemThemeChange() {
  if (readThemePreference() === 'auto') syncThemePreferenceFromStorage()
}

/** 页面重新可见时同步主题，并在连接异常时立即重新探测服务。 */
function handleVisibilityThemeSync() {
  if (document.visibilityState === 'visible') {
    syncThemePreferenceFromStorage()
    if (isLogin.value && !offlineStatus.isOnline.value) offlineStatus.requestConnectionCheck()
  }
}

/** 页面从缓存或重新聚焦恢复时刷新主题偏好和异常连接状态。 */
function handlePageShowThemeSync() {
  if (document.visibilityState === 'visible') {
    if (isLogin.value && !offlineStatus.isOnline.value) offlineStatus.requestConnectionCheck()
  }
  syncThemePreferenceFromStorage()
}

// 清理背景图交叉淡入淡出定时器。
function clearBackgroundCrossfadeTimer() {
  if (backgroundCrossfadeTimer) {
    window.clearTimeout(backgroundCrossfadeTimer)
    backgroundCrossfadeTimer = null
  }
}

/** 等待两个 WebGL 呈现 context 完成下一张纹理上传。 */
async function prepareOpticalWallpaper(url: string) {
  if (!shouldRenderGlassOpticalLayer.value || !url || url === activeOpticalBackgroundImage.value) {
    return { ready: true, revision: 0 }
  }

  const ready = requestOpticalWallpaperPreparation(url)
  const revision = pendingOpticalWallpaperRevision.value

  return { ready: await ready, revision }
}

/** 只接受当前待切换 URL 的 renderer 就绪回执。 */
function handleOpticalWallpaperPrepared(url: string, revision: number) {
  acknowledgeOpticalWallpaperPrepared(url, revision)
}

/** 任一 context 无法准备当前候选时取消 revision，禁止后续材质刷新重复加载失效 URL。 */
function handleOpticalWallpaperPreparationFailed(_url: string, revision: number) {
  cancelOpticalWallpaperTransaction(revision)
}

/** 两个 context 均已原子消费 prepared 资源后，以同一时钟提交 DOM 壁纸。 */
function handleOpticalWallpaperActivated(url: string, revision: number, startedAt: number) {
  const activation = acknowledgeOpticalWallpaperActivated(url, revision, startedAt)
  if (!activation) return

  activateBackgroundImage(activation.payload, activation.startedAt)
}

/** 任一 context 提交失败时取消整个 revision，禁止另一 context 继续持有半提交状态。 */
function handleOpticalWallpaperActivationFailed(_url: string, revision: number) {
  cancelOpticalWallpaperTransaction(revision)
}

// 重置背景图交叉淡入淡出状态。
function resetBackgroundCrossfade() {
  // 详情页满铺场景自行管理双槽位与过渡：重建会打断正在进行的淡入并留下半提交状态。
  if (contentBackdropSceneActive.value) return

  clearBackgroundCrossfadeTimer()
  previousImageIndex.value = null
  isBackgroundCrossfading.value = false
  backgroundCrossfadeStartedAt.value = 0
  backgroundLayers.value = createLoginBackgroundLayers(activeBackgroundImage.value)
}

/** 用双槽位交叉淡化替换整个背景场景：新图先入隐藏槽位，下一帧交换职责让 CSS 从 0 淡入。 */
function crossfadeBackgroundScene(nextUrl: string, durationMs: number) {
  if (!nextUrl) return

  clearBackgroundCrossfadeTimer()

  // 冷启动（此前没有任何可见背景）没有可淡出的对象，直接落到目标图，避免从空槽位淡入。
  if (!backgroundLayers.value.some(layer => layer.url)) {
    backgroundLayers.value = createLoginBackgroundLayers(nextUrl)
    previousImageIndex.value = null
    isBackgroundCrossfading.value = false
    contentCrossfadeDuration.value = undefined
    return
  }

  // 打断在途过渡时槽位可能停在 active/previous，先归位出 standby，否则新图无处安放会直接不切。
  const baseLayers = backgroundLayers.value.some(layer => layer.role === 'standby')
    ? backgroundLayers.value
    : settleLoginBackgroundLayers(backgroundLayers.value)

  contentCrossfadeDuration.value = `${durationMs}ms`
  backgroundLayers.value = prepareLoginBackgroundLayer(baseLayers, nextUrl)
  backgroundCrossfadeStartedAt.value = performance.now()
  isBackgroundCrossfading.value = true
  // 让隐藏槽位先完成一次绘制，角色交换后 CSS 过渡才会真正从 opacity 0 起步，否则会瞬切。
  requestAnimationFrame(() => {
    backgroundLayers.value = activateLoginBackgroundLayer(backgroundLayers.value)
    backgroundCrossfadeTimer = window.setTimeout(() => {
      backgroundLayers.value = settleLoginBackgroundLayers(backgroundLayers.value)
      isBackgroundCrossfading.value = false
      contentCrossfadeDuration.value = undefined
      backgroundCrossfadeTimer = null
    }, durationMs)
  })
}

// 切换期保留上一张背景的渲染状态，避免图片合成层重建时露出透明底。
function activateBackgroundImage(nextIndex: number, startedAt = performance.now()) {
  // 详情页满铺场景优先：轮播不得把当前媒体的图换成用户壁纸。
  if (contentBackdropSceneActive.value) return
  if (nextIndex === activeImageIndex.value) return

  clearBackgroundCrossfadeTimer()
  contentCrossfadeDuration.value = undefined
  backgroundLayers.value = prepareLoginBackgroundLayer(backgroundLayers.value, backgroundImages.value[nextIndex] ?? '')
  previousImageIndex.value = activeImageIndex.value
  isBackgroundCrossfading.value = true
  backgroundCrossfadeStartedAt.value = startedAt
  activeImageIndex.value = nextIndex
  backgroundLayers.value = activateLoginBackgroundLayer(backgroundLayers.value)
  const remainingDuration = Math.max(0, BACKGROUND_CROSSFADE_DURATION_MS - (performance.now() - startedAt))
  backgroundCrossfadeTimer = window.setTimeout(() => {
    previousImageIndex.value = null
    isBackgroundCrossfading.value = false
    backgroundLayers.value = settleLoginBackgroundLayers(backgroundLayers.value)
    backgroundCrossfadeTimer = null
  }, remainingDuration)
}

let contentBackdropCommitToken = 0
/** 满铺图是环境底图、3 秒后才淡入；推迟取数把首屏带宽先让给海报。 */
const CONTENT_BACKDROP_DEFER_MS = 700
let contentBackdropDeferTimer: number | null = null
let contentBackdropDeferResolve: ((stillCurrent: boolean) => void) | null = null

/** 立即作废延迟窗口：清定时器并把等待方以「已失效」唤醒，不留下挂起的 Promise。 */
function cancelContentBackdropDefer() {
  if (contentBackdropDeferTimer !== null) {
    window.clearTimeout(contentBackdropDeferTimer)
    contentBackdropDeferTimer = null
  }

  const resolvePending = contentBackdropDeferResolve
  contentBackdropDeferResolve = null
  resolvePending?.(false)
}

/** 延迟窗口内若已换片或离开页面，回执立即作废，不再发起预载。 */
function waitContentBackdropDefer(token: number) {
  // 同一时刻只允许一个延迟窗口，连续切片不会堆出多个定时器并发预载。
  cancelContentBackdropDefer()

  return new Promise<boolean>(resolve => {
    contentBackdropDeferResolve = resolve
    contentBackdropDeferTimer = window.setTimeout(() => {
      contentBackdropDeferTimer = null
      contentBackdropDeferResolve = null
      resolve(token === contentBackdropCommitToken)
    }, CONTENT_BACKDROP_DEFER_MS)
  })
}

/** 从详情页满铺图退回用户壁纸；没有可用壁纸时保持现状，绝不切到空背景。 */
function revertContentBackdropScene() {
  cancelContentBackdropDefer()
  if (!contentBackdropSceneActive.value) return

  const wallpaperUrl = backgroundImages.value[activeImageIndex.value] ?? ''
  if (!wallpaperUrl) return

  contentBackdropCommitToken += 1
  committedContentBackdrop.value = ''
  committedContentBackdropKind.value = 'backdrop'
  crossfadeBackgroundScene(wallpaperUrl, CONTENT_BACKDROP_CROSSFADE_DURATION_MS)
}

/**
 * 详情页满铺图与用户壁纸之间的双向切换：一律先解码再提交，走同一套双槽位交叉淡化。
 * 任何时刻都保留一张可见背景，加载失败则维持当前场景，绝不切到空图。
 */
watch(
  () => (shouldRenderContentBackdrop.value ? contentBackdropUrl.value : ''),
  async url => {
    // 详情页之间跳转时新页面先注册再卸载旧页面；注册空窗期不能退回壁纸，否则会多闪一次。
    if (!url && isContentFocusRoute.value && isGlassTheme.value && isDarkTheme.value) return

    if (!url) {
      revertContentBackdropScene()
      return
    }

    if (url === committedContentBackdrop.value) return

    const token = ++contentBackdropCommitToken
    // 先把首屏带宽让给海报：延迟窗口内换片或离开页面时回执失效，不再发起预载。
    const stillCurrent = await waitContentBackdropDefer(token)
    if (!stillCurrent) return

    const ready = await preloadImage(url)
    // 期间又换了图或离开了详情页，丢弃这次迟到的结果。
    if (token !== contentBackdropCommitToken) return
    // 解码失败保持当前场景，不回退到空背景。
    if (!ready) return

    committedContentBackdrop.value = url
    committedContentBackdropKind.value = contentBackdropKind.value
    crossfadeBackgroundScene(url, CONTENT_BACKDROP_CROSSFADE_DURATION_MS)
  },
)

// 壁纸晚于详情页图就绪时补一次回退，避免离开详情页后停在上一张海报上。
watch(
  () => backgroundImages.value[activeImageIndex.value] ?? '',
  wallpaperUrl => {
    if (!wallpaperUrl || shouldRenderContentBackdrop.value) return
    revertContentBackdropScene()
  },
)

// 获取背景图片列表；只有选出实际可用的首图后才提交到可见状态。
async function fetchBackgroundImages() {
  backgroundRequestController?.abort()
  const controller = new AbortController()
  backgroundRequestController = controller
  try {
    const member =
      isLogin.value &&
      (userStore.superUser || userStore.permissions?.library === true) &&
      globalSettingsStore.get('WALLPAPER') === 'mediaserver'
    const options = { signal: controller.signal, timeout: 10_000, feedback: 'silent' as const }
    // 旧后端没有成员壁纸入口，沿用现有登录壁纸。匿名请求始终只读公共来源。
    const request = member
      ? api.get<string[], string[]>('/mediaserver/wallpapers', options).catch(error => {
          if (controller.signal.aborted || error?.response?.status !== 404) throw error
          return api.get<string[], string[]>('/login/wallpapers', options)
        })
      : api.get<string[], string[]>('/login/wallpapers', options)
    const [images] = await Promise.all([request, globalSettingsStore.initialize()])
    return member ? images.map(url => localResource(url) || url) : images
  } finally {
    if (backgroundRequestController === controller) backgroundRequestController = null
  }
}

/** 仅提前加载当前图的下一项，不建立全目录预载队列。 */
function preloadNextBackgroundImage() {
  if (!allowsBackgroundRotation.value || backgroundImages.value.length <= 1) return
  const nextIndex = (activeImageIndex.value + 1) % backgroundImages.value.length
  void preloadBackgroundCandidate(backgroundImages.value[nextIndex])
}

function cancelNextBackgroundPreload() {
  const idleWindow = window as typeof window & {
    cancelIdleCallback?: (handle: number) => void
  }
  if (backgroundPreloadIdleHandle !== null) {
    idleWindow.cancelIdleCallback?.(backgroundPreloadIdleHandle)
    backgroundPreloadIdleHandle = null
  }
  if (backgroundPreloadTimer !== null) {
    window.clearTimeout(backgroundPreloadTimer)
    backgroundPreloadTimer = null
  }
}

/** 首屏稳定后才预备轮播候选，避免第二张完整壁纸与 Dashboard 和首张纹理争抢资源。 */
function scheduleNextBackgroundPreload() {
  cancelNextBackgroundPreload()
  if (!allowsBackgroundRotation.value || backgroundImages.value.length <= 1 || document.getElementById('loading-bg')) {
    return
  }

  const idleWindow = window as typeof window & {
    requestIdleCallback?: (callback: IdleRequestCallback, options?: IdleRequestOptions) => number
  }
  if (typeof idleWindow.requestIdleCallback === 'function') {
    backgroundPreloadIdleHandle = idleWindow.requestIdleCallback(
      () => {
        backgroundPreloadIdleHandle = null
        preloadNextBackgroundImage()
      },
      { timeout: 3000 },
    )
    return
  }

  backgroundPreloadTimer = window.setTimeout(() => {
    backgroundPreloadTimer = null
    preloadNextBackgroundImage()
  }, 1200)
}

/** 玻璃壁纸以一次匿名解码同时完成可读性和 tone 分析，失败时仍允许 CSS 回退。 */
async function preloadBackgroundCandidate(imageUrl: string) {
  recordGlassLaunchTiming('wallpaper-source-requested', imageUrl)
  if (!isGlassTheme.value) return preloadImage(imageUrl)

  let opticalUrl = getOpticalBackgroundImage(imageUrl)
  let tone = await loadGlassWallpaperTone(opticalUrl)
  if (!tone.corsReady && isLogin.value) {
    const proxyUrl = getDisplayImageUrl(imageUrl, true)
    if (proxyUrl !== opticalUrl) {
      const proxyTone = await loadGlassWallpaperTone(proxyUrl)
      if (proxyTone.corsReady) {
        opticalUrl = proxyUrl
        tone = proxyTone
      }
    }
  }
  backgroundToneProfiles.value = {
    ...backgroundToneProfiles.value,
    [imageUrl]: tone.profile,
  }
  if (tone.corsReady) {
    // DOM、tone 与 renderer 共享完全相同的像素源，避免首屏重复下载和解码。
    backgroundDisplayImages.value = {
      ...backgroundDisplayImages.value,
      [imageUrl]: opticalUrl,
    }
    backgroundCorsReady.value = {
      ...backgroundCorsReady.value,
      [imageUrl]: true,
    }
    recordGlassLaunchTiming('wallpaper-source-ready', imageUrl)
    return true
  }

  backgroundDisplayImages.value = {
    ...backgroundDisplayImages.value,
    [imageUrl]: imageUrl,
  }
  backgroundCorsReady.value = {
    ...backgroundCorsReady.value,
    [imageUrl]: false,
  }

  const ready = await preloadImage(imageUrl)
  recordGlassLaunchTiming(ready ? 'wallpaper-source-ready' : 'wallpaper-source-failed', imageUrl)
  return ready
}

// 背景图片轮换函数
async function rotateBackgroundImage() {
  if (!allowsBackgroundRotation.value || backgroundImages.value.length <= 1) return

  const requestVersion = ++backgroundRotationVersion
  const activeIndex = activeImageIndex.value
  for (let offset = 1; offset < backgroundImages.value.length; offset += 1) {
    if (!allowsBackgroundRotation.value || requestVersion !== backgroundRotationVersion) return

    const nextIndex = (activeIndex + offset) % backgroundImages.value.length
    const nextImage = backgroundImages.value[nextIndex]
    let opticalRevision = 0
    try {
      if (!(await preloadBackgroundCandidate(nextImage))) continue
      const opticalImage = shouldRenderGlassOpticalLayer.value
        ? getPreparedOpticalBackgroundImage(nextImage)
        : undefined
      if (opticalImage) {
        const preparation = await prepareOpticalWallpaper(opticalImage)
        opticalRevision = preparation.revision
        if (!preparation.ready) continue
      }
      const imagesReady = await preloadBackgroundRotationImages({
        displayUrl: isGlassTheme.value ? getPreparedBackgroundImage(nextImage) : nextImage,
        opticalUrl: opticalImage,
        preload: preloadImage,
      })
      if (!imagesReady) continue
      if (!allowsBackgroundRotation.value || requestVersion !== backgroundRotationVersion) return

      if (opticalImage) {
        if (!(await requestOpticalWallpaperActivation(nextIndex, opticalRevision))) continue
      } else {
        activateBackgroundImage(nextIndex)
      }
      scheduleNextBackgroundPreload()
      return
    } finally {
      if (opticalRevision > 0) cancelOpticalWallpaperTransaction(opticalRevision)
    }
  }

  if (requestVersion === backgroundRotationVersion && backgroundRecoveryAttemptedVersion !== backgroundLoadVersion) {
    stopBackgroundRotation()
    const recoveryVersion = ++backgroundLoadVersion
    backgroundRecoveryAttemptedVersion = recoveryVersion
    void loadBackgroundImages(recoveryVersion)
  }
}

// 停止轮询并使已经发起的下一图准备失效，避免非活动状态收到迟到提交。
function stopBackgroundRotation() {
  backgroundRotationVersion += 1
  cancelNextBackgroundPreload()
  removeBackgroundTimer('background-rotation')
  cancelOpticalWallpaperTransaction()
}

function clearBackgroundRotationGrace() {
  if (backgroundRotationGraceTimer !== null) {
    window.clearTimeout(backgroundRotationGraceTimer)
    backgroundRotationGraceTimer = null
  }
}

function startBackgroundRotationGrace() {
  if (backgroundRotationGraceActive.value) return

  backgroundRotationGraceActive.value = true
  clearBackgroundRotationGrace()
  backgroundRotationGraceTimer = window.setTimeout(() => {
    backgroundRotationGraceTimer = null
    backgroundRotationGraceActive.value = false
  }, BACKGROUND_ROTATION_GRACE_MS)
}

// 开始背景图片轮换
function startBackgroundRotation() {
  stopBackgroundRotation()

  if (allowsBackgroundRotation.value && backgroundImages.value.length > 1) {
    scheduleNextBackgroundPreload()
    // 隐藏页面也允许在有界宽限期内轮换，回调自身会再次核对生命周期。
    addBackgroundTimer('background-rotation', () => void rotateBackgroundImage(), backgroundRotationIntervalMs.value, {
      runInBackground: true,
      skipInitialRun: true, // 不需要立即执行
    })
  }
}

watch(
  appActivityState,
  (state, previousState) => {
    if (state === 'active') {
      if (nativeTransportAvailable && isLogin.value && (previousState === 'passive' || previousState === 'suspended')) {
        offlineStatus.requestConnectionCheck()
      }
      clearBackgroundRotationGrace()
      backgroundRotationGraceActive.value = false
      return
    }

    if (state === 'idle') {
      clearBackgroundRotationGrace()
      backgroundRotationGraceActive.value = false
      return
    }

    if (previousState === 'active') startBackgroundRotationGrace()
  },
  { flush: 'sync' },
)

watch(allowsBackgroundRotation, allowsRotation => {
  resetBackgroundCrossfade()

  if (allowsRotation) {
    startBackgroundRotation()
  } else {
    stopBackgroundRotation()
  }
})

watch(backgroundRotationIntervalMs, () => {
  if (backgroundImages.value.length > 1) startBackgroundRotation()
})

// 停止玻璃背景图加载、重试和轮播。
function stopBackgroundLoading() {
  backgroundLoadVersion += 1
  backgroundRequestController?.abort()
  backgroundRequestController = null

  if (backgroundRetryTimer) {
    window.clearTimeout(backgroundRetryTimer)
    backgroundRetryTimer = null
  }

  resetBackgroundCrossfade()
  stopBackgroundRotation()
}

// 初始化登录后的全局设置和用户设置状态。
async function initializeAuthenticatedState() {
  if (!isLogin.value) return
  const session = getSessionSignal()

  // 登录态已确定时就按本地缓存提前注册并加载上次的助手形象，与下面的设置请求并行，
  // 不必等布局和 Agent 入口挂载。按需导入，未登录页面不加载这部分代码。
  if (userStore.superUser || userStore.permissions?.agent === true)
    import('@/stores/agentPet')
      .then(({ primeAgentPetFromCache }) => {
        if (!session.aborted) return primeAgentPetFromCache()
      })
      .catch(error => console.warn('[agent-pet] 提前加载形象失败', error))

  try {
    globalLoadingStateManager.setLoadingState('global-settings', true)
    // 恢复持久化会话时同步最新授权，只有缺少用户快照时才恢复管理员落点。
    const missingUser = userStore.userID < 0
    const recoveredUser = (await userStore.ensureCurrentUserLoaded()) && missingUser
    if (session.aborted) return
    await globalSettingsStore.initialize()
    if (session.aborted) return
    await globalSettingsStore.loadUserSettings()
    if (session.aborted) return
    if (recoveredUser && userStore.superUser && route.path === '/apps') {
      const savedTarget = authStore.originalPath
      if (
        savedTarget &&
        savedTarget !== '/' &&
        savedTarget !== '/apps' &&
        router.resolve(savedTarget).path !== '/login'
      ) {
        authStore.setOriginalPath(null)
        void router.replace(savedTarget)
      } else if (route.redirectedFrom?.path === '/') {
        void router.replace('/dashboard')
      }
    }
    // 清理站点数据后本地外观设置会丢失，这里用服务端副本恢复用户选择；
    // 本地已有设置时该调用直接返回，不会覆盖当前会话外观。
    await Promise.all([restoreThemeCustomizerSettingsFromServer(vuetifyTheme)]).catch(error => {
      console.warn('[Theme] 从服务端恢复外观设置失败', error)
    })
    if (session.aborted) return
    await Promise.all([loadMediaSources(), loadModuleCatalog(), loadStorageCatalog()])
  } finally {
    globalLoadingStateManager.setLoadingState('global-settings', false)
  }
}

/** 等待首路由、首屏基础数据和首张壁纸完成，再交接给已渲染的应用外壳。 */
async function waitForInitialContentReady() {
  const contentReady = (async () => {
    await initialRouteReadyPromise
    // 背景和设置可在启动屏退场后继续完成，截止时间只约束对外壳交接的等待。
    if (initialBackgroundLoadPromise) await initialBackgroundLoadPromise
    await initializeAuthenticatedState().catch(error => {
      console.warn('[Launch] Authenticated state initialization failed', error)
    })
    await globalLoadingStateManager.waitForAllComplete(getRemainingLaunchBudget())
    await nextTick()
    await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()))
  })()
  await waitForLaunchTask(contentReady, getRemainingLaunchBudget(), 'Initial content')
}

// 延迟初始化登录态数据，避开登录成功后的即时路由跳转窗口。
function scheduleAuthenticatedStateInitialization() {
  if (authenticatedStateTimer) {
    window.clearTimeout(authenticatedStateTimer)
  }

  // 登录后会立刻发生路由切换，稍后再拉取设置可避开导航中止请求。
  authenticatedStateTimer = window.setTimeout(() => {
    authenticatedStateTimer = null
    initializeAuthenticatedState()
  }, 150)
}

// 添加logo动画效果并延迟移除加载界面
async function animateAndRemoveLoader() {
  const loadingBg = document.querySelector('#loading-bg') as HTMLElement
  if (loadingBg) {
    // 只收掉启动内容，背景层保持实色直到节点被移除，避免底部 safe area 先透出页面内容。
    loadingBg.classList.add('loading-complete')
    await new Promise<void>(resolve => {
      window.setTimeout(() => {
        removeEl('#loading-bg')

        // 启动阶段的根节点锁定只在 loader 存在时生效，移除后恢复正常页面与弹窗布局。
        document.documentElement.removeAttribute('data-launch-loading')
        document.documentElement.style.removeProperty('overflow')
        document.body.style.removeProperty('overflow')
        completeLaunchLoading()
        recordGlassLaunchTiming('loader-removed')
        scheduleNextBackgroundPreload()
        resolve()
      }, LAUNCH_EXIT_DURATION_MS)
    })
  } else {
    completeLaunchLoading()
    recordGlassLaunchTiming('loader-removed')
    scheduleNextBackgroundPreload()
  }
}

// 检查PWA状态并移除加载界面
async function removeLoadingWithStateCheck() {
  try {
    // 设置各个组件的加载状态
    globalLoadingStateManager.setLoadingState('pwa-state', true)

    // 静默检查PWA状态恢复，但不能让恢复异常或慢请求挡住应用外壳。
    const pwaController = (
      window as Window & {
        /** 宿主可选的状态恢复钩子；启动预算到期后不阻塞外壳。 */
        pwaStateController?: { waitForStateRestore?: () => unknown }
      }
    ).pwaStateController
    if (pwaController?.waitForStateRestore) {
      const restoreState = pwaController.waitForStateRestore.bind(pwaController)
      await waitForLaunchTask(Promise.resolve().then(restoreState), getRemainingLaunchBudget(), 'PWA state restore')
    }
    globalLoadingStateManager.setLoadingState('pwa-state', false)

    // PWA/App 模式会影响布局和底部导航，必须在启动屏退场前稳定下来。
    await waitForLaunchTask(initializePWA(), getRemainingLaunchBudget(), 'PWA detection')

    // 首屏基础数据和首张壁纸完成后再交接给应用外壳，避免先露出纯背景。
    await waitForInitialContentReady()

    // 快速缓存命中时至少保留短暂的稳定画面，避免 iOS 只闪过一帧。
    await waitForMinimumLaunchVisibility()

    // 移除加载界面
    await animateAndRemoveLoader()

    // 检查未读消息
    if (isLogin.value) {
      checkAndEmitUnreadMessages()
    }
  } catch (error) {
    console.warn('[Launch] State checks failed; revealing the application shell', error)
    globalLoadingStateManager.reset()
    await animateAndRemoveLoader()
  }
}

/** 只提交当前配置仍有效的可用壁纸；关闭壁纸的空列表立即清空，不进入失败重试。 */
async function loadBackgroundImages(loadVersion: number, retryCount = 0) {
  const maxRetries = 3
  try {
    const images = resolveBackgroundCandidateOrder(await fetchBackgroundImages())
    if (loadVersion !== backgroundLoadVersion) return
    if (images.length === 0) {
      backgroundImages.value = []
      activeImageIndex.value = 0
      resetBackgroundCrossfade()
      stopBackgroundRotation()
      return
    }

    const firstAvailableIndex = await findFirstAvailableBackground({
      urls: images,
      canContinue: () => loadVersion === backgroundLoadVersion,
      preload: preloadBackgroundCandidate,
    })
    if (firstAvailableIndex === null) throw new Error('没有可用的登录壁纸')
    if (loadVersion !== backgroundLoadVersion) return

    const currentImage = activeBackgroundImage.value
    const currentIndex = images.indexOf(currentImage)
    backgroundImages.value = images
    activeImageIndex.value = currentIndex >= 0 ? currentIndex : firstAvailableIndex
    backgroundRecoveryAttemptedVersion = -1
    resetBackgroundCrossfade()
    recordGlassLaunchTiming('wallpaper-committed', activeBackgroundImage.value)
    startBackgroundRotation()
  } catch (error: unknown) {
    if (loadVersion !== backgroundLoadVersion) return
    const isAbortError =
      typeof error === 'object' &&
      error !== null &&
      (('name' in error && error.name === 'AbortError') || ('code' in error && error.code === 'ERR_CANCELED'))
    if (retryCount < maxRetries) {
      const baseDelay = isAbortError ? 1000 : 3000
      const retryDelay = Math.min(baseDelay * Math.pow(2, retryCount), 10000)
      backgroundRetryTimer = window.setTimeout(() => {
        backgroundRetryTimer = null
        if (loadVersion === backgroundLoadVersion) {
          void loadBackgroundImages(loadVersion, retryCount + 1)
        }
      }, retryDelay)
    }
  }
}

// 主题明暗、玻璃材质与已保存的壁纸来源共用加载代次，切换为不展示壁纸的主题或关闭壁纸时立即撤销可见层和在途提交
watch(
  [
    shouldLoadBackgroundImages,
    isLogin,
    () => globalSettingsStore.get('WALLPAPER'),
    () => globalSettingsStore.get('WALLPAPER_IMAGE_URL'),
    () => globalSettingsStore.get('CUSTOMIZE_WALLPAPER_API_URL'),
  ],
  ([shouldLoad, token], previous) => {
    stopBackgroundLoading()
    // 退出或切换账号时立即清除上一个成员的可见壁纸及过渡层。
    if (token !== previous?.[1]) {
      backgroundImages.value = []
      backgroundDisplayImages.value = {}
      backgroundCorsReady.value = {}
      backgroundToneProfiles.value = {}
      activeImageIndex.value = 0
      resetBackgroundCrossfade()
    }
    if (shouldLoad && globalSettingsStore.get('WALLPAPER') !== '') {
      const loadPromise = loadBackgroundImages(backgroundLoadVersion)
      if (!initialBackgroundLoadPromise) initialBackgroundLoadPromise = loadPromise
    } else {
      backgroundImages.value = []
      activeImageIndex.value = 0
      resetBackgroundCrossfade()
    }
  },
  { immediate: true },
)

watch(isGlassTheme, enabled => {
  if (!enabled) return

  void Promise.all(
    renderedBackgroundLayers.value.filter(layer => layer.url).map(layer => preloadBackgroundCandidate(layer.url)),
  )
})

onMounted(async () => {
  // 移除URL中的时间戳参数
  const url = new URL(window.location.href)
  if (url.searchParams.has('_t')) {
    url.searchParams.delete('_t')
    const newUrl = url.pathname + url.search + url.hash
    window.history.replaceState(null, '', newUrl)
  }

  // 配置 ApexCharts
  configureApexChartsTheme()

  // 初始化data-theme属性
  updateHtmlThemeAttribute(globalTheme.name.value)

  // 玻璃样式静态加载，切换明暗不增删样式表。
  applyStoredThemeCustomizerAppearance(vuetifyTheme)
  updateHtmlThemeAttribute(globalTheme.name.value)

  // 监听主题变化
  watch(
    () => [globalTheme.name.value, globalTheme.current.value.dark] as const,
    ([newTheme]) => {
      // 更新HTML主题属性
      updateHtmlThemeAttribute(newTheme)
      // 重新配置ApexCharts以适应新主题
      configureApexChartsTheme()
    },
  )

  prefersColorSchemeMediaQuery = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null
  prefersColorSchemeMediaQuery?.addEventListener('change', handleSystemThemeChange)
  document.addEventListener('visibilitychange', handleVisibilityThemeSync)
  window.addEventListener('pageshow', handlePageShowThemeSync)
  window.addEventListener('focus', handlePageShowThemeSync)

  // 使用优化后的加载界面移除逻辑
  ensureRenderComplete(() => {
    nextTick(removeLoadingWithStateCheck)
  })
  // 控制台彩蛋问候与 Konami 秘籍礼花。
  printConsoleEasterEgg()
  Mousetrap.bind(KONAMI_SEQUENCE, () => {
    triggerEasterEggBurst()
  })
  // 启动心跳
  if (isLogin.value) {
    serverConnectionProbe.startHeartbeat()
  }

  // 登录状态可能在当前单页会话中变化，这里按需补齐登录后初始化和心跳。
  watch(isLogin, loggedIn => {
    if (loggedIn) {
      serverConnectionProbe.startHeartbeat()
      scheduleAuthenticatedStateInitialization()
    } else {
      if (authenticatedStateTimer) {
        window.clearTimeout(authenticatedStateTimer)
        authenticatedStateTimer = null
      }
      serverConnectionProbe.stopHeartbeat()
      offlineStatus.markServerOnline()
    }
  })
})

onUnmounted(() => {
  Mousetrap.unbind(KONAMI_SEQUENCE)
  window.removeEventListener(BROWSER_PUSH_REVOKE_WARNING_EVENT, showBrowserPushRevocationWarning)
  // 清除背景轮换定时器
  stopBackgroundLoading()
  cancelContentBackdropDefer()
  clearBackgroundRotationGrace()
  if (authenticatedStateTimer) {
    window.clearTimeout(authenticatedStateTimer)
    authenticatedStateTimer = null
  }
  // 停止心跳
  serverConnectionProbe.stopHeartbeat()
  prefersColorSchemeMediaQuery?.removeEventListener('change', handleSystemThemeChange)
  prefersColorSchemeMediaQuery = null
  document.removeEventListener('visibilitychange', handleVisibilityThemeSync)
  window.removeEventListener('pageshow', handlePageShowThemeSync)
  window.removeEventListener('focus', handlePageShowThemeSync)
})
</script>

<template>
  <div
    class="app-wrapper"
    :class="{
      'app-wrapper--background-transition': isBackgroundCrossfading,
      'app-wrapper--content-focus': contentBackdropSceneActive,
      'app-wrapper--decorative-motion-paused': !allowsDecorativeMotion,
      'app-wrapper--login-glass-high':
        isLoginWallpaperRoute && loginVisualProfile === 'glass' && opticalQuality !== 'css',
      'app-wrapper--login-wallpaper': isLoginWallpaperRoute,
      'app-wrapper--render-throttled': isRenderThrottled,
    }"
    :data-app-activity-state="appActivityState"
    :data-content-backdrop="contentBackdropSceneActive ? committedContentBackdropKind : undefined"
    :style="{ '--background-crossfade-duration': contentCrossfadeDuration }"
  >
    <!-- 登录页与业务页面共用玻璃动态壁纸场景。 -->
    <div
      v-if="(shouldLoadBackgroundImages && backgroundImages.length > 0) || contentBackdropSceneActive"
      class="background-container"
      :class="{
        'is-glass-theme': shouldUseGlassBackgroundTreatment,
      }"
    >
      <div
        v-for="layer in renderedBackgroundLayers"
        :key="layer.key"
        class="background-image"
        :class="layer.role"
        :style="getBackgroundLayerStyle(layer)"
      >
        <img
          v-if="getBackgroundLayerImageSource(layer)"
          class="background-image__source"
          :crossorigin="getBackgroundLayerCrossOrigin(layer)"
          :src="getBackgroundLayerImageSource(layer)"
          alt=""
          aria-hidden="true"
          draggable="false"
        />
      </div>
    </div>
    <!-- 页面内容 -->
    <VApp
      :class="{ 'app-shell--login-wallpaper': isLoginWallpaperRoute }"
      :data-login-visual-profile="isLoginWallpaperRoute ? loginVisualProfile : undefined"
    >
      <GlassOpticalLayer
        v-if="shouldRenderGlassOpticalLayer"
        :presentation-ready="isInitialRouteReady"
        :appearance="effectiveGlassSettings.glassAppearance"
        :deformation-strength="opticalDeformationStrength"
        :dynamics-mode="effectiveGlassSettings.glassDynamicsMode"
        :flow-strength="opticalFlowStrength"
        :light-scheme="!globalTheme.current.value.dark"
        :quality="opticalQuality === 'high' ? 'high' : 'balanced'"
        :reflection-strength="opticalReflectionStrength"
        :transparency-strength="opticalTransparencyStrength"
        :transmission-strength="opticalTransmissionStrength"
        :translation-strength="opticalTranslationStrength"
        :route-key="route.fullPath"
        :tint-color="glassMaterialTintColor"
        :transition-duration="BACKGROUND_CROSSFADE_DURATION_MS"
        :transition-started-at="backgroundCrossfadeStartedAt"
        :wallpaper-url="activeOpticalBackgroundImage"
        :previous-wallpaper-url="previousOpticalBackgroundImage"
        :pending-wallpaper-url="pendingOpticalBackgroundImage"
        :pending-wallpaper-revision="pendingOpticalWallpaperRevision"
        :activate-wallpaper-revision="activateOpticalWallpaperRevision"
        @wallpaper-activation-failed="handleOpticalWallpaperActivationFailed"
        @wallpaper-activated="handleOpticalWallpaperActivated"
        @wallpaper-preparation-failed="handleOpticalWallpaperPreparationFailed"
        @wallpaper-prepared="handleOpticalWallpaperPrepared"
      />
      <RouterView />
      <NativeNavigationHost v-if="nativeTransportAvailable" />
      <!-- 全局共享弹窗入口，列表与卡片按需在这里挂载业务弹窗。 -->
      <SharedDialogHost />
      <!-- 原生容器已安装为 App，无需再提示安装 PWA；桥接降级时也不展示。 -->
      <PWAInstallPrompt v-if="!nativeTransportAvailable" />
      <!-- GitHub Token 一次性设置提示 -->
      <GithubTokenPrompt />
      <!-- 节日彩蛋与 Konami 礼花层，仅在命中节日或主动触发时按需加载；年度报告独立舞台屏蔽叠加 -->
      <HolidayEffectLayer v-if="shouldMountHolidayLayer" :allows-motion="allowsDecorativeMotion" />
    </VApp>
  </div>
</template>

<style lang="scss">
/* 全局样式 */
.app-wrapper {
  position: relative;
  inline-size: 100%;
  min-block-size: 100vh;
}

.background-container {
  position: fixed;
  z-index: 0;
  overflow: hidden;
  block-size: 100%;
  inline-size: 100%;
  inset-block-start: 0;
  inset-inline-start: 0;
}

// 登录内容与壁纸进入同一文档弹性合成上下文；sticky 仍保持普通滚动时的 viewport 锁定。
.app-wrapper--login-wallpaper .background-container {
  position: sticky;
  block-size: 100dvh;
  margin-block-end: -100dvh;
  inset-block-start: 0;
}

.background-image {
  position: absolute;
  background-position: center;
  background-repeat: no-repeat;
  background-size: cover;
  block-size: 100%;
  inline-size: 100%;
  inset-block-start: 0;
  inset-inline-start: 0;
  opacity: 0;
  transition:
    opacity var(--background-crossfade-duration, 1.5s) ease,
    filter var(--background-crossfade-duration, 1.5s) ease,
    background-position var(--background-crossfade-duration, 1.5s) ease;

  // 详情页压暗专用层：渐变常驻，场景切换只改 opacity，避免 background 不可过渡造成硬切。
  &::before {
    position: absolute;
    // ::before 在 img 之前参与绘制，必须提层才能盖住 background-image__source。
    z-index: 1;
    block-size: 100%;
    inline-size: 100%;
    inset: 0;
    content: '';
    opacity: 0;
    pointer-events: none;
    transition: opacity var(--background-crossfade-duration, 1.5s) ease;
  }

  &::after {
    position: absolute;
    background: linear-gradient(rgba(0, 0, 0, 30%) 0%, rgba(0, 0, 0, 60%) 100%);
    block-size: 100%;
    content: '';
    inline-size: 100%;
    inset-block-start: 0;
    inset-inline-start: 0;
    transition: opacity var(--background-crossfade-duration, 1.5s) ease;
  }

  &.active {
    z-index: 2;
    opacity: 1;
  }

  &.previous {
    z-index: 1;
  }
}

.background-image__source {
  position: absolute;
  display: block;
  block-size: 100%;
  inline-size: 100%;
  inset: 0;
  object-fit: cover;
  pointer-events: none;
}

.background-container.is-glass-theme .background-image.active,
.background-container.is-glass-theme .background-image.previous {
  filter: brightness(var(--glass-wallpaper-brightness, 0.86)) saturate(0.95) contrast(1.02);
}

.background-container.is-glass-theme .background-image.active {
  opacity: 0.94;
}

.background-container.is-glass-theme .background-image.active::after,
.background-container.is-glass-theme .background-image.previous::after {
  background:
    radial-gradient(circle at 50% 18%, transparent 24%, rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 12%) 100%),
    linear-gradient(
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 10%) 0%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 30%) 100%
    );
}

html[data-glass-appearance='tinted'] .background-container.is-glass-theme .background-image.active,
html[data-glass-appearance='tinted'] .background-container.is-glass-theme .background-image.previous {
  filter: brightness(var(--glass-wallpaper-brightness, 0.85)) saturate(0.97) contrast(1.02);
}

html[data-glass-appearance='tinted'] .background-container.is-glass-theme .background-image.active {
  opacity: 0.93;
}

html[data-glass-appearance='tinted'] .background-container.is-glass-theme .background-image.active::after,
html[data-glass-appearance='tinted'] .background-container.is-glass-theme .background-image.previous::after {
  background:
    radial-gradient(circle at 50% 18%, transparent 22%, rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 14%) 100%),
    linear-gradient(
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 10%) 0%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 32%) 100%
    ),
    rgba(var(--glass-material-accent-rgb), 3%);
}

html[data-glass-appearance='frosted'] .background-container.is-glass-theme .background-image.active,
html[data-glass-appearance='frosted'] .background-container.is-glass-theme .background-image.previous {
  filter: brightness(var(--glass-wallpaper-brightness, 0.82)) saturate(0.9);
}

html[data-glass-appearance='frosted'] .background-container.is-glass-theme .background-image.active {
  opacity: 0.92;
}

html[data-glass-appearance='frosted'] .background-container.is-glass-theme .background-image.active::after,
html[data-glass-appearance='frosted'] .background-container.is-glass-theme .background-image.previous::after {
  background:
    linear-gradient(
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 24%) 0%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 48%) 100%
    ),
    rgba(var(--glass-material-rgb, 13, 14, 17), 8%);
}

// 浅色玻璃保持壁纸原貌，材质调色发生在玻璃内部；滤镜挂在图层节点以同时覆盖 CORS 与非 CORS 壁纸
html[data-glass-color-scheme='light'] .background-container.is-glass-theme {
  background-color: #eef1f7;
}

html[data-glass-color-scheme='light'] .background-container.is-glass-theme .background-image.active,
html[data-glass-color-scheme='light'] .background-container.is-glass-theme .background-image.previous {
  filter: var(--glass-light-wallpaper-filter, saturate(1.05) brightness(var(--glass-wallpaper-brightness, 1.01)));
  opacity: 1;
}

html[data-glass-color-scheme='light']
  .background-container.is-glass-theme
  :is(.background-image.active, .background-image.previous)
  .background-image__source {
  filter: none;
  opacity: 1;
  transform: none;
}

html[data-glass-color-scheme='light'] .background-container.is-glass-theme .background-image.active::after,
html[data-glass-color-scheme='light'] .background-container.is-glass-theme .background-image.previous::after {
  background: var(
    --glass-light-wallpaper-veil,
    linear-gradient(180deg, rgba(255, 255, 255, 0.3) 0%, rgba(255, 255, 255, 0.1) 100px, rgba(255, 255, 255, 0) 210px)
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   详情页满铺大海报（仅 /media 与 /music/*）
   图源由详情页注册进来替代全站壁纸；压暗到综合 0.30~0.40，只做环境底图。
   暗色三档统一到同一绝对曝光，避免用户切换 clear/tinted/frosted 时明暗跳变。
   --glass-wallpaper-brightness 是内联在 .background-image 自身上的，所以系数
   必须写在同一元素上，否则 var() 会按 fallback 解析导致系数失效。
   ───────────────────────────────────────────────────────────────────────── */

// 三档深色渐变的数值原样保留，但只按外观挂在 ::before 上：background 本身不可过渡，
// 让渐变常驻、场景切换仅淡入 opacity，进退详情页才都是渐变而不是首帧硬切。
// 深色 clear（默认）：0.86 × 0.62 ≈ 0.53
html:where(:not([data-glass-color-scheme='light']))
  .background-container.is-glass-theme
  .background-image:is(.active, .previous)::before {
  background:
    linear-gradient(
      180deg,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 34%) 0%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 30%) 16%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 44%) 58%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 62%) 100%
    ),
    linear-gradient(
      90deg,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 38%) 0%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 8%) 42%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 12%) 100%
    );
}

// 深色 tinted：0.85 × 0.63 ≈ 0.54
html[data-glass-appearance='tinted']:where(:not([data-glass-color-scheme='light']))
  .background-container.is-glass-theme
  .background-image:is(.active, .previous)::before {
  background:
    linear-gradient(
      180deg,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 34%) 0%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 30%) 16%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 46%) 58%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 64%) 100%
    ),
    linear-gradient(
      90deg,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 38%) 0%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 10%) 42%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 14%) 100%
    );
}

// 深色 frosted：0.82 × 0.65 ≈ 0.53
html[data-glass-appearance='frosted']:where(:not([data-glass-color-scheme='light']))
  .background-container.is-glass-theme
  .background-image:is(.active, .previous)::before {
  background:
    linear-gradient(
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 40%) 0%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 62%) 100%
    ),
    rgba(var(--glass-material-rgb, 13, 14, 17), 8%);
}

// 进入详情场景：压暗层淡入，原有浅遮罩同步淡出，最终仍是单层遮罩（数值与旧实现一致）。
html:where(:not([data-glass-color-scheme='light']))
  .app-wrapper--content-focus
  .background-container.is-glass-theme
  .background-image:is(.active, .previous)::before {
  opacity: 1;
}

html:where(:not([data-glass-color-scheme='light']))
  .app-wrapper--content-focus
  .background-container.is-glass-theme
  .background-image:is(.active, .previous)::after {
  opacity: 0;
}

// 深色 clear（默认）：0.86 × 0.62 ≈ 0.53
html:where(:not([data-glass-color-scheme='light']))
  .app-wrapper--content-focus
  .background-container.is-glass-theme
  .background-image:is(.active, .previous) {
  background-position: center 28%;
  filter: brightness(calc(var(--glass-wallpaper-brightness, 0.86) * 0.62)) saturate(0.8) contrast(0.98);
}

// 深色 tinted：0.85 × 0.63 ≈ 0.54
html[data-glass-appearance='tinted']:where(:not([data-glass-color-scheme='light']))
  .app-wrapper.app-wrapper--content-focus
  .background-container.is-glass-theme
  .background-image:is(.active, .previous) {
  background-position: center 28%;
  filter: brightness(calc(var(--glass-wallpaper-brightness, 0.85) * 0.63)) saturate(0.82) contrast(0.98);
}

// 深色 frosted：0.82 × 0.65 ≈ 0.53
html[data-glass-appearance='frosted']:where(:not([data-glass-color-scheme='light']))
  .app-wrapper.app-wrapper--content-focus
  .background-container.is-glass-theme
  .background-image:is(.active, .previous) {
  background-position: center 28%;
  filter: brightness(calc(var(--glass-wallpaper-brightness, 0.82) * 0.65)) saturate(0.84);
}

// 竖版海报兜底：满铺会被 cover 裁得只剩一条，改用大半径模糊当氛围底，形状失真反而不明显。
html:where(:not([data-glass-color-scheme='light']))
  .app-wrapper--content-focus[data-content-backdrop='poster']
  .background-container.is-glass-theme
  .background-image:is(.active, .previous) {
  background-position: center 24%;
  filter: brightness(calc(var(--glass-wallpaper-brightness, 0.86) * 0.5)) saturate(0.72) contrast(0.96) blur(24px);
}

// 音乐页方图 / 艺人纵向图：同理，模糊半径再大一档。
html:where(:not([data-glass-color-scheme='light']))
  .app-wrapper--content-focus[data-content-backdrop='square']
  .background-container.is-glass-theme
  .background-image:is(.active, .previous) {
  background-position: center 32%;
  // 方图多为高对比构图（放射线、大字）且会被放大数倍，压低对比并加大模糊，避免条纹在整页上形成噪声。
  filter: brightness(calc(var(--glass-wallpaper-brightness, 0.86) * 0.46)) saturate(0.62) contrast(0.9) blur(32px);
}

@media (prefers-reduced-transparency: reduce) {
  // 强遮罩同样常驻 ::before，!important 保留原有覆盖强度；只在 content-focus 淡入。
  html:not([data-glass-color-scheme='light'])
    .background-container.is-glass-theme
    .background-image:is(.active, .previous)::before {
    background: linear-gradient(
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 72%) 0%,
      rgba(var(--glass-wallpaper-shade-rgb, 7, 8, 10), 80%) 100%
    ) !important;
  }

  html:not([data-glass-color-scheme='light'])
    .app-wrapper--content-focus
    .background-container.is-glass-theme
    .background-image:is(.active, .previous) {
    filter: brightness(calc(var(--glass-wallpaper-brightness, 0.86) * 0.3)) saturate(0.6) contrast(0.96) !important;
  }

  html:not([data-glass-color-scheme='light'])
    .app-wrapper--content-focus
    .background-container.is-glass-theme
    .background-image:is(.active, .previous)::before {
    opacity: 1 !important;
  }
}

.app-wrapper--decorative-motion-paused {
  .login-logo,
  .login-logo-wrapper,
  .login-logo-wrapper::before,
  .login-title,
  .login-subtitle {
    animation-play-state: paused !important;
  }
}

/* 登录页壁纸在 VApp 外层渲染，登录页 VApp 需要透明才能露出壁纸。 */
.app-shell--login-wallpaper.v-application {
  background: transparent !important;
}
</style>
