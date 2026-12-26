import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OsEventTypeList } from '@evenrealities/even_hub_sdk'
import { LYRICS_MENU } from '../src/menu'

const waitForEvenAppBridge = vi.fn()

vi.mock('@evenrealities/even_hub_sdk', async () => {
  const actual = await vi.importActual<typeof import('@evenrealities/even_hub_sdk')>('@evenrealities/even_hub_sdk')
  return {
    ...actual,
    waitForEvenAppBridge: (...args: unknown[]) => waitForEvenAppBridge(...args),
  }
})

interface FakeBridge {
  createStartUpPageContainer: ReturnType<typeof vi.fn>
  rebuildPageContainer: ReturnType<typeof vi.fn>
  textContainerUpgrade: ReturnType<typeof vi.fn>
  onEvenHubEvent: ReturnType<typeof vi.fn>
  shutDownPageContainer: ReturnType<typeof vi.fn>
  getLocalStorage: ReturnType<typeof vi.fn>
  setLocalStorage: ReturnType<typeof vi.fn>
  emit: (event: unknown) => void
}

function makeBridge(overrides: Partial<FakeBridge> = {}): FakeBridge {
  let handler: ((event: unknown) => void) | null = null
  const bridge: FakeBridge = {
    createStartUpPageContainer: vi.fn(async () => 0),
    rebuildPageContainer: vi.fn(async () => true),
    textContainerUpgrade: vi.fn(async () => true),
    onEvenHubEvent: vi.fn((cb: (event: unknown) => void) => {
      handler = cb
      return () => { handler = null }
    }),
    shutDownPageContainer: vi.fn(async () => true),
    getLocalStorage: vi.fn(async (key: string) => `stored:${key}`),
    setLocalStorage: vi.fn(async () => true),
    emit(event: unknown) { handler?.(event) },
    ...overrides,
  }
  return bridge
}

describe('connectEvenRuntime', () => {
  beforeEach(() => {
    waitForEvenAppBridge.mockReset()
  })

  it('creates the startup page on first launch and does not rebuild', async () => {
    const bridge = makeBridge()
    waitForEvenAppBridge.mockResolvedValue(bridge)
    const { connectEvenRuntime } = await import('../src/even')

    const runtime = await connectEvenRuntime('Lyrics Glow\n\nLoading…', LYRICS_MENU)
    expect(runtime).not.toBeNull()
    expect(bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1)
    expect(bridge.rebuildPageContainer).not.toHaveBeenCalled()

    await runtime!.render('Lyrics Glow\n\nLoad a song on phone')
    expect(bridge.textContainerUpgrade).toHaveBeenCalledTimes(1)

    await expect(runtime!.getStorage('lyricsglow:offset-ms:v1')).resolves.toBe('stored:lyricsglow:offset-ms:v1')
    await expect(runtime!.setStorage('lyricsglow:offset-ms:v1', '-500')).resolves.toBe(true)
    expect(bridge.getLocalStorage).toHaveBeenCalledWith('lyricsglow:offset-ms:v1')
    expect(bridge.setLocalStorage).toHaveBeenCalledWith('lyricsglow:offset-ms:v1', '-500')
  })

  it('rebuilds the page after a post-OAuth reload and keeps render, storage, and events alive', async () => {
    const bridge = makeBridge({
      createStartUpPageContainer: vi.fn(async () => 1),
      rebuildPageContainer: vi.fn(async () => true),
    })
    waitForEvenAppBridge.mockResolvedValue(bridge)
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { connectEvenRuntime } = await import('../src/even')

    const runtime = await connectEvenRuntime('Lyrics Glow\n\nLoading…', LYRICS_MENU)
    expect(runtime).not.toBeNull()
    expect(bridge.createStartUpPageContainer).toHaveBeenCalledTimes(1)
    expect(bridge.rebuildPageContainer).toHaveBeenCalledTimes(1)

    const rebuilt = bridge.rebuildPageContainer.mock.calls[0]?.[0] as {
      containerTotalNum?: number
      textObject?: unknown[]
      menuObject?: { menuItems?: unknown[] }
    }
    expect(rebuilt.containerTotalNum).toBe(1)
    expect(rebuilt.textObject).toHaveLength(1)
    expect(rebuilt.menuObject?.menuItems).toHaveLength(LYRICS_MENU.length)
    expect(log.mock.calls.some(args => String(args[0]).includes('startup container returned 1; rebuilt page container'))).toBe(true)

    // lastSent is cleared after rebuild, so the first paint always upgrades
    // even when the glasses string matches the startup container content.
    await runtime!.render('Lyrics Glow\n\nLoading…')
    expect(bridge.textContainerUpgrade).toHaveBeenCalledTimes(1)

    await expect(runtime!.setStorage('lyricsglow:spotify-tokens:v1', '{"accessToken":"t"}')).resolves.toBe(true)
    await expect(runtime!.getStorage('lyricsglow:spotify-tokens:v1')).resolves.toBe('stored:lyricsglow:spotify-tokens:v1')
    expect(bridge.setLocalStorage).toHaveBeenCalledWith('lyricsglow:spotify-tokens:v1', '{"accessToken":"t"}')

    const taps: string[] = []
    const menus: number[] = []
    runtime!.onTap(source => { taps.push(source) })
    runtime!.onMenuSelect(id => { menus.push(id) })
    bridge.emit({ sysEvent: { eventType: 0, eventSource: 1 } })
    bridge.emit({ menuItemClickEvent: { itemID: 2 } })
    expect(taps).toEqual(['glasses'])
    expect(menus).toEqual([2])

    const presses: number[] = []
    runtime!.onLongPress(() => { presses.push(1) })
    bridge.emit({ sysEvent: { eventType: OsEventTypeList.LONG_PRESS_EVENT } })
    expect(presses).toEqual([1])
  })

  it('returns null without throwing when both create and rebuild fail', async () => {
    const bridge = makeBridge({
      createStartUpPageContainer: vi.fn(async () => 1),
      rebuildPageContainer: vi.fn(async () => false),
    })
    waitForEvenAppBridge.mockResolvedValue(bridge)
    const { connectEvenRuntime } = await import('../src/even')

    await expect(connectEvenRuntime('Lyrics Glow\n\nLoading…', LYRICS_MENU)).resolves.toBeNull()
    expect(bridge.rebuildPageContainer).toHaveBeenCalledTimes(1)
    expect(bridge.onEvenHubEvent).not.toHaveBeenCalled()
    expect(bridge.textContainerUpgrade).not.toHaveBeenCalled()
  })
})
