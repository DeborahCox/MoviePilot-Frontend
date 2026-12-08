import { computed, readonly, ref } from 'vue'

/** 详情页满铺背景的图片类型，决定取景与模糊策略。 */
export type ContentBackdropKind = 'backdrop' | 'poster' | 'square'

const url = ref('')
const kind = ref<ContentBackdropKind>('backdrop')

/** 详情页注册自己的满铺背景；App 外壳据此决定是否用当前媒体的图替代全站壁纸。 */
export function setContentBackdrop(sourceUrl: string, sourceKind: ContentBackdropKind) {
  url.value = sourceUrl
  kind.value = sourceKind
}

/** 只清掉自己注册的那张图，避免后挂载的详情页误清前一个页面的注册。 */
export function clearContentBackdrop(sourceUrl?: string) {
  if (sourceUrl && url.value !== sourceUrl) return
  url.value = ''
  kind.value = 'backdrop'
}

export const contentBackdropUrl = readonly(url)
export const contentBackdropKind = readonly(kind)
export const hasContentBackdrop = computed(() => Boolean(url.value))
