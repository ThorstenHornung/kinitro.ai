export type DomainChoice = { slug: string; name: string }

declare module 'claude-code' {
  interface PluginState {
    'kinitro': {
      approved: DomainChoice[]
      current: string | null
      chooser: boolean
      selectorUrl: string | null
      bandNote: string | null
      bound: string | null
      testMode: boolean
      startPack: boolean
      contextKey: string
      sessionKey: { sid: string; key: string } | null
      renewKey: { sid: string; key: string } | null
      seatBound: { sid: string; slug: string; id: string } | null
      domainChoice: { sid: string; slug: string; id: string } | null
      approval: { sid: string; slug: string; request: string; url: string; domainName: string; agentName: string; expiresAt: string } | null
      secondNotice: boolean
      headless: boolean
      wakeMode: 'on' | 'off' | null
      envSession: 'prod' | 'test' | null
      follow: boolean
      seatWish: { sid: string; slug: string; name?: string; id?: string } | null
      signInPath: { sid: string; path: 'oauth' | 'device'; reason: string } | null
      signIn: { sid: string; url: string; mask: string; expiresAt: string; requestedAt: number } | null
    }
  }
}
