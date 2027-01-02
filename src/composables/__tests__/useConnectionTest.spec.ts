import ConnectionTestPanel from '@/components/system/ConnectionTestPanel.vue'
import { useConnectionTest } from '@/composables/useConnectionTest'
import { fireEvent, screen } from '@testing-library/vue'
import { renderWithProviders } from '@tests/support/render'
import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiPost: vi.fn(),
}))

vi.mock('@/api', () => ({
  default: {
    post: (...args: unknown[]) => mocks.apiPost(...args),
  },
}))

const payload = {
  category: 'downloader' as const,
  type: 'qbittorrent',
  name: 'QB',
  config: { host: 'http://qb.local:8080' },
}

function createConnectionHarness(notify = vi.fn()) {
  const connection = useConnectionTest({
    category: 'downloader',
    snapshotOf: () => ({ type: payload.type, name: payload.name, config: payload.config }),
    notify,
  })
  return { connection, notify }
}

describe('useConnectionTest', () => {
  it('成功结果写入 connected、elapsedMs 并通知调用方', async () => {
    mocks.apiPost.mockResolvedValue({ connected: true, elapsed_ms: 128 })
    const { connection, notify } = createConnectionHarness()

    await connection.run()

    expect(mocks.apiPost).toHaveBeenCalledWith('system/connection/test', payload, {
      feedback: 'silent',
      signal: expect.any(AbortSignal),
    })
    expect(connection.state.value).toEqual({
      testing: false,
      connected: true,
      message: '',
      errorType: '',
      stack: '',
      elapsedMs: 128,
    })
    expect(notify).toHaveBeenCalledWith({ connected: true, elapsed_ms: 128 }, connection.state.value)
  })

  it('业务失败结果保留 error_type、message 与 stack 并通知调用方', async () => {
    const result = {
      connected: false,
      elapsed_ms: 60,
      error: {
        error_type: 'ConnectionRefusedError',
        message: '连接被拒绝',
        stack: 'Traceback (most recent call last): ConnectionRefusedError',
      },
    }
    mocks.apiPost.mockResolvedValue(result)
    const { connection, notify } = createConnectionHarness()

    await connection.run()

    expect(connection.state.value).toEqual({
      testing: false,
      connected: false,
      message: '连接被拒绝',
      errorType: 'ConnectionRefusedError',
      stack: 'Traceback (most recent call last): ConnectionRefusedError',
      elapsedMs: 60,
    })
    expect(notify).toHaveBeenCalledWith(result, connection.state.value)
  })

  it('网络抛出时归类为 NetworkError 并通知 connected: false', async () => {
    mocks.apiPost.mockRejectedValue(new Error('Network Error'))
    const { connection, notify } = createConnectionHarness()

    await connection.run()

    expect(connection.state.value).toEqual({
      testing: false,
      connected: false,
      message: 'Network Error',
      errorType: 'NetworkError',
      stack: '',
      elapsedMs: null,
    })
    expect(notify).toHaveBeenCalledWith({ connected: false }, connection.state.value)
  })

  it('重复触发会中止上一次请求并只保留最新结果', async () => {
    let resolveFirst!: (value: unknown) => void
    mocks.apiPost
      .mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveFirst = resolve
          }),
      )
      .mockResolvedValueOnce({ connected: true, elapsed_ms: 12 })
    const { connection, notify } = createConnectionHarness()

    const first = connection.run()
    const second = connection.run()
    const firstSignal = mocks.apiPost.mock.calls[0][2].signal as AbortSignal
    expect(firstSignal.aborted).toBe(true)

    await second
    resolveFirst({ connected: false, error: { message: '过期结果' } })
    await first

    expect(connection.state.value.connected).toBe(true)
    expect(connection.state.value.elapsedMs).toBe(12)
    expect(notify).toHaveBeenCalledTimes(1)
  })

  it('reset 清空结果并中止在途请求', async () => {
    mocks.apiPost.mockReturnValue(new Promise(() => {}))
    const { connection, notify } = createConnectionHarness()

    void connection.run()
    connection.reset()

    expect(mocks.apiPost.mock.calls[0][2].signal.aborted).toBe(true)
    expect(connection.state.value).toMatchObject({ testing: false, connected: null, elapsedMs: null })
    expect(notify).not.toHaveBeenCalled()
  })
})

describe('ConnectionTestPanel', () => {
  it('成功显示连接成功与耗时', async () => {
    const state = {
      testing: false,
      connected: true as boolean | null,
      message: '',
      errorType: '',
      stack: '',
      elapsedMs: 128 as number | null,
    }
    await renderWithProviders(ConnectionTestPanel, {
      props: { state },
    })
    expect(await screen.findByText('连接成功')).toBeInTheDocument()
    expect(screen.getByText('128 ms')).toBeInTheDocument()
    expect(screen.queryByText('连接失败')).not.toBeInTheDocument()
  })

  it('失败显示错误信息并展开错误日志', async () => {
    const state = {
      testing: false,
      connected: false as boolean | null,
      message: '连接被拒绝',
      errorType: 'ConnectionRefusedError',
      stack: 'Traceback (most recent call last): ConnectionRefusedError',
      elapsedMs: 60 as number | null,
    }
    await renderWithProviders(ConnectionTestPanel, {
      props: { state },
    })
    expect(await screen.findByText('连接失败')).toBeInTheDocument()
    expect(screen.getByText('连接被拒绝')).toBeInTheDocument()
    expect(screen.getByText('60 ms')).toBeInTheDocument()
    expect(screen.queryByText('ConnectionRefusedError')).not.toBeInTheDocument()

    await fireEvent.click(screen.getByRole('button', { name: '错误日志' }))
    expect(await screen.findByText('错误类型:')).toBeInTheDocument()
    expect(screen.getByText('ConnectionRefusedError')).toBeInTheDocument()
    expect(screen.getByText('Traceback (most recent call last): ConnectionRefusedError')).toBeInTheDocument()
  })
})
