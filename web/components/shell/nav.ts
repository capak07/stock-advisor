import {
  Activity,
  ChartCandlestick,
  Eye,
  Flame,
  History,
  ListOrdered,
  MoonStar,
  PiggyBank,
  Rocket,
  Settings,
  Sparkles,
  Sun,
  Sunrise,
  Target,
  Wallet,
  Zap,
  type LucideIcon,
} from 'lucide-react'

export interface NavItem {
  href: string
  label: string
  icon: LucideIcon
  /** A phone tab; the other pages sit in the More sheet. */
  tab: boolean
  /** On a phone, 'more' pages are in the More sheet. */
  group: 'main' | 'more'
}

/**
 * Every page, in the sidebar's order (spec §6). On a phone the entries with `tab: true` are tabs and the rest are
 * under More (owner request 2026-11-23: Picks took the Search tab's place, as the top bar has the search; this supersedes the
 * 2026-11-15 note that put Watchlist first under More). On a desktop, Sources and Settings sit under a divider.
 * History (results and trades, owner request 2026-11-23) follows Picks. Runners (swing trades under $5) follows
 * Day trade and is the first page under More; +5% Chance (the morning list of cheap stocks most likely to reach +5%
 * above the open, display only) follows Runners; Model top 10 (the same picks in the model's own order, owner
 * 2026-12-07) follows +5% Chance; Spike watch (the morning watch list of cheap stocks whose tradable shares just
 * shrank, display only) follows Model top 10; After-hours flags (owner 2026-12-07 as Pre & after hours, renamed
 * 2026-12-22; display only; since 2026-12-09 the two forecasts of the cheap stocks most likely to spike after the close and before the open) follows Spike watch.
 * Pre-market movers (owner 2026-12-10, display only: the cheap US stocks already trading 10% or more above the
 * last close before the open, listed at five times each morning) follows After-hours flags. Breakouts (owner
 * 2026-12-22, display only: the day's first breakout alerts, checked every minute of the session) follows it.
 * Track record joins with live grading (Plan 4c).
 */
export const NAV: readonly NavItem[] = [
  { href: '/', label: 'Today', icon: Sun, tab: true, group: 'main' },
  { href: '/portfolio', label: 'Portfolio', icon: Wallet, tab: true, group: 'main' },
  { href: '/daytrade', label: 'Day trade', icon: ChartCandlestick, tab: true, group: 'main' },
  { href: '/runners', label: 'Runners', icon: Rocket, tab: false, group: 'more' },
  { href: '/chance', label: '+5% Chance', icon: Target, tab: false, group: 'more' },
  { href: '/chance-model', label: 'Model top 10', icon: ListOrdered, tab: false, group: 'more' },
  { href: '/spikes', label: 'Spike watch', icon: Flame, tab: false, group: 'more' },
  { href: '/extended', label: 'After-hours flags', icon: MoonStar, tab: false, group: 'more' },
  { href: '/movers', label: 'Pre-market movers', icon: Sunrise, tab: false, group: 'more' },
  { href: '/breakouts', label: 'Breakouts', icon: Zap, tab: false, group: 'more' },
  { href: '/picks', label: 'Picks', icon: Sparkles, tab: true, group: 'main' },
  { href: '/history', label: 'History', icon: History, tab: false, group: 'more' },
  { href: '/invest', label: 'Invest', icon: PiggyBank, tab: false, group: 'more' },
  { href: '/watchlist', label: 'Watchlist', icon: Eye, tab: false, group: 'more' },
  { href: '/sources', label: 'Sources', icon: Activity, tab: false, group: 'more' },
  { href: '/settings', label: 'Settings', icon: Settings, tab: false, group: 'more' },
]

/** The desktop sidebar draws its divider before this page. */
export const NAV_DIVIDER_BEFORE = '/sources'

export const isCurrent = (href: string, pathname: string): boolean =>
  href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`)
