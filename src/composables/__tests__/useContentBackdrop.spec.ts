import {
  clearContentBackdrop,
  contentBackdropKind,
  contentBackdropUrl,
  hasContentBackdrop,
  setContentBackdrop,
} from '@/composables/useContentBackdrop'
import { beforeEach, describe, expect, it } from 'vitest'

describe('useContentBackdrop', () => {
  beforeEach(() => {
    // 模块级单例：每个用例前清空，避免注册状态串场。
    clearContentBackdrop()
  })

  it('exposes the registered url and kind', () => {
    setContentBackdrop('https://img.example/backdrop.jpg', 'poster')

    expect(contentBackdropUrl.value).toBe('https://img.example/backdrop.jpg')
    expect(contentBackdropKind.value).toBe('poster')
    expect(hasContentBackdrop.value).toBe(true)
  })

  it('keeps the registration when clearing with a different url', () => {
    setContentBackdrop('https://img.example/a.jpg', 'backdrop')

    clearContentBackdrop('https://img.example/b.jpg')

    expect(contentBackdropUrl.value).toBe('https://img.example/a.jpg')
    expect(contentBackdropKind.value).toBe('backdrop')
  })

  it('clears the registration when the url matches', () => {
    setContentBackdrop('https://img.example/a.jpg', 'square')

    clearContentBackdrop('https://img.example/a.jpg')

    expect(contentBackdropUrl.value).toBe('')
    expect(contentBackdropKind.value).toBe('backdrop')
    expect(hasContentBackdrop.value).toBe(false)
  })

  it('clears the registration without an argument', () => {
    setContentBackdrop('https://img.example/a.jpg', 'poster')

    clearContentBackdrop()

    expect(contentBackdropUrl.value).toBe('')
    expect(hasContentBackdrop.value).toBe(false)
  })
})
