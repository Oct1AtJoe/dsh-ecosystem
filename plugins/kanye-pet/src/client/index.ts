/** kanye-pet settings, browser half — one Settings tab (like subagents). */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-plugins/client'
import { KanyeCard } from './KanyeCard.tsx'
import { KANYE_NS, KanyeCardController } from './kanye-card-controller.ts'
import { en, zh, type KanyeLocaleKey } from './locales.ts'

export type { KanyeCardFace, KanyeCardState, KanyeSettings } from './kanye-card-controller.ts'
export type { KanyeLocaleKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** kanye-pet tab copy. */
    'kanye-pet': KanyeLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'kanye-pet'

/** Services required by the kanye-pet tab. */
export const inject = ['slots', 'locale', 'configForms']

/**
 * Contribute the kanye-pet tab to the Plugins settings section. The tab reads and
 * writes the `kanye-pet` settings namespace; the renderer consumes it through
 * configForms and the tab owns its own card.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'ui-kanye-pet: dictionaries')

  const t = ctx.locale.bind(NS)
  const controller = new KanyeCardController(ctx.configForms.get(KANYE_NS))

  ctx.slots.inject('settings.plugins.tab', () => ctx.slots.register({
    name: 'settings.plugins.tab',
    id: 'pet',
    order: 50,
    label: () => t('tab'),
    locale: NS,
    inject: () => controller.inject(),
  }, KanyeCard))

  // Desktop pet bubble / Windows toast click: the Tauri shell dispatches
  // `dsh:open-session` on the main window; open the target session here.
  // The listener lives in this plugin since dsh-notification-custom was retired.
  ctx.effect(() => {
    const onOpenSession = (event: Event): void => {
      const sessionId = (event as CustomEvent<{ sessionId?: string }>).detail?.sessionId
      if (typeof sessionId !== 'string' || sessionId === '') return
      // Navigation belongs to the view owner: current hosts dropped
      // `sessions.open()`, and ui-workspace's openSession retains the Session
      // plus returns the main area to the Conversation (layout.selectPanel).
      // Resolved lazily at click time; unknown ids fail loud inside openSession.
      try {
        const workspace = ctx.get('uiWorkspace') as { openSession?: (id: string) => void } | undefined
        if (typeof workspace?.openSession === 'function') {
          workspace.openSession(sessionId)
          return
        }
        // Legacy hosts only: ISessions lost `open`, so this is a no-op there.
        const sessions = ctx.get('sessions') as { open?: (id: string) => void } | undefined
        sessions?.open?.(sessionId)
      } catch (error) {
        console.warn(`[ui-kanye-pet] open session ${sessionId} failed:`, error)
      }
    }
    window.addEventListener('dsh:open-session', onOpenSession)
    return () => { window.removeEventListener('dsh:open-session', onOpenSession) }
  }, 'ui-kanye-pet: dsh:open-session jump')

  // Desktop notification shim — 单一决策点：desktopPetEnabled（见 AGENTS §5.3 / §9.6#8）。
  //
  // 两条宿主分支：
  // - Tauri 壳（存在 __dshNotifyBridge）：查 desktopNotificationEnabled，经桥转 Windows Toast；
  // - Electron 官方壳（真 Chromium，无桥）：桌宠开 → 由桌宠气泡接管，吞掉系统通知；
  //   桌宠关 → 同步返回**真实** Notification 实例（onclick/close/onerror 均可用）。
  //
  // 关键修复：Electron 分支改用「同步配置快照」判断，绝不在构造函数里 await fetch。
  // 旧实现异步创建真实通知却返回假 this、且真实实例无人引用 → 其它插件（如 claude-style）
  // 的通知被 GC 丢弃、点击/关闭全失效。现在 petOn 为 false 时直接 return new RawNotification(...)。
  ctx.effect(() => {
    const RawNotification = window.Notification
    if (typeof RawNotification !== 'function') return () => {}

    const bridge = (window as unknown as { __dshNotifyBridge?: { fire?: (p: unknown) => void } }).__dshNotifyBridge

    // 同源相对路径：端口随启动变化，硬编码端口会打空。
    const readPetConfig = (): Promise<{ desktopPetEnabled?: boolean; desktopNotificationEnabled?: boolean }> =>
      fetch('/kanye-pet/config', { cache: 'no-store' })
        .then(async (r) => {
          const b = (await r.json()) as Record<string, unknown>
          return (b?.config ?? b ?? {}) as { desktopPetEnabled?: boolean; desktopNotificationEnabled?: boolean }
        })

    // 同步快照：初始放行（读不到就宁可多弹一条，也不静默丢通知），之后每次 new 时后台刷新。
    let petOn = false
    const refreshPetOn = (): void => {
      if (bridge?.fire) return // Tauri 分支不依赖此快照
      void readPetConfig()
        .then((cfg) => { petOn = cfg.desktopPetEnabled === true })
        .catch(() => {})
    }
    refreshPetOn()

    function DynamicNotification(this: unknown, title: string, options?: NotificationOptions): unknown {
      if (!bridge?.fire) {
        const suppressed = petOn
        refreshPetOn() // 后台刷新，供下一次判断（宁可多弹一条，不静默丢）
        if (suppressed) return { close(): void {} } as unknown as Notification // 桌宠气泡接管
        // 同步返回真实实例：调用方持有它，onclick/close/onerror 均可正常使用
        return new (RawNotification as unknown as { new (t: string, o?: NotificationOptions): unknown })(title, options)
      }
      const payload = {
        type: 'dsh-notification',
        title,
        body: options?.body || '',
        tag: options?.tag || '',
        sessionId: (options as { sessionId?: string } | undefined)?.sessionId || '',
        requireInteraction: Boolean(options?.requireInteraction),
        force: true,
      }
      void readPetConfig()
        .then((cfg) => {
          if (cfg.desktopNotificationEnabled !== false) bridge?.fire?.(payload)
        })
        .catch(() => {
          bridge?.fire?.(payload)
        })
      return this
    }
    DynamicNotification.permission = 'granted'
    DynamicNotification.requestPermission = () => Promise.resolve('granted')

    window.Notification = DynamicNotification as unknown as typeof Notification
    return () => {
      window.Notification = RawNotification
    }
  }, 'ui-kanye-pet: desktop notification shim')
}
